import { describe, expect, test } from "bun:test";
import { Database as Sqlite } from "bun:sqlite";
import { readFileSync } from "node:fs";
import type { SubmissionResult } from "../src/Database";
import { scorePrompt } from "../src/scoring";

const sub = (
  overrides: Partial<SubmissionResult> & Pick<SubmissionResult, "promptId" | "rawAnswer" | "kind">,
): SubmissionResult => ({
  canonical: null,
  tier: null,
  score: null,
  clockMs: null,
  ...overrides,
});

describe("scorePrompt", () => {
  test("collects trimmed rejected answers in order while ignoring blank submits and corrections", () => {
    const subs: ReadonlyArray<SubmissionResult> = [
      sub({ promptId: "p1", rawAnswer: "   ", kind: "rejected" }),
      sub({ promptId: "p1", rawAnswer: " Paraguay ", kind: "rejected", clockMs: 1200 }),
      sub({ promptId: "p1", rawAnswer: "I can't, sorry!", kind: "rejected", clockMs: 3400 }),
      sub({ promptId: "p1", rawAnswer: "romnia", kind: "correction", clockMs: 5000 }),
      sub({ promptId: "p1", rawAnswer: "Romania", kind: "accepted", canonical: "Romania", tier: "schooler", score: 30, clockMs: 7100 }),
      sub({ promptId: "p2", rawAnswer: "other prompt", kind: "rejected", clockMs: 900 }),
    ];

    expect(scorePrompt("p1", subs, true)).toEqual({
      promptId: "p1",
      outcome: "accepted",
      answer: "Romania",
      tier: "schooler",
      score: 30,
      attempts: 5,
      msToAccept: 7100,
      wrongAnswers: ["Paraguay", "I can't, sorry!"],
    });
  });

  test("preserves repeated wrong answers on timed_out prompts", () => {
    const subs: ReadonlyArray<SubmissionResult> = [
      sub({ promptId: "p1", rawAnswer: "Kyrgyzstan", kind: "rejected", clockMs: 15746 }),
      sub({ promptId: "p1", rawAnswer: "Uzbekistan", kind: "rejected", clockMs: 21626 }),
      sub({ promptId: "p1", rawAnswer: "Uzbekistan", kind: "rejected", clockMs: 25134 }),
    ];

    expect(scorePrompt("p1", subs, false)).toEqual({
      promptId: "p1",
      outcome: "timed_out",
      answer: null,
      tier: null,
      score: 0,
      attempts: 3,
      msToAccept: null,
      wrongAnswers: ["Kyrgyzstan", "Uzbekistan", "Uzbekistan"],
    });
  });

  test("returns empty wrongAnswers when prompt was not reached", () => {
    expect(scorePrompt("p7", [], false)).toEqual({
      promptId: "p7",
      outcome: "not_reached",
      answer: null,
      tier: null,
      score: 0,
      attempts: 0,
      msToAccept: null,
      wrongAnswers: [],
    });
  });
});

describe("0003_wrong_answers migration", () => {
  test("backfills results.wrong_answers from submissions and indexes rejected rows by day/prompt", () => {
    const db = new Sqlite(":memory:");
    db.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
    db.exec(readFileSync(new URL("../migrations/0002_batches.sql", import.meta.url), "utf8"));

    db.exec(`
      INSERT INTO games VALUES ('2026-11-30', 138, '2026-12-01T05:00:00Z', '2026-11-30T05:05:00Z', 'complete', '{}');
      INSERT INTO prompts VALUES ('2026-11-30', 'p1', 1, 'Name a country ending in -ia');
      INSERT INTO prompts VALUES ('2026-11-30', 'p2', 2, 'Name a bone or joint');
      INSERT INTO models VALUES ('m1', 'Test Model', '2026-11-30T05:05:00Z', '{}');
      INSERT INTO runs (run_id, batch, day, model_id, attempt, trial, status, prompt_version, model_config, created_at)
        VALUES ('r1', '2026-11-30', '2026-11-30', 'm1', 1, 0, 'completed', 'v1', '{}', '2026-11-30T05:05:00Z');
      INSERT INTO results VALUES ('r1', '2026-11-30', 'm1', 'p1', 'accepted', 'Romania', 'schooler', 30, 5, 7000);
      INSERT INTO results VALUES ('r1', '2026-11-30', 'm1', 'p2', 'accepted', 'Femur', 'plankton', 10, 1, 2000);
      INSERT INTO submissions VALUES
        ('r1', 1, '2026-11-30', 'p1', '2026-11-30T05:06:01Z', '   ', 'rejected', NULL, NULL, NULL, NULL, 200, 100, NULL),
        ('r1', 2, '2026-11-30', 'p1', '2026-11-30T05:06:02Z', ' Paraguay ', 'rejected', NULL, NULL, NULL, NULL, 200, 100, 1200),
        ('r1', 3, '2026-11-30', 'p1', '2026-11-30T05:06:03Z', 'romnia', 'correction', NULL, 'Romania', NULL, NULL, 200, 100, 3000),
        ('r1', 4, '2026-11-30', 'p1', '2026-11-30T05:06:04Z', 'Peru', 'rejected', NULL, NULL, NULL, NULL, 200, 100, 5000),
        ('r1', 5, '2026-11-30', 'p1', '2026-11-30T05:06:05Z', 'Romania', 'accepted', 'Romania', NULL, 'schooler', 30, 200, 100, 7000),
        ('r1', 6, '2026-11-30', 'p2', '2026-11-30T05:06:10Z', 'Femur', 'accepted', 'Femur', NULL, 'plankton', 10, 200, 100, 2000);
    `);

    db.exec(readFileSync(new URL("../migrations/0003_wrong_answers.sql", import.meta.url), "utf8"));

    const rows = db.query("SELECT prompt_id, wrong_answers FROM results WHERE run_id = 'r1' ORDER BY prompt_id").all();
    expect(rows).toEqual([
      { prompt_id: "p1", wrong_answers: '["Paraguay","Peru"]' },
      { prompt_id: "p2", wrong_answers: "[]" },
    ]);

    const plan = db
      .query(
        "EXPLAIN QUERY PLAN SELECT raw_answer FROM submissions WHERE day = '2026-11-30' AND prompt_id = 'p1' AND kind = 'rejected' ORDER BY seq",
      )
      .all() as Array<{ detail: string }>;
    expect(plan.some((p) => p.detail.includes("USING INDEX submissions_rejected_day_prompt"))).toBe(true);
    db.close();
  });
});

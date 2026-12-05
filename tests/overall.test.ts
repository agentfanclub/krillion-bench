import { describe, expect, test } from "bun:test";
import { type DayScore, OVERALL_MIN_DAYS, rankOverall } from "../src/scoring";

const day = (d: string, scores: Record<string, number>): Array<DayScore> =>
  Object.entries(scores).map(([modelId, score]) => ({ day: d, modelId, score }));

const labels = new Map([
  ["a", "Model A"],
  ["b", "Model B"],
  ["c", "Model C"],
]);

describe("rankOverall", () => {
  test("scores each day as the share of the field outscored, ties counting half", () => {
    const { days, minDays, results } = rankOverall(day("d1", { a: 300, b: 300, c: 100 }), labels);
    expect(days).toBe(1);
    expect(minDays).toBe(1);
    expect(results).toEqual([
      { model: "Model A", modelId: "a", rank: 1, days: 1, percentile: 75, average: 300, total: 300, best: 300 },
      { model: "Model B", modelId: "b", rank: 1, days: 1, percentile: 75, average: 300, total: 300, best: 300 },
      { model: "Model C", modelId: "c", rank: 3, days: 1, percentile: 0, average: 100, total: 100, best: 100 },
    ]);
  });

  test("a model that only played hard days isn't punished for their low scores", () => {
    // d1 is hard (b wins with 200), d2 is easy (a wins with 600). b skipped d2.
    const scores = [...day("d1", { b: 200, c: 100 }), ...day("d2", { a: 600, c: 500 })];
    const { results } = rankOverall(scores, labels);
    const a = results.find((r) => r.modelId === "a")!;
    const b = results.find((r) => r.modelId === "b")!;
    expect(b.average).toBeLessThan(a.average);
    expect(b.percentile).toBe(a.percentile);
    expect(b.rank).toBe(a.rank);
    expect(results.map((r) => r.modelId)).toEqual(["a", "b", "c"]);
  });

  test("models below the day cutoff stay unranked and don't take a place", () => {
    const scores: Array<DayScore> = [];
    for (let i = 0; i < OVERALL_MIN_DAYS; i++) scores.push(...day(`d${i}`, { a: 400, c: 200 }));
    // b won one day only.
    scores.push(...day("d0", { b: 700 }));
    const { minDays, results } = rankOverall(scores, labels);
    expect(minDays).toBe(OVERALL_MIN_DAYS);
    const b = results.find((r) => r.modelId === "b")!;
    expect(b.rank).toBeNull();
    expect(b.days).toBe(1);
    expect(results.find((r) => r.modelId === "a")!.rank).toBe(1);
    expect(results.find((r) => r.modelId === "c")!.rank).toBe(2);
  });

  test("falls back to the model id without a label, and a model alone on a day sits at the middle", () => {
    const { results } = rankOverall(day("d1", { z: 50 }), labels);
    expect(results).toEqual([{ model: "z", modelId: "z", rank: 1, days: 1, percentile: 50, average: 50, total: 50, best: 50 }]);
  });

  test("empty history", () => {
    expect(rankOverall([], labels)).toEqual({ days: 0, minDays: 0, results: [] });
  });
});

import type { OverallEntry, SubmissionResult } from "./Database";
import type { PromptResult } from "./domain";

/**
 * One prompt's result from a run's captured submissions: the accepted one if any; else a
 * miss, `timed_out` once tried or `reached`, otherwise `not_reached`. The finalizing
 * agent and the live view both score runs this way.
 */
export const scorePrompt = (
  promptId: string,
  subs: ReadonlyArray<SubmissionResult>,
  reached: boolean,
): PromptResult => {
  const mine = subs.filter((s) => s.promptId === promptId);
  const accepted = mine.find((s) => s.kind === "accepted");
  const attempts = mine.length;
  const wrongAnswers = mine.flatMap((s) => {
    if (s.kind !== "rejected") return [];
    const text = s.rawAnswer.trim();
    return text === "" ? [] : [text];
  });
  if (accepted !== undefined) {
    return {
      promptId,
      outcome: "accepted",
      answer: accepted.canonical,
      tier: accepted.tier,
      score: accepted.score ?? 0,
      attempts,
      msToAccept: accepted.clockMs,
      wrongAnswers,
    };
  }
  const outcome = attempts > 0 || reached ? "timed_out" : "not_reached";
  return { promptId, outcome, answer: null, tier: null, score: 0, attempts, msToAccept: null, wrongAnswers };
};

/** A model's counted score on one ranked day (a `daily_scores` row). */
export interface DayScore {
  readonly day: string;
  readonly modelId: string;
  readonly score: number;
}

/** Days a model needs before it is ranked overall; fewer and it is listed as provisional. */
export const OVERALL_MIN_DAYS = 7;

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * All-time standings. Days differ a lot in difficulty and models join and leave the
 * roster, so a raw average or total mostly measures which days a model happened to play.
 * Instead, each day a model gets the share of that day's other models it outscored (ties
 * count half), and its field percentile is the mean of those over the days it played.
 * Models with fewer than `OVERALL_MIN_DAYS` days (or every day, while there are fewer
 * days than that) are unranked. Average and total are kept for comparison.
 */
export const rankOverall = (
  scores: ReadonlyArray<DayScore>,
  labels: ReadonlyMap<string, string>,
): { days: number; minDays: number; results: Array<OverallEntry> } => {
  const byDay = new Map<string, Array<DayScore>>();
  for (const s of scores) byDay.set(s.day, [...(byDay.get(s.day) ?? []), s]);
  const minDays = Math.min(OVERALL_MIN_DAYS, byDay.size);

  const byModel = new Map<string, { shares: Array<number>; scores: Array<number> }>();
  for (const day of byDay.values()) {
    const others = day.length - 1;
    for (const s of day) {
      const below = day.filter((o) => o.score < s.score).length;
      const tied = day.filter((o) => o.score === s.score).length - 1;
      // Alone on a day there is no field to beat: count it as the middle.
      const share = others === 0 ? 0.5 : (below + tied / 2) / others;
      const m = byModel.get(s.modelId) ?? { shares: [], scores: [] };
      m.shares.push(share);
      m.scores.push(s.score);
      byModel.set(s.modelId, m);
    }
  }

  const sum = (xs: ReadonlyArray<number>) => xs.reduce((a, b) => a + b, 0);
  const entries = [...byModel].map(([modelId, m]) => ({
    model: labels.get(modelId) ?? modelId,
    modelId,
    days: m.scores.length,
    percentile: round1((sum(m.shares) / m.shares.length) * 100),
    average: round1(sum(m.scores) / m.scores.length),
    total: sum(m.scores),
    best: Math.max(...m.scores),
  }));
  entries.sort((a, b) => b.percentile - a.percentile || b.average - a.average || a.model.localeCompare(b.model));
  const ranked = entries.filter((e) => e.days >= minDays);
  // Ties share a place, as on the daily board.
  return {
    days: byDay.size,
    minDays,
    results: entries.map((e) => ({
      ...e,
      rank: e.days >= minDays ? 1 + ranked.filter((o) => o.percentile > e.percentile).length : null,
    })),
  };
};

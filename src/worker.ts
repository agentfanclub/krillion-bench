import { DateTime, Effect } from "effect";
import { DiveAgent } from "./agent/DiveAgent";
import { OpenAICredentials } from "./agent/OpenAICredentials";
import { AppRuntime } from "./App";
import { DayCoordinator } from "./coordinator";
import { eastern, easternToday } from "./domain";
import { handler } from "./http/server";
import { logRecovered } from "./Logging";
import { Objects } from "./Objects";
import { Roster } from "./Roster";

export { DayCoordinator, DiveAgent, OpenAICredentials };

/** Fires at 04:05 and 05:05 UTC; exactly one of them is 00:05 in New York. A real day's batch is named by the day. */
const startDailyBatch = Effect.fn("startDailyBatch")(function* (scheduledTime: number) {
  const { day, hour } = eastern(DateTime.makeUnsafe(scheduledTime));
  if (hour !== 0) return;
  yield* (yield* Objects)
    .coordinator(day)
    .start({ day, trial: false, models: null, createdBy: "cron" })
    .pipe(
      Effect.catchTag("RpcError", logRecovered("cron batch start failed")),
      Effect.annotateLogs({ day }),
    );
});

/**
 * TEMPORARY (remove in the next commit): one-off roster edit that adds Claude Opus 5.6,
 * copying Opus 5.5's vision/thinking settings. Idempotent; touches only that entry.
 */
const addOpus56 = Effect.gen(function* () {
  const roster = yield* Roster;
  const doc = yield* roster.read;
  if (doc._tag === "None") return { changed: false, error: "roster missing" };
  const models = doc.value.models;
  const existing = models.find((m) => m.id === "anthropic/claude-opus-5.6");
  if (existing) return { changed: false, entry: existing };
  const sibling = models.find((m) => m.id === "anthropic/claude-opus-5.5");
  const entry = {
    id: "anthropic/claude-opus-5.6",
    label: "Claude Opus 5.6",
    enabled: true,
    ...(sibling?.vision === undefined ? {} : { vision: sibling.vision }),
    ...(sibling?.thinkingLevel === undefined ? {} : { thinkingLevel: sibling.thinkingLevel }),
  };
  yield* roster.save({ ...doc.value, models: [...models, entry] });
  return { changed: true, entry, count: models.length + 1 };
});

/**
 * TEMPORARY (remove in the next commit): play today's game for Opus 5.6 only, via the
 * day's rerun path. Does nothing if today's batch already has an Opus 5.6 run.
 */
const runOpus56Today = Effect.gen(function* () {
  const day = yield* easternToday;
  const coordinator = (yield* Objects).coordinator(day);
  const { runs } = yield* coordinator.status();
  const existing = runs.filter((r) => r.modelId === "anthropic/claude-opus-5.6");
  if (existing.length > 0) return { day, started: false, runs: existing.map((r) => ({ attempt: r.attempt, status: r.status })) };
  return { day, started: true, rerun: yield* coordinator.rerun(["anthropic/claude-opus-5.6"]) };
}).pipe(Effect.catchTag("RpcError", (e) => Effect.succeed({ error: e.message })));

const once: Record<string, Effect.Effect<unknown, never, never>> = {
  "/__once/add-opus-5-6": addOpus56 as never,
  "/__once/run-opus-5-6-today": runOpus56Today as never,
};

export default {
  scheduled: (controller, _env, ctx) => ctx.waitUntil(AppRuntime.runPromise(startDailyBatch(controller.scheduledTime))),
  fetch: (request) => {
    const job = once[new URL(request.url).pathname];
    return job ? AppRuntime.runPromise(job).then((r) => Response.json(r)) : handler(request);
  },
} satisfies ExportedHandler<Env>;

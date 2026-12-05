import { DateTime, Effect } from "effect";
import { DiveAgent } from "./agent/DiveAgent";
import { OpenAICredentials } from "./agent/OpenAICredentials";
import { AppRuntime } from "./App";
import { DayCoordinator } from "./coordinator";
import { eastern } from "./domain";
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
 * TEMPORARY (remove in the next commit): one-off roster edit that adds Gemini 4 Neon,
 * copying Gemini 4 Carbon's vision/thinking settings. Idempotent; touches only that entry.
 */
const addGeminiNeon = Effect.gen(function* () {
  const roster = yield* Roster;
  const doc = yield* roster.read;
  if (doc._tag === "None") return { changed: false, error: "roster missing" };
  const models = doc.value.models;
  const existing = models.find((m) => m.id === "google/gemini-4-neon");
  if (existing) return { changed: false, entry: existing };
  const carbon = models.find((m) => m.id === "google/gemini-4-carbon");
  const entry = {
    id: "google/gemini-4-neon",
    label: "Gemini 4 Neon",
    enabled: true,
    ...(carbon?.vision === undefined ? {} : { vision: carbon.vision }),
    ...(carbon?.thinkingLevel === undefined ? {} : { thinkingLevel: carbon.thinkingLevel }),
  };
  yield* roster.save({ ...doc.value, models: [...models, entry] });
  return { changed: true, entry, count: models.length + 1 };
});

export default {
  scheduled: (controller, _env, ctx) => ctx.waitUntil(AppRuntime.runPromise(startDailyBatch(controller.scheduledTime))),
  fetch: (request) =>
    new URL(request.url).pathname === "/__once/add-gemini-4-neon"
      ? AppRuntime.runPromise(addGeminiNeon).then((r) => Response.json(r))
      : handler(request),
} satisfies ExportedHandler<Env>;

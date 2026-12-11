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
 * TEMPORARY (remove in the next commit): one-off roster edit that adds GPT-6.3 Astra,
 * copying GPT-6.2 Astra's vision/thinking settings. Idempotent; touches only that entry.
 */
const addGpt63Astra = Effect.gen(function* () {
  const roster = yield* Roster;
  const doc = yield* roster.read;
  if (doc._tag === "None") return { changed: false, error: "roster missing" };
  const models = doc.value.models;
  const existing = models.find((m) => m.id === "openai/gpt-6.3-astra");
  if (existing) return { changed: false, entry: existing };
  const sibling = models.find((m) => m.id === "openai/gpt-6.2-astra");
  const entry = {
    id: "openai/gpt-6.3-astra",
    label: "GPT-6.3 Astra",
    enabled: true,
    ...(sibling?.vision === undefined ? {} : { vision: sibling.vision }),
    ...(sibling?.thinkingLevel === undefined ? {} : { thinkingLevel: sibling.thinkingLevel }),
  };
  yield* roster.save({ ...doc.value, models: [...models, entry] });
  return { changed: true, entry, count: models.length + 1 };
});

export default {
  scheduled: (controller, _env, ctx) => ctx.waitUntil(AppRuntime.runPromise(startDailyBatch(controller.scheduledTime))),
  fetch: (request) =>
    new URL(request.url).pathname === "/__once/add-gpt-6-3-astra"
      ? AppRuntime.runPromise(addGpt63Astra).then((r) => Response.json(r))
      : handler(request),
} satisfies ExportedHandler<Env>;

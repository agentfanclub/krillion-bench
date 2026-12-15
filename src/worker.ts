import { DateTime, Effect } from "effect";
import { DiveAgent } from "./agent/DiveAgent";
import { OpenAICredentials } from "./agent/OpenAICredentials";
import { AppRuntime } from "./App";
import { DayCoordinator } from "./coordinator";
import { eastern } from "./domain";
import { handler } from "./http/server";
import { logRecovered } from "./Logging";
import { Objects } from "./Objects";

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

export default {
  scheduled: (controller, _env, ctx) => ctx.waitUntil(AppRuntime.runPromise(startDailyBatch(controller.scheduledTime))),
  fetch: (request, env) =>
    new URL(request.url).pathname === "/__once/extra-gpt-errors"
      ? env.DB.prepare(
          "SELECT model_id, day, attempt, status, substr(error,1,600) AS error, pi_outcome, substr(self_report,1,200) AS self_report FROM runs WHERE model_id IN ('openai/gpt-6.2-astra','openai/gpt-6.2-sol','openai/gpt-6.3-astra','openai/gpt-6-astra') AND day >= '2026-11-29' AND trial = 0 ORDER BY day DESC, model_id LIMIT 24",
        )
          .all()
          .then((r) =>
            Response.json(
              JSON.parse(JSON.stringify(r.results).replace(/(eyJ[\w-]{10,}|sk-[\w-]{10,}|Bearer [\w.-]+)/g, "[redacted]")),
            ),
          )
      : handler(request),
} satisfies ExportedHandler<Env>;

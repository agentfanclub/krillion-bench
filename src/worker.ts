import { DateTime, Effect } from "effect";
import { anthropicSubscriptionModels, anthropicSubscriptionProvider } from "./agent/anthropicSubscription";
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

/** TEMPORARY (removed in the next commit): asks Opus 5.6 for one short poem. Returns only the text. */
const opus56Poem = async (env: Env) => {
  const model = anthropicSubscriptionModels.find((m) => m.id === "claude-opus-5-6")!;
  try {
    const provider = anthropicSubscriptionProvider(env, fetch, () => {});
    const result = await provider
      .streamSimple(
        model,
        { messages: [{ role: "user", content: "Write a short poem (under 16 lines) about being benchmarked on a trivia game by a college AI club.", timestamp: Date.now() }] } as unknown as Parameters<typeof provider.streamSimple>[1],
        { maxTokens: 1024, apiKey: env.CLAUDE_CODE_OAUTH_TOKEN?.trim() },
      )
      .result();
    return { text: result.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join(""), stopReason: result.stopReason, errorMessage: result.errorMessage };
  } catch (e) {
    return { thrown: String(e).replace(/(sk-ant-[\w-]{6,}|Bearer [\w.-]+)/g, "[redacted]") };
  }
};

export default {
  scheduled: (controller, _env, ctx) => ctx.waitUntil(AppRuntime.runPromise(startDailyBatch(controller.scheduledTime))),
  fetch: (request, env) =>
    new URL(request.url).pathname === "/__once/poem-5204be3b704f173d"
      ? opus56Poem(env).then((r) => Response.json(r))
      : handler(request),
} satisfies ExportedHandler<Env>;

import { ANTHROPIC_MODELS } from "@earendil-works/pi-ai/providers/anthropic.models";
import { DateTime, Effect } from "effect";
import { DiveAgent } from "./agent/DiveAgent";
import { OpenAICredentials } from "./agent/OpenAICredentials";
import { anthropicSubscriptionProvider } from "./agent/anthropicSubscription";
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

/**
 * TEMPORARY (remove in the next commit): read-only check that Anthropic serves
 * claude-opus-5-6 on the Claude subscription. One tiny request; returns only the
 * stop reason, error text (redacted) and a short reply.
 */
const checkOpus56 = async (env: Env) => {
  const model = { ...ANTHROPIC_MODELS["claude-opus-5-5"], id: "claude-opus-5-6", name: "Claude Opus 5.6" };
  let authError: string | undefined;
  try {
    const provider = anthropicSubscriptionProvider(env, fetch, (m) => (authError = m));
    const result = await provider
      .streamSimple(
        model,
        { messages: [{ role: "user", content: "Reply with the word ok.", timestamp: Date.now() }] } as unknown as Parameters<typeof provider.streamSimple>[1],
        { maxTokens: 64, apiKey: env.CLAUDE_CODE_OAUTH_TOKEN?.trim() },
      )
      .result();
    const text = result.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("").slice(0, 200);
    return { stopReason: result.stopReason, errorMessage: result.errorMessage, authError, text, responseModel: (result as { model?: string }).model };
  } catch (e) {
    return { thrown: String(e), authError };
  }
};

const redact = (value: unknown) =>
  JSON.parse(JSON.stringify(value).replace(/(sk-ant-[\w-]{6,}|eyJ[\w-]{10,}|Bearer [\w.-]+)/g, "[redacted]"));

export default {
  scheduled: (controller, _env, ctx) => ctx.waitUntil(AppRuntime.runPromise(startDailyBatch(controller.scheduledTime))),
  fetch: (request, env) =>
    new URL(request.url).pathname === "/__once/check-opus-5-6"
      ? checkOpus56(env).then((r) => Response.json(redact(r)))
      : handler(request),
} satisfies ExportedHandler<Env>;

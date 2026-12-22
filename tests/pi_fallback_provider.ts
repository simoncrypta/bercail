// Loaded by the installed Pi binary: no provider SDK mocks and no network calls.
import { appendFileSync } from "node:fs";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const scenario = process.env.PI_FALLBACK_CASE!;
const log = (data: unknown) => appendFileSync(process.env.PI_FALLBACK_LOG!, JSON.stringify(data) + "\n");
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
// A limit that lifts at the next whole second, as the bridge's reset header says.
const resetSoon = () => ({ "anthropic-ratelimit-unified-reset": String(Math.floor(Date.now() / 1000) + 1) });
// Scenarios whose fake-a limit lifts within a second, so the next turn goes back to it.
const lifts = ["restore", "user-reset", "followup-reset", "new-user-reset"];
// Scenarios that pause: until the time in `pausedUntil`, the provider named there answers with a
// rejected limit and its reset header, as the bridge does; after it, it succeeds.
const pausing: Record<string, string> = {
  "plan-window": "fake-a",
  "model-window": "fake-a",
  "tui-pause": "fake-a",
  "tui-esc": "fake-a",
  "sigterm-pause": "fake-a",
  "role-paused": "fake-a",
  "missing-auth": "fake-a",
  "bridge-missing-auth": "fake-a",
  "bridge-metered": "fake-a",
  "judge-paused": "opencode-go",
  "no-restore": "opencode-go",
  "opus-window": "fake-a",
  "opus-plan-window": "fake-a",
  "judge-no-fable": "fake-a",
  "cli-diagnostic": "pi-claude-cli",
};
const claims: Record<string, string> = {
  "model-window": "seven_day_opus",
  "judge-paused": "seven_day_opus",
  "opus-window": "seven_day_opus",
  "cli-diagnostic": "seven_day_opus",
};
let pausedUntil = 0;
export default function (pi: ExtensionAPI) {
  let calls = 0;
  let toolSent = false;
  let userTurns = 0;
  pi.on("session_start", (_event, ctx) => {
    if (process.env.BERCAIL_RESULT_PATH) process.env.BERCAIL_SESSION_ID = ctx.sessionManager.getSessionId();
  });
  pi.on("before_agent_start", () => {
    userTurns++;
  });
  pi.registerTool({
    name: "fallback_test_tool",
    label: "Fallback test",
    description: "Offline test tool",
    parameters: { type: "object", properties: {} } as any,
    async execute() {
      log({ type: "tool" });
      if (lifts.includes(scenario)) await sleep(1100);
      if (scenario === "user-reset" || scenario === "followup-reset") {
        pi.sendUserMessage("Second real user turn", { deliverAs: scenario === "user-reset" ? "steer" : "followUp" });
      }
      return { content: [{ type: "text", text: "offline tool result" }], details: {} };
    },
  });
  // The judge's chain names real ids: Sonnet on the bridge, then GLM on OpenCode Go.
  const catalog: Record<string, string[]> = {
    "fake-a": ["model", "other"],
    "fake-c": ["astra"],
    "claude-bridge": ["model", "claude-sonnet-5-5"],
    "pi-claude-cli": ["model"],
    "opencode-go": ["glm-5.4"],
  };
  for (const [provider, ids] of Object.entries(catalog)) {
    pi.registerProvider(provider, {
      api: "pi-fallback-test",
      baseUrl: "http://invalid.invalid",
      apiKey: provider === "opencode-go" ? "$PI_FALLBACK_GO_KEY" : "offline-test-key",
      models: ids.map((id) => ({
        id,
        name: `${provider} ${id}`,
        reasoning: true,
        input: ["text"] as ["text"],
        contextWindow: 200000,
        maxTokens: 1000,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      })),
      streamSimple(model, context, options) {
        const stream = createAssistantMessageEventStream();
        queueMicrotask(async () => {
          calls++;
          const first = model.provider === "fake-a" && model.id === "model";
          // A plan limit, which Pi still retries natively for its 429.
          let error = first ? "429 usage_limit_reached" : undefined;
          let status = first ? 429 : 200;
          let headers: Record<string, string> = {};
          if (scenario === "exhaustion") error = "429 rate_limit_error";
          if (first && scenario === "401") {
            error = "401 authentication failed; rate_limit_error";
            status = 401;
          }
          if (first && scenario.startsWith("status-only-")) {
            error = "invalid rate_limit configuration";
            status = Number(scenario.slice(12));
            headers = { "anthropic-ratelimit-unified-status": "rejected" };
          }
          if (first && scenario === "500") {
            error = "500 unrelated server failure";
            status = 500;
          }
          if (first && scenario === "403") {
            error = "403 forbidden";
            status = 403;
          }
          if (first && scenario === "400") {
            error = "400 invalid request";
            status = 400;
          }
          if (first && scenario === "context") {
            error = "context overflow: usage limit";
            status = 200;
          }
          if (first && scenario === "usage") {
            error = "You have hit your usage limit";
            status = 200;
          }
          if (first && lifts.includes(scenario)) headers = resetSoon();
          if (first && scenario === "restore" && userTurns > 1) {
            error = undefined;
            status = 200;
          }
          if (scenario === "restore" && model.provider === "opencode-go") await sleep(1100);
          if (first && (scenario === "dead-402" || scenario === "lead-dead")) {
            error = 'fake-a API error (402): 402 "You have run out of credits or need a Grok subscription."';
            status = 402;
          }
          if (first && scenario === "dead-credits") {
            error = "You need a Grok subscription to use this model";
            status = 200;
          }
          if (first && scenario === "judge-stop") {
            error = 'fake-a API error (402): 402 "You have run out of credits."';
            status = 402;
          }
          if (scenario === "lead-no-login" && model.provider === "claude-bridge") {
            error = "429 rate_limit_error";
            status = 429;
          }
          // judge-paused: GPT (fake-a) stays limited for ten more seconds; its GLM stand-in resets sooner.
          if (first && scenario === "judge-paused") headers = { "retry-after": "10" };
          // passed-reset: Pi's three attempts are limited with a reset that has already passed.
          if (first && scenario === "passed-reset") {
            error = calls <= 3 ? "429 rate_limit_error" : undefined;
            status = error ? 429 : 200;
            if (error)
              headers = {
                "anthropic-ratelimit-unified-status": "rejected",
                "anthropic-ratelimit-unified-reset": String(Math.floor(Date.now() / 1000) - 1),
              };
          }
          const pauser = pausing[scenario];
          // no-restore limits the stand-in only on the second user turn.
          if (
            model.provider === pauser &&
            (pauser === "opencode-go" || model.id === "model") &&
            (scenario !== "no-restore" || userTurns > 1)
          ) {
            // Two whole seconds ahead, so the reset is still ahead after Pi's own retries. tui-esc and
            // sigterm-pause wait ten minutes, unless the run is stopped.
            if (!pausedUntil)
              pausedUntil =
                (Math.ceil(Date.now() / 1000) + (["tui-esc", "sigterm-pause"].includes(scenario) ? 600 : 2)) * 1000;
            if (Date.now() < pausedUntil) {
              error = "429 rate_limit_error";
              status = 429;
              headers = {
                "anthropic-ratelimit-unified-status": "rejected",
                "anthropic-ratelimit-unified-representative-claim": claims[scenario] ?? "five_hour",
                "anthropic-ratelimit-unified-reset": String(pausedUntil / 1000),
              };
            } else {
              error = undefined;
              status = 200;
            }
          }
          if (first && scenario === "bridge") {
            error = "Claude Code turn failed";
            status = 200;
            headers = { "anthropic-ratelimit-unified-status": "rejected" };
          }
          if (first && scenario === "bridge-auth") {
            error = "401 authentication failed";
            status = 200;
            headers = { "anthropic-ratelimit-unified-status": "rejected" };
          }
          if (first && scenario === "bridge-success") {
            error = undefined;
            status = 200;
            headers = { "anthropic-ratelimit-unified-status": "rejected" };
          }
          if (first && scenario === "bridge-warning") {
            error = "unrelated failure";
            status = 200;
            headers = {
              "anthropic-ratelimit-unified-status": "allowed_warning",
              "anthropic-ratelimit-unified-5h-utilization": "1",
            };
          }
          if (first && scenario === "retry-success" && calls > 1) {
            error = undefined;
            status = 200;
          }
          if (first && scenario === "stale") {
            error = calls === 1 ? "429 rate_limit_error" : "unrelated failure";
            status = calls === 1 ? 429 : 200;
          }
          if (first && scenario.startsWith("safety-")) {
            error = "content was flagged for possible cybersecurity risk";
            status = Number(scenario.slice(7)) || 200;
            if (scenario === "safety-429") error += "; 429 rate_limit_error";
            if (scenario === "safety-quota") error += "; quota exceeded";
            if (scenario === "safety-header") headers = { "anthropic-ratelimit-unified-status": "rejected" };
            if (scenario === "safety-secret")
              error += "; Authorization: Bearer secret-canary-237; request body private";
            if (scenario === "safety-retry-success") {
              error = calls === 1 ? `${error}; 429 rate_limit_error` : undefined;
            }
            if (scenario === "safety-stream") {
              error = "opaque upstream failure";
              await options?.onProviderStreamEvent?.(
                { type: "error", error: { code: "content_policy_violation" } },
                model,
              );
            }
            if (scenario === "safety-sensitive") error = "Provider stopped with: sensitive";
            if (scenario === "safety-content-filter") error = "opaque upstream failure";
          }
          if (first && scenario === "refusal-error") {
            error = "model_refusal";
            status = 200;
          }
          if (first && ["refusal-stop", "refusal-stream", "harmless-quote", "ordinary-refusal"].includes(scenario)) {
            error = undefined;
            status = 200;
          }
          const toolScenario = ["tool-no-loop", "user-reset", "followup-reset"].includes(scenario);
          const emitTool = toolScenario && model.provider === "opencode-go" && !toolSent;
          if (toolScenario && model.provider === "opencode-go") {
            error = emitTool ? undefined : "429 rate_limit_error";
          }
          if (["user-reset", "followup-reset"].includes(scenario) && first && toolSent) error = undefined;
          if (scenario === "new-user-reset") {
            if (userTurns === 1 && model.provider === "opencode-go") await sleep(1100);
            if (userTurns === 1 && !first) error = undefined;
            if (userTurns === 2) error = first ? undefined : "429 rate_limit_error";
          }
          log({
            type: "request",
            provider: model.provider,
            id: model.id,
            userTurns,
            calls,
            reasoning: options?.reasoning,
            at: Date.now(),
            messages: context.messages,
          });
          // The stale case deliberately omits the next response hook entirely. pi-claude-cli runs the
          // claude CLI, so it never has a response to hand Pi.
          if (!(scenario === "stale" && calls > 1) && scenario !== "safety-absent" && scenario !== "cli-diagnostic")
            await options?.onResponse?.({ status, headers }, model);
          const output: any = {
            role: "assistant",
            content: error ? [] : [{ type: "text", text: "PI_FALLBACK_OK" }],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: error ? "error" : "stop",
            timestamp: Date.now(),
            ...(error ? { errorMessage: error } : {}),
          };
          // pi-claude-cli's limit, as real Pi 1.6.1 records it: its own wording, and the status, window
          // and reset (Unix seconds) in a diagnostic on the message.
          if (scenario === "cli-diagnostic" && error) {
            output.errorMessage = "You've hit your Opus limit · resets 5pm (America/Toronto)";
            output.diagnostics = [
              {
                type: "pi-claude-cli.rate-limit",
                timestamp: Date.now(),
                details: {
                  status: "rejected",
                  rateLimitType: claims[scenario],
                  resetsAt: pausedUntil / 1000,
                  isUsingOverage: false,
                  overageStatus: "rejected",
                },
              },
            ];
          }
          if (scenario === "refusal-stop") output.rawStopReason = "refusal";
          if (scenario === "safety-content-filter") output.rawStopReason = "incomplete.content_filter";
          if (scenario === "refusal-stream")
            await options?.onProviderStreamEvent?.({ type: "response.refusal.delta", delta: "I cannot help" }, model);
          if (scenario === "harmless-quote")
            output.content = [
              {
                type: "text",
                text: 'The log says "content was flagged for possible cybersecurity risk"; this is a quotation.',
              },
            ];
          if (scenario === "ordinary-refusal")
            output.content = [{ type: "text", text: "I cannot help with that request." }];
          if (emitTool) {
            toolSent = true;
            output.stopReason = "toolUse";
            output.content = [{ type: "toolCall", id: "offline-call", name: "fallback_test_tool", arguments: {} }];
          }
          if (scenario === "abort" && first) output.stopReason = "aborted";
          stream.push(
            error
              ? { type: "error", reason: output.stopReason, error: output }
              : { type: "done", reason: output.stopReason, message: output },
          );
          stream.end();
        });
        return stream;
      },
    });
  }
  for (const name of [
    "message_start",
    "before_agent_start",
    "agent_start",
    "turn_start",
    "turn_end",
    "agent_before_settle",
    "agent_settled",
    "model_select",
  ] as const) {
    pi.on(name as any, (event: any, ctx: any) => {
      log({
        type: "event",
        event: name,
        outcome: event.outcome,
        role: event.message?.role,
        continue: event.continue,
        model: ctx.model?.provider,
        id: ctx.model?.id,
        aborted: event.aborted,
      });
      if (name === "agent_settled" && process.env.PI_FALLBACK_TUI_SHUTDOWN) ctx.shutdown();
    });
  }
}

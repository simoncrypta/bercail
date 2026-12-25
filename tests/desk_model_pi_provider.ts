// Loaded by the installed Pi binary: two models that answer OK, no network calls.
import { type AssistantMessage, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  let cancelTest = false;
  pi.on("agent_settled", (event) => {
    if (cancelTest) pi.appendEntry("fixture-settled", event);
  });
  pi.registerProvider("fake", {
    api: "desk-model-pi",
    baseUrl: "http://invalid.invalid",
    apiKey: "offline-test-key",
    models: ["opus", "fable"].map((id) => ({
      id,
      name: id,
      reasoning: true,
      input: ["text"],
      contextWindow: 8000,
      maxTokens: 200,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    })),
    streamSimple(model, context) {
      const last = context.messages.at(-1);
      const work = last?.role === "user" && JSON.stringify(last.content).includes("Amend/publish follow-up");
      // A long run: one slow bash call, so a follow-up can arrive while it works.
      const busy = last?.role === "user" && JSON.stringify(last.content).includes("busy run");
      const write = last?.role === "user" && JSON.stringify(last.content).includes("quota run");
      if (write) cancelTest = JSON.stringify(last.content).includes("quota run cancel");
      const call = write
        ? "printf once >> writes; printf receipt-42"
        : busy
          ? "sleep 4"
          : work
            ? "git rev-parse HEAD"
            : "";
      const confirmed =
        model.id === "fable" &&
        context.messages.some((m) => m.role === "toolResult" && JSON.stringify(m.content).includes("receipt-42"));
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const message: AssistantMessage = {
          role: "assistant",
          content: call
            ? [
                {
                  type: "toolCall",
                  id: `read-${Date.now()}`,
                  name: "bash",
                  arguments: { command: call },
                },
              ]
            : [{ type: "text", text: confirmed ? "write confirmed" : "OK" }],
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
          stopReason: call ? "toolUse" : "stop",
          timestamp: Date.now(),
        };
        if (
          model.id === "opus" &&
          (last?.role === "toolResult" || JSON.stringify(last?.content).includes("Model switched: continuing")) &&
          context.messages.some((m) => m.role === "user" && JSON.stringify(m.content).includes("quota run"))
        ) {
          message.stopReason = "error";
          message.errorMessage = "usage limit (seven_day_opus)";
          message.content = [];
          message.diagnostics = [
            {
              type: "pi-claude-cli.rate-limit",
              timestamp: Date.now(),
              details: { status: "rejected", rateLimitType: "seven_day_opus", resetsAt: Date.now() / 1000 + 600 },
            },
          ];
          stream.push({ type: "error", reason: "error", error: message });
        } else stream.push({ type: "done", reason: call ? "toolUse" : "stop", message });
        stream.end();
      });
      return stream;
    },
  });
}

// Loaded by the installed Pi binary for Shep's live proof: a model with no
// network that answers each turn with "Shep report:" and the event ids it was given.
import { type AssistantMessage, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFileSync } from "node:fs";

function textOf(message: any): string {
  const c = message?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((p) => (typeof p?.text === "string" ? p.text : "")).join("\n");
  return "";
}

export default function (pi: ExtensionAPI) {
  pi.registerProvider("fake", {
    api: "shep-pi",
    baseUrl: "http://invalid.invalid",
    apiKey: "offline-test-key",
    models: [
      {
        id: process.env.SHEP_FAKE_FREE ? "model-free" : "model",
        name: "fake",
        reasoning: false,
        input: ["text"],
        contextWindow: 16000,
        maxTokens: 200,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    streamSimple(model, context) {
      // What each request sent the model, one JSON line each, for the live proof to search.
      if (process.env.SHEP_PI_REQUESTS)
        appendFileSync(process.env.SHEP_PI_REQUESTS, JSON.stringify(context.messages) + "\n");
      const stream = createAssistantMessageEventStream();
      const tail = textOf(context.messages.at(-1));
      const last = tail.startsWith("Current question snapshot (") ? textOf(context.messages.at(-2)) : tail;
      const ids = [...last.matchAll(/\[event ([^\]]+)\]/g)].map((m) => m[1]);
      const report = `Shep report: ${ids.length ? ids.join(", ") : "no events"}`;
      const chart = "```chart\ntype: bar\ndata:\nMon 1\nTue 2\n```";
      queueMicrotask(() => {
        const message: AssistantMessage = {
          role: "assistant",
          content: [{ type: "text", text: `${report} [[Done]]\n\n${chart}` }],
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
          stopReason: "stop",
          timestamp: Date.now(),
        };
        stream.push({ type: "done", reason: "stop", message });
        stream.end();
      });
      return stream;
    },
  });
}

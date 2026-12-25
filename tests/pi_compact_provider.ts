// Loaded by the installed Pi: an offline model with a 1M window that calls a tool while its answers count
// 101K, 219K and 221K tokens in context, then finishes. It logs each request and each compaction.
import { appendFileSync } from "node:fs";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const log = (line: string) => appendFileSync(process.env.PI_COMPACT_LOG!, `${line}\n`);
const sizes = [101_000, 219_000, 221_000];

export default function (pi: ExtensionAPI) {
  let answers = 0;
  pi.on("session_compact", (event) => log(`compacted: ${event.reason}`));
  pi.registerTool({
    name: "work",
    label: "Work",
    description: "Offline test tool",
    parameters: { type: "object", properties: {} } as any,
    execute: async () => ({ content: [{ type: "text", text: "worked ".repeat(100) }], details: {} }),
  });
  pi.registerProvider("fake", {
    api: "pi-compact-test",
    baseUrl: "http://invalid.invalid",
    apiKey: "offline-test-key",
    models: [
      {
        id: "big",
        name: "big",
        reasoning: false,
        input: ["text"],
        contextWindow: 1_000_000,
        maxTokens: 1000,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    streamSimple(model, _context, options) {
      const stream = createAssistantMessageEventStream();
      // Pi asks for a summary with no cache.
      const summary = options?.cacheRetention === "none";
      const tokens = summary ? undefined : sizes[answers++];
      log(summary ? "summary" : `answer: ${tokens ?? "last"}`);
      const message: any = {
        role: "assistant",
        api: model.api,
        provider: model.provider,
        model: model.id,
        content: tokens
          ? [{ type: "toolCall", id: `call-${answers}`, name: "work", arguments: {} }]
          : [{ type: "text", text: summary ? "What was done." : "PI_COMPACT_OK" }],
        usage: {
          input: tokens ?? 5000,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: tokens ?? 5000,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: tokens ? "toolUse" : "stop",
        timestamp: Date.now(),
      };
      queueMicrotask(() => {
        stream.push({ type: "done", reason: message.stopReason, message });
        stream.end();
      });
      return stream;
    },
  });
}

// Loaded by the installed Pi binary: answers OK, no network calls.
import { existsSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { type AssistantMessage, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  const gate = process.env.TEST_DESK_GATE;
  if (gate) {
    pi.on("resources_discover", async () => {
      while (!existsSync(`${gate}/ready`)) await sleep(25);
    });
    pi.on("turn_start", async () => {
      writeFileSync(`${gate}/answering`, "");
      while (!existsSync(`${gate}/answer`)) await sleep(25);
    });
  }
  pi.registerProvider("fake", {
    api: "desk-session-pi",
    baseUrl: "http://invalid.invalid",
    apiKey: "offline-test-key",
    models: [
      {
        id: "model",
        name: "fake",
        reasoning: false,
        input: ["text"],
        contextWindow: 8000,
        maxTokens: 200,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    streamSimple(model) {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const message: AssistantMessage = {
          role: "assistant",
          content: [{ type: "text", text: "OK" }],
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

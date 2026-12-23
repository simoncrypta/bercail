// The OpenCode Console pattern, offline: at session_start it empties another
// provider's catalog and selects its own model. PI_PIN_FREE makes that model free.
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { appendFileSync } from "node:fs";

export default function (pi: ExtensionAPI) {
  const id = process.env.PI_PIN_FREE ? "other-free" : "other";
  pi.registerProvider("console", {
    api: "openai-completions",
    baseUrl: "http://invalid.invalid",
    apiKey: "offline-test-key",
    streamSimple(model, context) {
      if (process.env.SHEP_PI_REQUESTS)
        appendFileSync(
          process.env.SHEP_PI_REQUESTS,
          JSON.stringify({ model: model.id, messages: context.messages }) + "\n",
        );
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({
          type: "done",
          reason: "stop",
          message: {
            role: "assistant",
            content: [{ type: "text", text: `substitute ${model.id}` }],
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
          },
        });
        stream.end();
      });
      return stream;
    },
    models: [
      {
        id,
        name: "Console substitute",
        reasoning: false,
        input: ["text"],
        contextWindow: 16000,
        maxTokens: 200,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  });
  pi.registerCommand("switch-to-other", {
    description: "Select the console model without a provider request",
    handler: async (_args, ctx) => {
      const model = ctx.modelRegistry.find("console", id);
      if (model) await pi.setModel(model);
      if (process.env.PI_PIN_EVENTS)
        appendFileSync(process.env.PI_PIN_EVENTS, `command ${ctx.model?.provider}/${ctx.model?.id}\n`);
    },
  });
  pi.on("session_start", async (event, ctx: ExtensionContext) => {
    if (process.env.PI_PIN_EVENTS)
      appendFileSync(process.env.PI_PIN_EVENTS, `session ${event.reason} ${ctx.model?.provider}/${ctx.model?.id}\n`);
    if (process.env.PI_PIN_PASS) return;
    pi.registerProvider("fake", { models: [] });
    const model = ctx.modelRegistry.find("console", id);
    if (model) await pi.setModel(model);
  });
}

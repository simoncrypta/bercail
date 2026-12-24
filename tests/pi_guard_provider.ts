// Offline provider loaded by the real Pi binary. No network.
import { createAssistantMessageEventStream, type JsonObject } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// PI_GUARD_COMMANDS: bash strings, web_fetch or web_search arguments, or another tool's name and
// input, one call each. null ends the turn there. The last message says whether the repo's git policy reached the system
// prompt. Counted by the replies in the session, so a reload, which loads this again,
// goes on where it was.
type Call = string | { query: string } | { url: string } | { tool: string; input: JsonObject };
const commands: (Call | null)[] = JSON.parse(process.env.PI_GUARD_COMMANDS || '["git push --force"]');

export default function (pi: ExtensionAPI) {
  pi.registerProvider("fake-guard", {
    api: "pi-guard-test",
    baseUrl: "http://invalid.invalid",
    apiKey: "offline-test-key",
    models: [
      {
        id: "model",
        name: "guard",
        reasoning: false,
        input: ["text"],
        contextWindow: 200000,
        maxTokens: 1000,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const calls = context.messages.filter((message) => message.role === "assistant").length + 1;
        const usage = {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        };
        const base = {
          role: "assistant" as const,
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage,
          timestamp: Date.now(),
        };
        const call = commands[calls - 1];
        if (call != null) {
          stream.push({
            type: "done",
            reason: "toolUse",
            message: {
              ...base,
              stopReason: "toolUse",
              content: [
                {
                  type: "toolCall",
                  id: `guard-call-${calls}`,
                  ...(typeof call === "string"
                    ? { name: "bash", arguments: { command: call } }
                    : "tool" in call
                      ? { name: call.tool, arguments: call.input }
                      : { name: "url" in call ? "web_fetch" : "web_search", arguments: call }),
                },
              ],
            },
          });
        } else {
          const policy = JSON.stringify(context.messages).includes("Git policy for") ? "yes" : "no";
          stream.push({
            type: "done",
            reason: "stop",
            message: {
              ...base,
              stopReason: "stop",
              content: [{ type: "text", text: `PI_GUARD_DONE policy-in-prompt=${policy}` }],
            },
          });
        }
        stream.end();
      });
      return stream;
    },
  });
}

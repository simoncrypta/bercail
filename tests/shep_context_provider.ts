// Loaded by the installed Pi binary for Shep's compaction live proof: a model
// with no network. It reports usage as the context's characters / 4, so Pi's
// threshold sees the context grow. "medium" gets an answer long enough to
// compact, "big" one that crosses the threshold; a compaction request gets
// fixed decisions; anything else is echoed.
import { type AssistantMessage, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

function textOf(message: any): string {
  const c = message?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c))
    return c
      .map((p) => (typeof p?.text === "string" ? p.text : typeof p?.thinking === "string" ? p.thinking : ""))
      .join("\n");
  return "";
}

export default function (pi: ExtensionAPI) {
  pi.on("session_before_compact", async ({ reason, signal }) => {
    if (reason !== "threshold") return;
    const hold = join(homedir(), "hold-compaction");
    while (existsSync(hold)) await setTimeout(50, undefined, { signal });
  });

  pi.registerProvider("fake", {
    api: "shep-context",
    baseUrl: "http://invalid.invalid",
    apiKey: "offline-test-key",
    models: ["desk", "model"].map((id) => ({
      id,
      name: id,
      reasoning: false,
      input: ["text"],
      contextWindow: 64000,
      maxTokens: 32000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    })),
    streamSimple(model, context) {
      if (model.id !== "model") throw new Error(`Shep used ${model.id} instead of its pin`);
      const stream = createAssistantMessageEventStream();
      const tail = textOf(context.messages.at(-1));
      const last = (tail.startsWith("Current question snapshot (") ? textOf(context.messages.at(-2)) : tail).trim();
      let text: string;
      if (last.includes("You are compacting the conversation of Shep")) {
        text = "### Decisions\n- LIVE-DECISION: ship live-1 once reviewed\n### Open questions\n- none";
      } else if (last === "medium") {
        text = "Shep medium: " + "lorem ipsum dolor sit amet ".repeat(600);
      } else if (last === "big") {
        text = "Shep big: " + "lorem ipsum dolor sit amet ".repeat(4000);
      } else {
        text = `Shep ok: ${last.slice(0, 40).replace(/\s+/g, " ")}`;
      }
      // Pi 1.5 hands a transcript with no systemPrompt: kept as the proof's thresholds were set.
      const parts = [(context as { systemPrompt?: string }).systemPrompt ?? "", ...context.messages.map(textOf)];
      const rules = parts.flatMap((part) => part.match(/LIVE-RULE-[A-Z]+/g) ?? []);
      writeFileSync(join(homedir(), "provider-rules"), rules.join(" "));
      const chars = parts.reduce((n, part) => n + part.length, 0);
      const input = Math.ceil(chars / 4),
        output = Math.ceil(text.length / 4);
      queueMicrotask(() => {
        const message: AssistantMessage = {
          role: "assistant",
          content: [{ type: "text", text }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: {
            input,
            output,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: input + output,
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

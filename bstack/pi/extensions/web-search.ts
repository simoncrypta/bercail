// Ask the web holder, and supply web_search on Exa when Pi has no search provider.
import { existsSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, truncateHead, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { DEFAULT_RESULTS, DEFAULT_SECONDS, MAX_RESULTS, MAX_SECONDS, search, SHARED_LIMIT } from "./exa.ts";
import { stateDir, webRoles } from "./guard.ts";

const fail = (error: string) => ({
  content: [{ type: "text" as const, text: `Error: ${error}` }],
  details: {},
  isError: true,
});

export default function (pi: ExtensionAPI) {
  // Other providers may register in session_start, even when loaded after us.
  pi.on("resources_discover", () => {
    if (!webRoles.has(process.env.BERCAIL_ROLE ?? "")) return;
    if (pi.getAllTools().some((tool) => tool.name === "web_search")) return;
    pi.registerTool({
      name: "web_search",
      label: "Web Search",
      description: [
        "Search the web and return matching titles, URLs, and relevant text highlights.",
        "Use this when you need current information, documentation, facts, or URLs you don't already have.",
        `Output is truncated to ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB.`,
      ].join(" "),
      promptSnippet: "Search the web for current information, documentation, and URLs",
      parameters: Type.Object({
        query: Type.String({ description: "What to search for. Clear, descriptive queries work well." }),
        num_results: Type.Optional(
          Type.Number({ description: `Number of results to return (default ${DEFAULT_RESULTS}, max ${MAX_RESULTS})` }),
        ),
        timeout: Type.Optional(
          Type.Number({ description: `Seconds to wait (default ${DEFAULT_SECONDS}, max ${MAX_SECONDS})` }),
        ),
      }),
      async execute(_id, params, signal) {
        // Read at each call: the guard sets the key after this extension loads.
        const key = process.env.EXA_API_KEY?.trim() ?? "";
        const backend = key ? "exa" : "exa-free";
        const found = await search(params, key, signal);
        if ("error" in found) {
          // Only direct search uses Pi's key. The confined reader cannot change its quota.
          const advice = " Wait or restart Pi with EXA_API_KEY or a 1Password reference in [bstack] exa_key_ref.";
          return fail(found.error === SHARED_LIMIT ? found.error + advice : found.error);
        }
        const cut = truncateHead(found.text);
        const note = cut.truncated
          ? `\n\n[Output truncated: ${cut.outputLines} of ${cut.totalLines} lines. Narrow the query or ask for fewer results.]`
          : "";
        return {
          content: [{ type: "text" as const, text: `Backend: ${backend}\n\n${cut.content}${note}` }],
          details: { backend, truncated: cut.truncated },
        };
      },
    });
  });

  // Register before Pi resolves --tools, independently of the search provider.
  const role = process.env.BERCAIL_ROLE || "lead";
  if (!webRoles.has(role)) return;
  pi.registerTool({
    name: "web_ask",
    label: "Ask the Web",
    description:
      "Ask a public question for a short answer with checked quotes and sources. Never send private code or secrets.",
    promptSnippet: "Ask a public question and get a short answer with sources",
    parameters: Type.Object({ question: Type.String({ minLength: 1, maxLength: 1000 }) }),
    async execute(_id, params, signal) {
      const question = params.question.trim();
      if (!question || question.length > 1000) return fail("Ask a public question of 1 to 1000 characters.");
      const fallback = (why: string) =>
        fail(`${why} Use web_search${role === "shep-bg" ? "" : " or web_fetch"} instead.`);
      const web = join(stateDir(), "web");
      // The marker also stands while 1Password is asking. Never start the holder or wait for approval.
      if (existsSync(join(web, "key-stopped"))) return fallback("The web holder's key is unavailable.");
      const timeout = AbortSignal.timeout(125_000); // Allow the holder to report its own 120 s limit.
      try {
        const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
        stop.throwIfAborted();
        const socket = connect({ path: join(web, "holder.sock"), signal: stop });
        socket.write(`${JSON.stringify({ op: "ask", question, role })}\n`);
        const { text, error } = (await json(socket)) as { text?: unknown; error?: unknown };
        if (typeof error === "string") return fallback(error);
        if (typeof text !== "string" || !text) return fallback("The web holder sent no answer.");
        return { content: [{ type: "text" as const, text }], details: {} };
      } catch {
        if (signal?.aborted) return fail("web_ask cancelled");
        return fallback(timeout.aborted ? "The web reader timed out." : "The web holder is unavailable.");
      }
    },
  });
}

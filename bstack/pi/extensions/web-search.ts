// Supply web_search when Pi has no provider, on Exa's hosted search (exa.ts).
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, truncateHead, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { DEFAULT_RESULTS, DEFAULT_SECONDS, MAX_RESULTS, MAX_SECONDS, search } from "./exa.ts";
import { webRoles } from "./guard.ts";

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
        const fail = (error: string) => ({
          content: [{ type: "text" as const, text: `Error: ${error}` }],
          details: {},
          isError: true,
        });
        // Read at each call: the guard sets the key after this extension loads.
        const key = process.env.EXA_API_KEY?.trim() ?? "";
        const backend = key ? "exa" : "exa-free";
        const found = await search(params, key, signal);
        if ("error" in found) return fail(found.error);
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
}

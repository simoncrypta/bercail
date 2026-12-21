// Supply web_search when Pi has no provider. Exa's hosted search accepts the
// same request with a personal key or without one on the shared quota.
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, truncateHead, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { webRoles } from "./guard.ts";

const EXA_MCP_URL = "https://mcp.exa.ai/mcp";
const DEFAULT_RESULTS = 8;
const MAX_RESULTS = 20;
const DEFAULT_SECONDS = 25;
const MAX_SECONDS = 60;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

// An error whose message is ours alone, safe to hand the model.
class SearchError extends Error {}

// Bound the response before parsing it, even without a Content-Length.
async function readCapped(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    total += read.value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      throw new SearchError("Exa's reply exceeded 4 MB. Ask for fewer results.");
    }
    chunks.push(read.value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

type Reply = {
  id: number;
  error?: unknown;
  result?: { isError?: boolean; content?: { type?: string; text?: unknown }[] };
};

// Match the call's id: an event stream can also carry progress notifications.
function parseReply(raw: string): Reply {
  const frames = /^(event|data):/m.test(raw)
    ? raw.split(/\r?\n\r?\n/).map((frame) =>
        frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n"),
      )
    : [raw];
  for (const frame of frames) {
    try {
      const reply = JSON.parse(frame) as Reply;
      if (reply?.id === 1) return reply;
    } catch {
      continue;
    }
  }
  throw new SearchError("Exa sent no matching search reply.");
}

async function searchExa(query: string, numResults: number, key: string, signal: AbortSignal) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (key) headers["x-api-key"] = key;
  const response = await fetch(EXA_MCP_URL, {
    method: "POST",
    headers,
    // A redirect would carry the key to another host.
    redirect: "error",
    signal,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "web_search_exa", arguments: { query, numResults } },
    }),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status !== 429) throw new SearchError(`Exa search failed (HTTP ${response.status}).`);
    throw new SearchError(
      key
        ? "Exa rate-limited this key (HTTP 429): wait a minute and search again."
        : "Exa's shared quota is rate-limited (HTTP 429). Wait or restart Pi with EXA_API_KEY or a 1Password reference in [bstack] exa_key_ref.",
    );
  }
  const reply = parseReply(await readCapped(response));
  if (reply.error || reply.result?.isError || !Array.isArray(reply.result?.content))
    throw new SearchError("Exa search returned an error.");
  const text = reply.result.content
    .flatMap((part) =>
      part.type === "text" && typeof part.text === "string" && part.text.trim() ? [part.text.trim()] : [],
    )
    .join("\n\n");
  // Exa may echo what it was sent; the key never reaches the model.
  return key ? text.replaceAll(key, "[REDACTED]").replaceAll(encodeURIComponent(key), "[REDACTED]") : text;
}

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
        const query = params.query.trim();
        if (!query) return fail("query must not be empty");
        const numResults = Math.min(Math.max(Math.round(params.num_results ?? DEFAULT_RESULTS), 1), MAX_RESULTS);
        const seconds = Math.min(Math.max(params.timeout ?? DEFAULT_SECONDS, 1), MAX_SECONDS);
        const timeout = AbortSignal.timeout(Math.round(seconds * 1000));
        // Read at each call: the guard sets the key after this extension loads.
        const key = process.env.EXA_API_KEY?.trim() ?? "";
        const backend = key ? "exa" : "exa-free";
        let text: string;
        try {
          text = await searchExa(query, numResults, key, signal ? AbortSignal.any([signal, timeout]) : timeout);
        } catch (error) {
          if (signal?.aborted) return fail("search cancelled");
          if (timeout.aborted) return fail(`timed out after ${seconds}s`);
          // A network error's text may carry the key or the query.
          return fail(error instanceof SearchError ? error.message : "Exa search failed: could not reach mcp.exa.ai.");
        }
        const cut = truncateHead(text || "(no results)");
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

// One search on Exa's hosted endpoint, with a personal key or without one on the shared
// quota. No import: Pi loads it for web-search.ts, and plain Node for web-holder.ts.
const EXA_MCP_URL = "https://mcp.exa.ai/mcp";
export const DEFAULT_RESULTS = 8;
export const MAX_RESULTS = 20;
export const DEFAULT_SECONDS = 25;
export const MAX_SECONDS = 60;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

// An error whose message is ours alone, safe to hand the model.
class SearchError extends Error {
  // Exa's status when it refused the key itself.
  refused?: number;
}

function failure(message: string, key: string, status: number) {
  const error = new SearchError(message);
  // No such key, or one with no credits left. Not 403, which one blocked query can get too.
  if (key && (status === 401 || status === 402)) error.refused = status;
  return error;
}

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
    if (response.status !== 429) throw failure(`Exa search failed (HTTP ${response.status}).`, key, response.status);
    throw new SearchError(
      key
        ? "Exa rate-limited this key (HTTP 429): wait a minute and search again."
        : "Exa's shared quota is rate-limited (HTTP 429). Wait or restart Pi with EXA_API_KEY or a 1Password reference in [bstack] exa_key_ref.",
    );
  }
  const reply = parseReply(await readCapped(response));
  if (reply.error || reply.result?.isError || !Array.isArray(reply.result?.content)) {
    // Exa's MCP server also puts its API's status in the text of a reply that is itself a 200.
    const [, status] = /^web_search_exa error \((\d+)\)/.exec(String(reply.result?.content?.[0]?.text)) ?? [];
    throw failure("Exa search returned an error.", key, Number(status));
  }
  const text = reply.result.content
    .flatMap((part) =>
      part.type === "text" && typeof part.text === "string" && part.text.trim() ? [part.text.trim()] : [],
    )
    .join("\n\n");
  // Exa may echo what it was sent; the key never reaches the model.
  return key ? text.replaceAll(key, "[REDACTED]").replaceAll(encodeURIComponent(key), "[REDACTED]") : text;
}

/** The results' text, or an error that names neither the key nor the query, with Exa's status when it refused the key. */
export async function search(
  params: { query: string; num_results?: number; timeout?: number },
  key: string,
  signal: AbortSignal | undefined,
): Promise<{ text: string } | { error: string; refused?: number }> {
  const query = params.query.trim();
  if (!query) return { error: "query must not be empty" };
  const numResults = Math.min(Math.max(Math.round(params.num_results ?? DEFAULT_RESULTS), 1), MAX_RESULTS);
  const seconds = Math.min(Math.max(params.timeout ?? DEFAULT_SECONDS, 1), MAX_SECONDS);
  const timeout = AbortSignal.timeout(Math.round(seconds * 1000));
  try {
    const text = await searchExa(query, numResults, key, signal ? AbortSignal.any([signal, timeout]) : timeout);
    return { text: text || "(no results)" };
  } catch (error) {
    if (signal?.aborted) return { error: "search cancelled" };
    if (timeout.aborted) return { error: `timed out after ${seconds}s` };
    // A network error's text may carry the key or the query.
    if (!(error instanceof SearchError)) return { error: "Exa search failed: could not reach mcp.exa.ai." };
    return { error: error.message, ...(error.refused && { refused: error.refused }) };
  }
}

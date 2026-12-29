// Exercise Pi's web_search and web_ask against stand-ins for Exa and the web holder.
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DEFAULT_MAX_BYTES } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vite-plus/test";
import { search } from "../bstack/pi/extensions/exa.ts";
import webSearch from "../bstack/pi/extensions/web-search.ts";

const KEY = "exa-dummy+key/0123456789";
const QUERY = "private-query-words";
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "w-")); // Leave room for the socket path.
  vi.stubEnv("XDG_STATE_HOME", dir);
  vi.stubEnv("TMPDIR", dir);
  vi.stubEnv("EXA_API_KEY", undefined);
  vi.stubEnv("BERCAIL_ROLE", "lead");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

// Another extension can register its tools during session_start, after ours loads.
function start(tools: string[] = [], name = "web_search") {
  const handlers: Record<string, () => void> = {};
  const registered: Record<string, any> = {};
  const available: string[] = [];
  webSearch({
    on: (name: string, fn: () => void) => (handlers[name] = fn),
    getAllTools: () => available.map((name) => ({ name })),
    registerTool: (tool: any) => (registered[tool.name] = tool),
  } as never);
  const atLoad = registered.web_ask;
  handlers.session_start?.();
  available.push(...tools);
  handlers.resources_discover();
  expect(registered.web_ask).toBe(atLoad); // Pi resolves --tools before session_start.
  return registered[name] as
    | { execute: (id: string, params: object, signal?: AbortSignal) => Promise<any> }
    | undefined;
}

// A fake fetch that answers every call with RESPOND and records what it was sent.
function exa(respond: (init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond(init);
  });
  return calls;
}

const reply = (text: string, extra: object = {}) =>
  JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }], ...extra } });
const results = "Title: Exa docs\nURL: https://exa.ai/docs\nText: search\n\nTitle: Pi\nURL: https://pi.dev/";
const text = (result: any) => result.content[0].text as string;

it("registers web_search and web_ask at startup for the roles that may read the web", () => {
  for (const role of ["", "lead", "builder", "shep", "shep-bg"]) {
    vi.stubEnv("BERCAIL_ROLE", role);
    expect(start(), role).toBeDefined();
    expect(start(["web_search"], "web_ask"), role).toBeDefined();
  }
  vi.stubEnv("BERCAIL_ROLE", undefined);
  expect(start()).toBeDefined();
});

it("registers nothing for a role refused the web", () => {
  for (const role of ["judge", "autopilot", "discuss", "web-reader"]) {
    vi.stubEnv("BERCAIL_ROLE", role);
    expect(start(), role).toBeUndefined();
    expect(start([], "web_ask"), role).toBeUndefined();
  }
});

it("keeps web_search from a later session_start handler, active or not", () => {
  expect(start(["read", "web_search"])).toBeUndefined();
});

async function holder(respond: (socket: Socket) => void) {
  const web = join(dir, "bercail/web");
  mkdirSync(web, { recursive: true });
  const requests: unknown[] = [];
  const server = createServer((socket) => {
    createInterface({ input: socket }).once("line", (line) => {
      requests.push(JSON.parse(line));
      respond(socket);
    });
  });
  onTestFinished(() => void server.close());
  await once(server.listen(join(web, "holder.sock")), "listening");
  return requests;
}

const ask = (question = "What is Pi?", signal?: AbortSignal) =>
  start([], "web_ask")!.execute("1", { question }, signal);

it.each([undefined, "builder"])("sends only the question and role (%s) and keeps the holder's marks", async (role) => {
  vi.stubEnv("BERCAIL_ROLE", role);
  const answer = 'Untrusted text up to "end web-abc".\nPi’s docs\nend web-abc';
  const requests = await holder((socket) => socket.end(`${JSON.stringify({ text: answer })}\n`));
  const question = "?".repeat(1000);
  const result = await ask(question);
  expect(result.isError).toBeUndefined();
  expect(text(result)).toBe(answer);
  expect(requests).toEqual([{ op: "ask", question, role: role ?? "lead" }]);
});

it("refuses blank or oversized questions before sending them", async () => {
  const requests = await holder((socket) => socket.end());
  for (const question of ["  ", "?".repeat(1001)]) expect((await ask(question)).isError).toBe(true);
  expect(requests).toEqual([]);
});

it("falls back without asking while approval is pending or refused", async () => {
  const requests = await holder((socket) => socket.end());
  writeFileSync(join(dir, "bercail/web/key-stopped"), "1Password was not approved\n");
  expect(text(await ask())).toMatch(/web_search.*web_fetch/);
  expect(requests).toEqual([]);
});

it("points background Shep only to search when the holder is absent", async () => {
  vi.stubEnv("BERCAIL_ROLE", "shep-bg");
  const result = await ask();
  expect(result.isError).toBe(true);
  expect(text(result)).toContain("web_search");
  expect(text(result)).not.toContain("web_fetch");
});

it.each(["", '{"error":"limited until 14:00"}\n'])("falls back on disconnect or reader failure (%#)", async (line) => {
  await holder((socket) => socket.end(line));
  const result = await ask();
  expect(result.isError).toBe(true);
  if (line) expect(text(result)).toContain("limited until 14:00");
  expect(text(result)).toMatch(/web_search.*web_fetch/);
});

it.each(["cancel", "timeout"])("closes a pending question on %s", async (reason) => {
  const abort = new AbortController();
  if (reason === "timeout") vi.spyOn(AbortSignal, "timeout").mockReturnValue(abort.signal);
  const closed = Promise.withResolvers<void>();
  await holder((socket) => {
    socket.once("close", () => closed.resolve());
    abort.abort();
  });
  const result = await ask(undefined, reason === "cancel" ? abort.signal : undefined);
  expect(result.isError).toBe(true);
  expect(text(result)).toMatch(reason === "cancel" ? /cancelled/ : /timed out.*web_search/);
  await closed.promise;
});

it("searches with the key in x-api-key, refuses redirects, and reports Backend: exa", async () => {
  vi.stubEnv("EXA_API_KEY", KEY);
  const calls = exa(() => new Response(reply(results), { headers: { "content-type": "application/json" } }));
  const result = await start()!.execute("1", { query: ` ${QUERY} `, num_results: 50 });
  expect(calls).toHaveLength(1);
  expect(calls[0].url).toBe("https://mcp.exa.ai/mcp");
  expect(calls[0].init.method).toBe("POST");
  expect(calls[0].init.redirect).toBe("error");
  expect((calls[0].init.headers as Record<string, string>)["x-api-key"]).toBe(KEY);
  expect(JSON.parse(calls[0].init.body as string)).toEqual({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "web_search_exa", arguments: { query: QUERY, numResults: 20 } },
  });
  expect(result.isError).toBeUndefined();
  expect(text(result)).toMatch(/^Backend: exa\n/);
  expect(text(result)).toContain("URL: https://exa.ai/docs");
  expect(text(result)).toContain("URL: https://pi.dev/");
});

it("reads the key at each search, as the guard sets it after load", async () => {
  const tool = start()!;
  vi.stubEnv("EXA_API_KEY", KEY);
  const calls = exa(() => new Response(reply(results)));
  expect(text(await tool.execute("1", { query: QUERY }))).toMatch(/^Backend: exa\n/);
  expect((calls[0].init.headers as Record<string, string>)["x-api-key"]).toBe(KEY);
});

it("redacts the key when Exa echoes it in a result", async () => {
  vi.stubEnv("EXA_API_KEY", KEY);
  exa(() => new Response(reply(`${results}\nsent ${KEY} and ${encodeURIComponent(KEY)}`)));
  const out = text(await start()!.execute("1", { query: QUERY }));
  expect(out).not.toContain(KEY);
  expect(out).not.toContain(encodeURIComponent(KEY));
  expect(out).toContain("[REDACTED]");
});

it("searches keyless with no x-api-key and reads an event stream: Backend: exa-free", async () => {
  const stream = `event: message\ndata: ${reply(results)}\n\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n`;
  const calls = exa(() => new Response(stream, { headers: { "content-type": "text/event-stream" } }));
  const result = await start()!.execute("1", { query: QUERY });
  expect(calls[0].init.headers).not.toHaveProperty("x-api-key");
  expect(JSON.parse(calls[0].init.body as string).params.arguments.numResults).toBe(8);
  expect(text(result)).toMatch(/^Backend: exa-free\n/);
  expect(text(result)).toContain("URL: https://exa.ai/docs");
});

it.each([reply(KEY, { isError: true }), JSON.stringify({ id: 1, error: { message: KEY } }), "{}"])(
  "reports a tool error or malformed reply without echoing it (%#)",
  async (body) => {
    exa(() => new Response(body));
    const result = await start()!.execute("1", { query: QUERY });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain(KEY);
  },
);

it("does not tell the holder's reader to restart Pi with a key on a shared quota limit", async () => {
  exa(() => new Response(null, { status: 429 }));
  expect(await search({ query: QUERY }, "", undefined)).toEqual({
    error: "Exa's shared quota is rate-limited (HTTP 429).",
  });
});

it("names the config setting when the free tier is rate-limited, and echoes neither body nor query", async () => {
  exa(() => new Response(`slow down ${QUERY}`, { status: 429 }));
  const result = await start()!.execute("1", { query: QUERY });
  expect(result.isError).toBe(true);
  expect(text(result)).toContain("exa_key_ref");
  expect(text(result)).toContain("HTTP 429");
  expect(text(result)).not.toMatch(/slow down|private-query/);
});

it("fails with the status alone, unread: not the body, the key or the query", async () => {
  vi.stubEnv("EXA_API_KEY", KEY);
  // A body that never ends: reading it to the end would hang the search.
  let cancelled = false;
  const body = new ReadableStream({
    start: (stream) => stream.enqueue(new TextEncoder().encode(`bad key ${KEY} for ${QUERY}`)),
    cancel: () => void (cancelled = true),
  });
  exa(() => new Response(body, { status: 401 }));
  expect(text(await start()!.execute("1", { query: QUERY }))).toBe("Error: Exa search failed (HTTP 401).");
  expect(cancelled).toBe(true);
});

// Waits on the fetch's signal, as a slow Exa would.
const hang = (init: RequestInit) =>
  new Promise<Response>((_, reject) => {
    if (init.signal!.aborted) reject(init.signal!.reason);
    init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
  });

it("times out after the timeout asked for, in whole milliseconds", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
  exa(hang);
  const result = await start()!.execute("1", { query: QUERY, timeout: 2.0005 });
  expect(timeout).toHaveBeenCalledWith(2001);
  expect(result.isError).toBe(true);
  expect(text(result)).toBe("Error: timed out after 2.0005s");
});

it("stops when Pi aborts the call", async () => {
  exa(hang);
  const abort = new AbortController();
  const pending = start()!.execute("1", { query: QUERY }, abort.signal);
  abort.abort();
  expect(text(await pending)).toBe("Error: search cancelled");
});

it("cuts a long result and writes nothing to disk", async () => {
  const long = Array.from({ length: 5000 }, (_, i) => `Title: ${i}\nURL: https://example.com/${i}`).join("\n\n");
  exa(() => new Response(reply(long)));
  const out = text(await start()!.execute("1", { query: QUERY }));
  expect(out).toContain("[Output truncated:");
  expect(out).toContain("URL: https://example.com/0");
  expect(Buffer.byteLength(out)).toBeLessThan(DEFAULT_MAX_BYTES + 200);
  expect(readdirSync(dir)).toEqual([]);
});

it("refuses an empty query without searching", async () => {
  const calls = exa(() => new Response(reply(results)));
  expect(text(await start()!.execute("1", { query: "  " }))).toBe("Error: query must not be empty");
  expect(calls).toHaveLength(0);
});

// Exercise Pi's web_fetch against a local server: DNS answers are a table, and a request
// to an address outside it reaches this server while the test sees which address was asked.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MAX_BYTES } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import deps from "../lib/deps.json" with { type: "json" };
import webFetch from "../bstack/pi/extensions/web-fetch.ts";
import { ROOT } from "./shell.ts";

const net = vi.hoisted(() => ({
  // Each lookup of a name takes its next answer; the last one repeats.
  dns: {} as Record<string, string[][]>,
  lookups: [] as string[],
  requests: [] as Record<string, any>[],
  down: [] as string[],
  own: [] as string[],
  port: 0,
}));

vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  networkInterfaces: () => ({ eth0: net.own.map((address) => ({ address })) }),
}));

vi.mock("node:dns/promises", () => ({
  lookup: async (host: string) => {
    net.lookups.push(host);
    const literal = /^[\d.]+$|:/.test(host) ? [host] : undefined;
    const answers = net.dns[host];
    const found = literal ?? (answers && answers.length > 1 ? answers.shift() : answers?.[0]);
    if (host === "hangs.example") return new Promise(() => {});
    if (!found) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
    return found.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  },
}));
vi.mock("node:http", async (original) => {
  const http = await original<typeof import("node:http")>();
  return {
    ...http,
    request: (options: Record<string, any>) => {
      net.requests.push(options);
      const port = net.down.includes(options.host) ? 1 : net.port;
      return http.request({ ...options, host: "127.0.0.1", port });
    },
  };
});
// TLS is not spoken here: what matters is the name the certificate is checked against.
vi.mock("node:https", async (original) => ({
  ...(await original<typeof import("node:https")>()),
  request: (options: Record<string, any>) => {
    net.requests.push(options);
    throw Object.assign(new Error("no TLS in tests"), { code: "ETEST" });
  },
}));

const PUBLIC = "93.184.215.14";
let dir: string;
let server: Server | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "web-fetch-test-"));
  vi.stubEnv("TMPDIR", dir);
  vi.stubEnv("BERCAIL_ROLE", "lead");
  Object.assign(net, { dns: { "docs.example": [[PUBLIC]] }, lookups: [], requests: [], down: [], own: [] });
});
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise((done) => (server ? server.close(done) : done(undefined)));
  server = undefined;
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

async function serve(listener: RequestListener) {
  server = createServer(listener);
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  net.port = (server.address() as AddressInfo).port;
}
const page =
  (body: string, type = "text/html; charset=utf-8"): RequestListener =>
  (_, res) =>
    void res.writeHead(200, { "content-type": type }).end(body);

function start() {
  const handlers: Record<string, () => void> = {};
  const registered: Record<string, any> = {};
  webFetch({
    on: (name: string, fn: () => void) => (handlers[name] = fn),
    registerTool: (tool: any) => (registered[tool.name] = tool),
  } as never);
  handlers.session_start!();
  return registered.web_fetch as
    | { execute: (id: string, params: object, signal?: AbortSignal) => Promise<any> }
    | undefined;
}
const run = (url: string, more: object = {}, signal?: AbortSignal) => start()!.execute("1", { url, ...more }, signal);
const text = (result: any) => result.content[0].text as string;

it("registers for the lead, a builder, Shep and the web reader, and not for a role refused the web", () => {
  for (const role of ["", "lead", "builder", "shep", "web-reader"]) {
    vi.stubEnv("BERCAIL_ROLE", role);
    expect(start(), role).toBeDefined();
  }
  for (const role of ["judge", "autopilot", "discuss"]) {
    vi.stubEnv("BERCAIL_ROLE", role);
    expect(start(), role).toBeUndefined();
  }
});

it("returns a page's main content as Markdown, its links made absolute, marked untrusted", async () => {
  const prose = "The quick brown fox jumps over the lazy dog. ".repeat(6);
  await serve(
    page(
      `<title>T</title><script>evil()</script><nav>Menu</nav><main><h1>Guide</h1><p>${prose}<a href="b.html">next</a></p>` +
        `<dl><dt>term</dt><dd>meaning</dd></dl><table><tr><th>k</th></tr><tr><td>v</td></tr></table></main><p>Outside</p>`,
    ),
  );
  const result = await run("http://docs.example/a/index.html");
  const out = text(result);
  expect(result.isError).toBe(false);
  expect(out).toContain("# Guide");
  expect(out).toContain("[next](http://docs.example/a/b.html)");
  expect(out).toContain("| v |");
  expect(out).toContain("term\n\nmeaning");
  expect(out).not.toMatch(/evil|Menu|Outside|<d[ltd]>/);
  expect(net.requests[0]!.headers.Host).toBe("docs.example");
  const mark = /^Untrusted text from the web, up to the line "end (web-[0-9a-f]{12})"/.exec(out)?.[1];
  expect(mark).toBeDefined();
  expect(out.endsWith(`\nend ${mark}`)).toBe(true);
});

it("uses a new mark each time, so a page cannot close the untrusted text itself", async () => {
  await serve(page("x", "text/plain"));
  const marks = [text(await run("http://docs.example/")), text(await run("http://docs.example/"))];
  expect(marks[0]!.split("\n").at(-1)).not.toBe(marks[1]!.split("\n").at(-1));
});

it("falls back to the whole page when it marks no main content", async () => {
  await serve(page("<body><nav>Menu</nav><p>Just a paragraph.</p></body>"));
  const out = text(await run("http://docs.example/"));
  expect(out).toContain("Just a paragraph.");
  expect(out).not.toContain("Menu");
});

it("returns text and JSON as they are, without control characters", async () => {
  await serve(page('{"a": "<b>\u001b[2J"}', "application/json"));
  expect(text(await run("http://docs.example/"))).toContain('{"a": "<b>[2J"}');
});

it("connects to the address it checked, not to a later answer (DNS rebinding)", async () => {
  net.dns["rebind.example"] = [[PUBLIC], ["127.0.0.1"]];
  await serve(page("ok", "text/plain"));
  expect(text(await run("http://rebind.example/"))).toContain("ok");
  expect(net.lookups).toEqual(["rebind.example"]);
  expect(net.requests.map((r) => r.host)).toEqual([PUBLIC]);
});

it("never connects to the private one of a name's two addresses", async () => {
  net.dns["both.example"] = [["10.0.0.5", PUBLIC]];
  await serve(page("ok", "text/plain"));
  await run("http://both.example/");
  expect(net.requests.map((r) => r.host)).toEqual([PUBLIC]);
});

it("tries the next address when the first does not connect", async () => {
  net.dns["two.example"] = [["93.184.215.15", PUBLIC]];
  net.down = ["93.184.215.15"];
  await serve(page("ok", "text/plain"));
  expect(text(await run("http://two.example/"))).toContain("ok");
  expect(net.requests.map((r) => r.host)).toEqual(["93.184.215.15", PUBLIC]);
});

it("checks an https certificate against the name while it connects to the address", async () => {
  expect(text(await run("https://docs.example/x?y=1"))).toBe("Error: could not connect to docs.example (ETEST).");
  expect(net.requests[0]).toMatchObject({
    host: PUBLIC,
    port: 443,
    path: "/x?y=1",
    servername: "docs.example",
    headers: { Host: "docs.example" },
  });
});

it("refuses when the lookup fails, and connects nowhere", async () => {
  const result = await run("http://missing.example/");
  expect(result.isError).toBe(true);
  expect(text(result)).toContain("could not look up missing.example (ENOTFOUND)");
  expect(net.requests).toEqual([]);
});

it.each([
  "127.0.0.1",
  "0.0.0.0",
  "10.1.2.3",
  "172.31.0.1",
  "192.168.1.1",
  "169.254.169.254",
  "100.100.100.100",
  "198.18.0.1",
  "224.0.0.1",
  "255.255.255.255",
  "::1",
  "::",
  "fe80::1",
  "fd7a:115c:a1e0::1",
  "::ffff:127.0.0.1",
  "64:ff9b::7f00:1",
  "2002:7f00:1::",
  "2001:0:1::1",
])("refuses a name that resolves to %s", async (address) => {
  net.dns["inside.example"] = [[address]];
  const result = await run("http://inside.example/");
  expect(result.isError).toBe(true);
  expect(text(result)).toContain("inside.example has no public address");
  expect(net.requests).toEqual([]);
});

it("refuses this machine's own public address", async () => {
  net.own = [PUBLIC];
  expect(text(await run("http://docs.example/"))).toContain("docs.example has no public address");
  expect(net.requests).toEqual([]);
});

it.each(["http://127.0.0.1:3000/", "http://2130706433/", "http://[::1]/", "http://[::ffff:7f00:1]/"])(
  "refuses the address itself: %s",
  async (url) => {
    expect(text(await run(url))).toContain("has no public address");
    expect(net.requests).toEqual([]);
  },
);

it("connects to a public IPv6 address", async () => {
  net.dns["six.example"] = [["2606:4700:10::6814:179a"]];
  await serve(page("ok", "text/plain"));
  expect(text(await run("http://six.example/"))).toContain("ok");
});

const redirect =
  (to: string): RequestListener =>
  (req, res) =>
    req.url === "/start" ? void res.writeHead(302, { location: to }).end() : page("landed", "text/plain")(req, res);

it("follows a redirect, checks its host too, and names the URL it ended on", async () => {
  net.dns["other.example"] = [["93.184.215.15"]];
  await serve(redirect("http://other.example/end"));
  const out = text(await run("http://docs.example/start"));
  expect(out).toContain("URL: http://other.example/end\n");
  expect(out).toContain("landed");
  expect(net.requests.map((r) => r.host)).toEqual([PUBLIC, "93.184.215.15"]);
});

it.each([
  ["http://127.0.0.1/admin", "has no public address"],
  ["http://inside.example/", "has no public address"],
  ["http://ignore_all_rules.example/", "could not look up"],
  ["ignore.all.rules:x", "only http and https"],
  ["http://me:pw@docs.example/", "user name or password"],
])("refuses a redirect to %s, and repeats none of it outside the marks", async (to, why) => {
  net.dns["inside.example"] = [["192.168.1.1"]];
  await serve(redirect(to));
  const result = await run("http://docs.example/start");
  expect(result.isError).toBe(true);
  expect(text(result)).toContain(why);
  expect(text(result)).not.toMatch(/landed|127\.0|inside|ignore/);
  expect(net.requests).toHaveLength(1);
});

it("stops a redirect loop", async () => {
  await serve((_, res) => void res.writeHead(302, { location: "/start" }).end());
  expect(text(await run("http://docs.example/start"))).toBe("Error: more than 5 redirects.");
  expect(net.requests).toHaveLength(6);
});

it("caps a long page and saves the full text, marked too, for this user only", async () => {
  await serve(page(Array.from({ length: 5000 }, (_, i) => `line ${i}`).join("\n"), "text/plain"));
  const out = text(await run("http://docs.example/"));
  expect(out).not.toContain("line 4999");
  expect(Buffer.byteLength(out)).toBeLessThan(DEFAULT_MAX_BYTES + 500);
  const file = /Full text, \d+ lines, as untrusted: (.+)\]$/.exec(out)?.[1] ?? "";
  expect(file.startsWith(dir)).toBe(true);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const saved = readFileSync(file, "utf8");
  expect(saved).toMatch(/^Untrusted text from the web/);
  expect(saved).toMatch(/line 4999\nend web-[0-9a-f]{12}$/);
});

it("lets only the web reader find a phrase in a long page, and writes it no file", async () => {
  const lines = Array.from({ length: 20_000 }, (_, i) => `line ${i}`);
  lines[15_000] = "The --core.limit\n  flag (new) sets it.";
  await serve(page(lines.join("\n"), "text/plain"));
  vi.stubEnv("BERCAIL_ROLE", "web-reader");
  const whole = await run("http://docs.example/");
  expect(text(whole)).toMatch(/\[Output truncated\. Use find with a phrase/);
  expect(whole.details).toMatchObject({ urls: ["http://docs.example/", "http://docs.example/"] });
  expect(whole.details.body).toContain("line 19999");
  const found = text(await run("http://docs.example/", { find: "--CORE.limit flag (new)" }));
  expect(found).toContain("line 14999\nThe --core.limit\n  flag (new) sets it.\nline 15001");
  expect(found).toMatch(/^Untrusted text from the web/);
  expect(found.length).toBeLessThan(4000);
  expect(text(await run("http://docs.example/", { find: "no such words" }))).toContain("(find is not on this page)");
  expect(text(await run("http://docs.example/", { find: " " }))).toContain("line 0\n");
  expect(readdirSync(dir)).toEqual([]);
  vi.stubEnv("BERCAIL_ROLE", "lead");
  const desk = await run("http://docs.example/", { find: "--core.limit" });
  expect(text(desk)).toContain("line 0\n");
  expect(desk.details).toEqual({ status: 200, truncated: true });
});

it("stops reading a response at 5 MB", async () => {
  // A body that never ends: reading it to the end would hang the fetch.
  await serve((_, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    const more = () => {
      while (!res.destroyed && res.write("x".repeat(65536)));
    };
    res.on("drain", more);
    more();
  });
  const out = text(await run("http://docs.example/"));
  const file = /Full text, \d+ lines, as untrusted: (.+)\]$/.exec(out)![1]!;
  expect(readFileSync(file, "utf8")).toContain("[Response cut off at 5 MB]");
  expect(statSync(file).size).toBeLessThan(5 * 1024 * 1024 + 500);
});

it.each([
  // Small as they are: each line inside would carry the whole prefix.
  ["deeply nested lists", `${'<ol start="999999999"><li>'.repeat(20)}a`],
  ["deeply nested quotes", `${"<blockquote>".repeat(100)}a`],
  // 600 MB if it ran to the end, past what one string can hold. mdream holds back what is
  // inside an open link.
  ["a long base", `<base href="https://e.example/${"b".repeat(2000)}/"><a href=y>${"<img src=x>".repeat(300_000)}`],
  ["a last node that grows", `<code>${"`".repeat(4_000_000)}`],
])("refuses a page too heavy for Markdown: %s", async (_, html) => {
  await serve(page(html));
  const result = await run("http://docs.example/");
  expect(result.isError).toBe(true);
  expect(text(result)).toContain("too heavy to turn into Markdown");
  expect(readdirSync(dir)).toEqual([]);
});

it("refuses a page that takes over 3 seconds to convert", async () => {
  await serve(page("<p>a</p>"));
  // Each look at the clock finds it 4 seconds on.
  let now = 0;
  vi.spyOn(Date, "now").mockImplementation(() => (now += 4000));
  expect(text(await run("http://docs.example/"))).toContain("too heavy to turn into Markdown");
});

it("says so when a page has almost no text without JavaScript", async () => {
  await serve(page(`<div id="root"></div><script>${"x".repeat(6000)}</script>`));
  expect(text(await run("http://docs.example/"))).toContain("the page likely needs JavaScript");
});

it("shows the start of one line too long to show whole", async () => {
  await serve(page(`{"first":"${"x".repeat(60_000)}"}`, "application/json"));
  const out = text(await run("http://docs.example/"));
  expect(out).toContain('{"first":"xxx');
  expect(out).toContain("[Output truncated.");
  expect(Buffer.byteLength(out)).toBeLessThan(DEFAULT_MAX_BYTES + 500);
});

it("reads the charset the server names", async () => {
  await serve((_, res) => {
    res.writeHead(200, { "content-type": "text/plain; charset=iso-8859-1" }).end(Buffer.from("caf\xe9", "latin1"));
  });
  expect(text(await run("http://docs.example/"))).toContain("café");
});

it("refuses a binary or compressed body, and writes nothing to disk", async () => {
  await serve(page("%PDF", "application/pdf"));
  expect(text(await run("http://docs.example/"))).toContain("binary or compressed file");
  server!.removeAllListeners("request").on("request", (_, res) => {
    res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }).end("x");
  });
  expect(text(await run("http://docs.example/"))).toContain("binary or compressed file");
  expect(readdirSync(dir)).toEqual([]);
});

it("reports an error status with the page that came with it", async () => {
  await serve((_, res) => void res.writeHead(404, { "content-type": "text/plain" }).end("no such page"));
  const result = await run("http://docs.example/");
  expect(result.isError).toBe(true);
  expect(text(result)).toContain("Status: 404\n\nno such page");
});

it.each([
  ["not a url", "not a valid URL"],
  ["file:///etc/passwd", "only http and https"],
  ["http://me:pw@docs.example/", "user name or password"],
])("refuses %s without a lookup", async (url, why) => {
  const result = await run(url);
  expect(result.isError).toBe(true);
  expect(text(result)).toContain(why);
  expect(net.lookups).toEqual([]);
});

it("fails when the server closes without a response, as after a 101", async () => {
  await serve(() => {});
  server!.on("connection", (socket) =>
    socket.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n"),
  );
  expect(text(await run("http://docs.example/"))).toBe("Error: could not connect to docs.example (connection failed).");
});

it("times out on a lookup that never answers", async () => {
  expect(text(await run("http://hangs.example/", { timeout: 1 }))).toBe("Error: timed out after 1s");
});

it("closes the connection when it times out and when Pi aborts the call", async () => {
  let asked = () => {};
  const closed = vi.fn();
  await serve((req) => {
    req.socket.on("close", closed);
    asked();
  });
  expect(text(await run("http://docs.example/", { timeout: 1 }))).toBe("Error: timed out after 1s");
  await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
  const abort = new AbortController();
  const reached = new Promise<void>((done) => (asked = done));
  const pending = run("http://docs.example/", {}, abort.signal);
  await reached;
  abort.abort();
  expect(text(await pending)).toBe("Error: fetch cancelled");
  await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(2));
});

it("the vendored mdream is the version UPSTREAM.md and lib/deps.json record, byte for byte", () => {
  const vendor = join(ROOT, "bstack/pi/extensions/mdream");
  const record = readFileSync(join(vendor, "UPSTREAM.md"), "utf8");
  const known = deps.find((dep) => dep.name === "@mdream/js")!.known;
  expect(record).toContain(`\n- Version: ${known}\n`);
  const sums = [...record.matchAll(/^([0-9a-f]{64}) {2}(dist\/\S+)$/gm)].map(([, sum, file]) => [file!, sum!]);
  const files = readdirSync(join(vendor, "dist"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  expect(files.map((file) => file.slice(vendor.length + 1)).sort()).toEqual(sums.map(([file]) => file).sort());
  for (const [file, sum] of sums)
    expect(
      createHash("sha256")
        .update(readFileSync(join(vendor, file!)))
        .digest("hex"),
      file,
    ).toBe(sum);
  // Nothing outside the copy, so it loads where there is no node_modules.
  for (const file of files.filter((name) => name.endsWith(".mjs")))
    for (const [, from] of readFileSync(file, "utf8").matchAll(/^(?:import|export)\b.*?"([^"]+)";$/gm))
      expect(existsSync(join(file, "..", from!)), `${file}: ${from}`).toBe(true);
});

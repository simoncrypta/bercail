// siblings.ts: when the lead's Pi settles, it ends its own finished builders and
// judges through hc. A stand-in hc on PATH answers ls and get from files and logs
// every call, so the test sees which terminals the extension ended.
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import siblings from "../bstack/pi/extensions/siblings.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "siblings-"));
  for (const key of Object.keys(process.env))
    if (/^(HC_|HERDR_|BERCAIL_|BEADS_|BD_)/.test(key) || key === "BASH_ENV") vi.stubEnv(key, undefined);
  for (const key of ["HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR", "TMPDIR"])
    vi.stubEnv(key, dir);
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "hc"));
  writeFileSync(
    join(dir, "bin/hc"),
    `#!/bin/sh
printf '%s\\n' "$*" >>'${dir}/hc.log'
case "$1" in
  ls) cat '${dir}/hc/ls.json' ;;
  get) cat '${dir}/hc/'"$2"'.json' || { echo '{"error":{"kind":"not_found"}}' >&2; exit 3; } ;;
  kill) printf '{}\\n' ;;
esac
`,
    { mode: 0o755 },
  );
  vi.stubEnv("PATH", `${dir}/bin:${process.env.PATH}`);
  vi.stubEnv("HC_TERMINAL_ID", "t1");
  writeFileSync(join(dir, "hc.log"), "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

type T = { address: string; parent: string; status: string; turn: number; role?: string; state?: string };

// hc's view: ls gives the status as a word and no labels, get gives both.
const terminals = (...list: T[]) => {
  const row = (t: T) => ({ address: t.address, parent: t.parent, state: t.state ?? "live", turn: t.turn });
  writeFileSync(
    join(dir, "hc/ls.json"),
    JSON.stringify({ terminals: list.map((t) => ({ ...row(t), status: t.status })) }),
  );
  for (const t of list)
    writeFileSync(
      join(dir, `hc/${t.address}.json`),
      JSON.stringify({
        ...row(t),
        status: { app: "pi", state: t.status },
        labels: t.role ? { "bercail.role": t.role } : {},
      }),
    );
};

// Load the extension into a stand-in Pi, settle it once, and return hc's calls.
const settle = async (aborted = false) => {
  const handlers: Record<string, (event: { aborted: boolean }) => Promise<unknown>> = {};
  siblings({ on: (event: string, handler: (typeof handlers)[string]) => (handlers[event] = handler) } as never);
  await handlers.agent_settled?.({ aborted });
  return readFileSync(join(dir, "hc.log"), "utf8").split("\n").filter(Boolean);
};

it("ends the lead's finished builders and judges, and nothing still working or blocked", async () => {
  terminals(
    { address: "t2", parent: "t1", status: "done", turn: 1, role: "bstack-builder" },
    { address: "t3", parent: "t1", status: "idle", turn: 2, role: "bstack-judge" },
    { address: "t4", parent: "t1", status: "done", turn: 1, role: "bstack-builder-fable" },
    { address: "t5", parent: "t1", status: "working", turn: 1, role: "bstack-builder" },
    { address: "t6", parent: "t1", status: "blocked", turn: 1, role: "bstack-judge" },
  );
  const kills = (await settle()).filter((c) => c.startsWith("kill"));
  expect(kills).toEqual(["kill t2 --json", "kill t3 --json", "kill t4 --json"]);
});

it("leaves another lead's siblings, other roles, and a sibling that has not finished its first turn", async () => {
  terminals(
    { address: "t2", parent: "t9", status: "done", turn: 1, role: "bstack-builder" },
    { address: "t3", parent: "t1", status: "done", turn: 1, role: "bstack-autopilot" },
    { address: "t4", parent: "t1", status: "done", turn: 1 },
    { address: "t5", parent: "t1", status: "idle", turn: 0, role: "bstack-judge" },
    { address: "t6", parent: "t1", status: "done", turn: 1, role: "bstack-judge", state: "finished" },
  );
  expect((await settle()).filter((c) => c.startsWith("kill"))).toEqual([]);
});

it("does not end a sibling the lead sent more work after hc listed it", async () => {
  terminals({ address: "t2", parent: "t1", status: "done", turn: 1, role: "bstack-builder" });
  // get sees it working again.
  writeFileSync(
    join(dir, "hc/t2.json"),
    JSON.stringify({
      address: "t2",
      parent: "t1",
      state: "live",
      turn: 1,
      status: { app: "pi", state: "working" },
      labels: { "bercail.role": "bstack-builder" },
    }),
  );
  expect(await settle()).toEqual(["ls --json", "get t2 --json"]);
});

it("ends nothing when the person stopped the lead with Escape", async () => {
  terminals({ address: "t2", parent: "t1", status: "done", turn: 1, role: "bstack-builder" });
  expect(await settle(true)).toEqual([]);
});

it("a sibling gone between ls and get does not keep the next one alive", async () => {
  terminals(
    { address: "t2", parent: "t1", status: "done", turn: 1, role: "bstack-builder" },
    { address: "t3", parent: "t1", status: "done", turn: 1, role: "bstack-judge" },
  );
  rmSync(join(dir, "hc/t2.json"));
  expect((await settle()).filter((c) => c.startsWith("kill"))).toEqual(["kill t3 --json"]);
});

it("does nothing outside an hc terminal", async () => {
  vi.stubEnv("HC_TERMINAL_ID", undefined);
  terminals({ address: "t2", parent: "t1", status: "done", turn: 1, role: "bstack-builder" });
  const handlers: Record<string, unknown> = {};
  siblings({ on: (event: string, handler: unknown) => (handlers[event] = handler) } as never);
  expect(handlers).toEqual({});
});

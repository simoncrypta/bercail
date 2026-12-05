// bercail shep runtime (src/runtime.ts): what source and install a machine
// has, and which running desks recorded what they loaded.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { platformLayer } from "../src/platform/layer.ts";
import { runtimeIdentity } from "../src/runtime.ts";

const host = () =>
  platformLayer({ os: "linux", target: "linux-x64" }).pipe(
    Layer.provideMerge(NodeServices.layer),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: dir, PATH: join(dir, "bin") } }))),
  );
// This process's start time, as /proc/self/stat's field 22 gives it.
const ownTicks = () => {
  const stat = readFileSync("/proc/self/stat", "utf8");
  return stat.slice(stat.lastIndexOf(")") + 2).split(/\s+/)[19];
};

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "shep-runtime-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// The shipped command, with only the tools and records in this private home.
const snapshot = (env: Record<string, string> = {}) =>
  JSON.parse(
    execFileSync(process.execPath, [join(import.meta.dirname, "../src/main.ts"), "shep", "runtime"], {
      cwd: dir,
      env: { HOME: dir, PATH: join(dir, "bin"), BERCAIL_SHARE_DIR: join(dir, "share"), ...env },
      encoding: "utf8",
      timeout: 8000,
    }),
  ) as {
    source_revision: string;
    files: Array<{ resource: string; source: string; installed: string }>;
    loaded: unknown;
  };
const put = (path: string, data: string | Buffer) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data, { mode: 0o755 });
};
const item = "shep/SHEP.md";
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const none = "UNKNOWN (no live startup evidence)";

it.skipIf(process.platform === "win32")(
  "reports only the recorded source, never cwd, a lossy alias or a parent revision",
  () => {
    const record = join(dir, "share/source-path"),
      source = join(dir, "clone "),
      head = "a".repeat(40);
    const git = join(dir, "bin/git");
    put(
      git,
      `#!/bin/sh\necho called >"$0.called"\n[ "$4" != --is-inside-work-tree ] || echo "\${INSIDE:-true}"\nprintf '%s\\n' "\${PREFIX:-}" ${head}\n`,
    );
    put(join(dir, item), "unrelated cwd");
    put(join(source, item), "actual source");
    const row = (env: Record<string, string> = {}) => {
      const s = snapshot(env);
      return [s.source_revision, s.files.find((f) => f.resource === item)?.source];
    };
    expect(row()).toEqual(["UNKNOWN", "UNKNOWN"]);
    for (const unusable of [".\n", `${source}\0\n`, Buffer.concat([Buffer.from(source), Buffer.of(255, 10)])]) {
      put(record, unusable);
      expect(row({ BERCAIL_ROOT: source })).toEqual(["UNKNOWN", "UNKNOWN"]);
    }
    expect(existsSync(`${git}.called`)).toBe(false);
    put(record, `${source}\n`);
    expect(row()).toEqual([head, digest("actual source")]);
    expect(row({ PREFIX: "child/" })).toEqual(["UNKNOWN", digest("actual source")]);
    // Bare and administrative directories also have an empty prefix.
    expect(row({ INSIDE: "false" })).toEqual(["UNKNOWN", digest("actual source")]);
  },
);

it.skipIf(process.platform !== "linux")(
  "loads from the state directory the startup writer used, not a symlink/.. alias",
  () => {
    const inner = join(dir, "physical/inner");
    mkdirSync(inner, { recursive: true });
    const link = join(dir, "state-link");
    symlinkSync(inner, link);
    const xdg = `${link}/..`;
    const rel = "bercail/runtime/live.json";
    const actual = { pid: process.pid, start_ticks: ownTicks(), desk: "t9", generation: "writer" };
    put(join(xdg, rel), JSON.stringify(actual)); // publishRuntime uses path.join
    put(join(dir, "physical", rel), JSON.stringify({ ...actual, generation: "other directory" }));
    expect(snapshot({ XDG_STATE_HOME: xdg }).loaded).toEqual([actual]);
  },
);

it.skipIf(process.platform !== "linux")("rejects a non-PID and a reused PID, but keeps a live legacy desk", () => {
  const state = join(dir, ".local/state/bercail");
  put(
    join(state, "runtime/fake.json"),
    JSON.stringify({ pid: [process.pid], start_ticks: ownTicks(), generation: "wrong" }),
  );
  const record = join(state, "desk-sessions/t9.json"),
    desk = { pid: process.pid, address: "t9", session: "s" };
  put(record, JSON.stringify({ ...desk, start_ticks: `${ownTicks()}0` }));
  expect(snapshot().loaded).toBe(none);
  for (const fields of [desk, { ...desk, start_ticks: ownTicks() }]) {
    put(record, JSON.stringify(fields));
    expect(snapshot().loaded).toMatchObject([{ desk: "t9", generation: "UNKNOWN", guard_generation: "UNKNOWN" }]);
  }
});

it.skipIf(process.platform === "win32")("does not open a FIFO for blocking reads or hash an oversized resource", () => {
  const share = join(dir, "share");
  mkdirSync(join(share, "shep"), { recursive: true });
  execFileSync("mkfifo", [join(share, item), join(share, "source-path")]);
  const tooBig = join(share, "shep/BACKGROUND.md");
  put(tooBig, "");
  truncateSync(tooBig, 4 * 1024 ** 2 + 1);
  const { files } = snapshot();
  for (const resource of [item, "shep/BACKGROUND.md"])
    expect(files.find((f) => f.resource === resource)?.installed).toBe("UNKNOWN");
});

it.effect("same-version different installed bytes are drift; a live legacy process has UNKNOWN loaded generation", () =>
  Effect.gen(function* () {
    const source = join(dir, "source");
    const share = join(dir, "share");
    const state = join(dir, "state");
    mkdirSync(join(source, "shep"), { recursive: true });
    mkdirSync(join(share, "shep"), { recursive: true });
    mkdirSync(join(state, "desk-sessions"), { recursive: true });
    writeFileSync(join(source, "shep/SHEP.md"), "version 0.16.0\nnew rules");
    writeFileSync(join(share, "shep/SHEP.md"), "version 0.16.0\nold rules");
    writeFileSync(
      join(state, "desk-sessions/t9.json"),
      JSON.stringify({ pid: process.pid, address: "t9", session: "s" }),
    );
    const identity = yield* runtimeIdentity(source, share, state, join(dir, "config"));
    expect(identity.drift).toContain("shep/SHEP.md");
    expect(identity.loaded).toMatchObject([{ desk: "t9", generation: "UNKNOWN", guard_generation: "UNKNOWN" }]);
  }).pipe(Effect.provide(host())),
);

it.effect("loaded identity is startup evidence, never a hash of today's replaced files", () =>
  Effect.gen(function* () {
    const state = join(dir, "state");
    mkdirSync(join(state, "runtime"), { recursive: true });
    const loaded = {
      pid: process.pid,
      start_ticks: ownTicks(),
      desk: "t9",
      session: "s",
      generation: "old-evaluated-generation",
      guard_generation: "UNKNOWN",
      effective_prompt_sha256: "captured-prompt",
    };
    writeFileSync(join(state, `runtime/${process.pid}.json`), JSON.stringify(loaded));
    const identity = yield* runtimeIdentity(join(dir, "source"), join(dir, "share"), state, join(dir, "config"));
    expect(identity.loaded).toEqual([loaded]);
    expect(identity.authority).toBe(false);
  }).pipe(Effect.provide(host())),
);

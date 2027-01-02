// bercail config get (src/commands/config.ts): one config.toml value as bercail
// reads it. The wrapper's own cases through bin/bercail; the rest in process,
// against what bash's get printed (lib/toml.sh's toml_get and toml_value).
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Exit, Layer } from "effect";
import { TestConsole } from "effect/testing";
import { platformLayer } from "../src/platform/layer.ts";
import { runCli } from "../src/usage.ts";

const ROOT = join(import.meta.dirname, "..");
// bash, and bin/bercail with it, is not on the Windows CI job.
const posixOnly = it.skipIf(process.platform === "win32");
const HARD = readFileSync(join(ROOT, "tests/fixtures/config-hard.toml"), "utf8");
const usage = expect.stringMatching(/^bercail config (get|set): [^\n]+\n$/);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "config-get-"));
  mkdirSync(join(dir, ".config/bercail"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const configFile = () => join(dir, ".config/bercail/config.toml");
// Only what a run needs: never the desk's HC_*, BERCAIL_* or the real HOME.
const env = () => ({ PATH: `${dirname(process.execPath)}:${process.env.PATH}`, HOME: dir, TMPDIR: dir, LC_ALL: "C" });
const run = (args: ReadonlyArray<string>) => {
  const { stdout, stderr, status } = spawnSync("bash", args, { cwd: ROOT, env: env(), encoding: "utf8" });
  return { stdout, stderr, status };
};
// As a person runs it: bin/bercail hands get to this clone's src/main.ts.
const cli = (...words: Array<string>) => run([join(ROOT, "bin/bercail"), "config", ...words]);

const compiled = (...words: Array<string>) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(runCli(["config", "get", ...words]));
    const text = (lines: ReadonlyArray<unknown>) => lines.map((line) => `${String(line)}\n`).join("");
    return {
      stdout: text(yield* TestConsole.logLines),
      stderr: text(yield* TestConsole.errorLines),
      ok: Exit.isSuccess(exit),
    };
  }).pipe(
    Effect.provide(
      platformLayer({ os: "linux", target: "linux-x64" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, TestConsole.layer)),
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: env() }))),
      ),
    ),
    Effect.runPromise,
  );

posixOnly("bercail config get prints a value as bercail reads it, and exits 1 for a key that is not set", () => {
  writeFileSync(configFile(), `${HARD}[--help]\n--version = "v"\n`);
  expect(cli("get", 'policy."~/Work/a.b"', "commit")).toEqual({ stdout: "allow\n", stderr: "", status: 0 });
  expect(cli("get", "--", "--help", "--version")).toEqual({ stdout: "v\n", stderr: "", status: 0 });
  expect(cli("get", "layout", "--bogus")).toEqual({ stdout: "", stderr: usage, status: 2 });
  expect(cli("get", "layout", "no_such")).toEqual({ stdout: "", stderr: "", status: 1 });
  const help = cli("get", "--help");
  expect([help.status, help.stderr]).toEqual([0, ""]);
  expect(help.stdout).toContain("bercail config get");
  expect(cli("set", "layout", "review")).toEqual({ stdout: "", stderr: usage, status: 2 });
});

const settings = () => JSON.parse(cli("settings").stdout);
const layout = (review: boolean, focus: boolean) => [
  { id: "layout.auto_review", value: review },
  { id: "layout.focus_follows_mouse", value: focus },
];
const roles = "lead autopilot shep discuss background builder builder_small judge web_reader".split(" ");
const models = (saved: Record<string, string[] | null> = {}) =>
  roles.map((role) => ({ id: `models.${role}`, value: role in saved ? saved[role] : [] }));
const preferences = () => join(dir, ".local/state/bercail/shep/preferences.md");

posixOnly("config settings distinguishes missing files from unreadable ones", () => {
  expect(settings()).toEqual({ layout: layout(true, false), models: models(), rules: [] });
  mkdirSync(preferences(), { recursive: true });
  for (const bad of ["[broken", Buffer.from([0xff])]) {
    writeFileSync(configFile(), bad);
    expect(settings()).toEqual({ layout: null, models: null, rules: null });
  }
});

posixOnly("config settings shows only layout switches, saved model order and numbered rules", () => {
  const switches = "[layout]\nauto_review = false\nfocus_follows_mouse = true";
  const routes = '[models]\nlead = ["opus", "openai/gpt-6.2-sol"]\njudge = "secret"\nshep = []';
  writeFileSync(configFile(), `${switches}\n${routes}\nbuilder = ["/key/file"]\n[bstack]\nexa_key_ref = "dummy-key"`);
  mkdirSync(dirname(preferences()), { recursive: true });
  const rule = "2025-01-01 [app] keep this";
  writeFileSync(preferences(), `# private note\n- ${rule}\n`);
  expect(settings()).toEqual({
    layout: layout(false, true),
    models: models({ lead: ["opus", "openai/gpt-6.2-sol"], judge: null, shep: null, builder: null }),
    rules: [{ id: expect.stringMatching(/^rule\.1\.[0-9a-f]{64}$/), value: `1. ${rule}` }],
  });
});

posixOnly("config search keeps an unsafe path protected but never prints a pasted key or token", () => {
  const file = join(dir, "agents.op");
  writeFileSync(file, "dummy-token");
  chmodSync(file, 0o644);
  const search = (path: string) => {
    writeFileSync(configFile(), `[bstack]\nexa_key_ref = "dummy-key"\nop_service_account = "${path}"\n`);
    const result = cli("search");
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(result.stdout).not.toMatch(/dummy-key|dummy-token/);
    return JSON.parse(result.stdout);
  };
  expect(search("~/agents.op")).toEqual({ file, problem: `${file} is readable by others; chmod 600 it` });
  for (const bad of ["dummy-token", ""]) expect(search(bad)).toEqual({ problem: expect.stringContaining("path") });
});

it("a whole number prints as written, past 2^53 and -0 too, and DEL is escaped in an array", async () => {
  writeFileSync(configFile(), '[n]\nbig = -12345678901234567890\nzero = -0\nlist = [-0, 9007199254740993, "\u007f"]\n');
  expect((await compiled("n", "big")).stdout).toBe("-12345678901234567890\n");
  expect((await compiled("n", "zero")).stdout).toBe("-0\n");
  expect((await compiled("n", "list")).stdout).toBe('[-0,9007199254740993,"\\u007f"]\n');
});

// bash's awk took a backslash in a word as an escape (-v); the port does not.
it("a backslash in a section or key is looked up as written", async () => {
  writeFileSync(configFile(), '["a\\\\b"]\n"c\\\\d" = "found"\n"c\\td" = "tab"\n');
  expect(await compiled('"a\\\\b"', "c\\d")).toEqual({ stdout: "found\n", stderr: "", ok: true });
  expect(await compiled('"a\\\\b"', "c\\td")).toEqual({ stdout: "", stderr: "", ok: false });
});

it("any other number of words is usage, and a missing or folder config.toml prints nothing", async () => {
  for (const words of [[], ["layout"], ["layout", "review", "x"]]) {
    expect(await compiled(...words), words.join(" ")).toEqual({ stdout: "", stderr: usage, ok: false });
  }
  expect(await compiled("layout", "review")).toEqual({ stdout: "", stderr: "", ok: false });
  mkdirSync(configFile());
  expect(await compiled("layout", "review")).toEqual({ stdout: "", stderr: "", ok: false });
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a missing config needs no search account, but an unreadable one cannot rule it out",
  () => {
    expect(cli("search")).toEqual({ status: 0, stdout: "{}\n", stderr: "" });
    writeFileSync(configFile(), HARD, { mode: 0 });
    expect(cli("get", "layout", "review")).toEqual({ stdout: "", stderr: "", status: 1 });
    expect(cli("search")).toEqual({ status: 1, stdout: "", stderr: expect.stringContaining("config.toml") });
  },
);

posixOnly("a config.toml pipe is missing, not a stream to wait on", () => {
  expect(spawnSync("mkfifo", [configFile()], { env: env() }).status).toBe(0);
  const result = spawnSync(process.execPath, ["src/main.ts", "config", "get", "layout", "review"], {
    cwd: ROOT,
    env: env(),
    encoding: "utf8",
    timeout: 10_000,
    killSignal: "SIGKILL",
  });
  expect(result).toMatchObject({ status: 1, stdout: "", stderr: "" });
});

// What get adds to the reader: a raw value as written, a string's control
// characters and trailing lines kept, the root and an empty key, a quoted or
// spaced path, a later line, and a name that is no section.
const EDGE = [
  'top = "root"',
  '"" = "empty key"',
  "[v]",
  "raw = 1.5 # c",
  "ctl = '''\u0001 \u001b[31m'''",
  'trail = """',
  "two blank lines after",
  "",
  '"""',
  'list = [ "q\\"\\n\u0001" , true, -3 ]',
  "dup = 1",
  'dup = "two"',
  '[ a . "b.c" ]',
  'x = "mixed"',
].join("\n");

const SAME: ReadonlyArray<readonly [string, string, string]> = [
  [HARD, "layout", "auto_review"],
  [HARD, "bstack", "fallback"],
  [HARD, "git", "esc\tape"],
  [HARD, 'policy."~/Work/a.b"', "rules"],
  [HARD, "layout.", "review"],
  [HARD, "layout]", "review"],
  [HARD, "policy", "commit"],
  [EDGE, "", "top"],
  [EDGE, "", ""],
  ...["raw", "ctl", "trail", "list", "dup"].map((key) => [EDGE, "v", key] as const),
  [EDGE, ' a."b.c" ', "x"],
  [EDGE, "a.b.c", "x"],
];

// bash's get, from before the port.
const ORACLE =
  'source lib/toml.sh; s=0; toml_get "$1" "$2" "$3" >/dev/null 2>&1 || s=$?; [ "$s" -ne 1 ] || exit 1; toml_value "$1" "$2" "$3"; echo';

posixOnly("prints what bash's get printed, and fails where it failed", async () => {
  const file = configFile();
  for (const [text, section, key] of SAME) {
    writeFileSync(file, text);
    const { stdout, stderr, status } = run(["-c", ORACLE, "_", file, section, key]);
    expect(await compiled(section, key), `${section} ${key}`).toEqual({ stdout, stderr, ok: status === 0 });
  }
});

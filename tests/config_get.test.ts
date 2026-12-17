// bercail config get (src/commands/config.ts): one config.toml value as bercail
// reads it. The wrapper's own cases through bin/bercail; the rest in process,
// against what bash's get printed (lib/toml.sh's toml_get and toml_value).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Exit, Layer } from "effect";
import { Command } from "effect/cli";
import { TestConsole } from "effect/testing";
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "../src/cli.ts";
import { platformLayer } from "../src/platform/layer.ts";

const ROOT = join(import.meta.dirname, "..");
// bash, and bin/bercail with it, is not on the Windows CI job.
const posixOnly = it.skipIf(process.platform === "win32");
const HARD = readFileSync(join(ROOT, "tests/fixtures/config-hard.toml"), "utf8");
const USAGE =
  "error: usage: bercail config get <section> <key> | set <section> <key> <value> [--dry-run] | unset <section> <key> [--dry-run]\n";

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

// The compiled command in this process, its words after -- as bin/bercail passes them.
const compiled = (...words: Array<string>) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(
      Command.runWith(bercail, { version: manifest.version })(["config", "get", "--", ...words]),
    );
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
  expect(cli("get", "--help", "--version"), "words like flags").toEqual({ stdout: "v\n", stderr: "", status: 0 });
  expect(cli("get", "layout", "no_such")).toEqual({ stdout: "", stderr: "", status: 1 });
  const help = cli("get", "--help");
  expect([help.status, help.stderr], "config get --help: bercail help's config line").toEqual([0, ""]);
  expect(help.stdout).toMatch(/^bercail config {2,}A config\.toml value/);
  expect(cli("set", "layout", "review"), "set's usage, as get's").toEqual({ stdout: "", stderr: USAGE, status: 2 });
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
    expect(await compiled(...words), words.join(" ")).toEqual({ stdout: "", stderr: USAGE, ok: false });
  }
  expect(await compiled("layout", "review")).toEqual({ stdout: "", stderr: "", ok: false });
  mkdirSync(configFile());
  expect(await compiled("layout", "review")).toEqual({ stdout: "", stderr: "", ok: false });
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "an unreadable file is not a successful empty value",
  () => {
    writeFileSync(configFile(), HARD, { mode: 0 });
    expect(cli("get", "layout", "review")).toEqual({ stdout: "", stderr: "", status: 1 });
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

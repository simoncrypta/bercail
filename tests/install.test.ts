// bercail install (src/commands/install.ts): what it asks, and the argv it runs
// for each missing tool. Proc, Which and the terminal are fakes: no installer,
// mise, hc or herdr-core ever starts, whatever the host has on PATH. The tests
// that run the real CLI give it stand-ins and a HOME, XDG folders and runtime
// folder of its own, so no hc it could reach is the person's.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Exit, Layer, Option, Terminal } from "effect";
import { Command } from "effect/cli";
import { TestConsole } from "effect/testing";
import { onTestFinished } from "vite-plus/test";
import manifest from "../manifest.json" with { type: "json" };
import { install as command } from "../src/commands/install.ts";
import { Env, Host, Proc, Which } from "../src/platform/capabilities.ts";
import { UserConfig } from "../src/platform/config.ts";
import { Platform } from "../src/platform/Platform.ts";

interface Run {
  readonly argv: Array<string>;
  readonly env: Record<string, string> | undefined;
}

// A host on OS where only PRESENT is on PATH. ANSWERS are what the person
// types, one per question; FAILING installs exit 1.
const host = (
  os: "linux" | "windows",
  present: ReadonlyArray<string>,
  answers: Array<string>,
  runs: Array<Run>,
  failing: ReadonlyArray<string> = [],
  target = os === "linux" ? "linux-x64" : "windows-x64",
) =>
  Layer.mergeAll(
    Layer.succeed(Platform, { os, target }),
    Layer.succeed(UserConfig, { file: "config.toml", records: Option.none(), config: {}, utf8: true }),
    Layer.succeed(Which, {
      find: (command) => Effect.succeed(present.includes(command) ? Option.some(`/bin/${command}`) : Option.none()),
    }),
    Layer.succeed(Host, {
      name: Effect.succeed(os),
      worktrunk: os === "windows" ? "git-wt" : "wt",
      program: (name) => name,
      uid: undefined,
      memory: Effect.succeed({ free: 0, total: 0 }),
    }),
    Layer.succeed(Env, { vars: Effect.succeed({ PATH: "/bin" }), namesIntact: Effect.succeed(true) }),
    Layer.succeed(Proc, {
      run: (command, args, options) => {
        const argv = [command, ...args];
        runs.push({ argv, env: options?.env });
        return Effect.succeed({ exitCode: failing.some((s) => argv.includes(s)) ? 1 : 0, stdout: "", stderr: "" });
      },
      lines: () => Effect.die("not used") as never,
    }),
    Layer.succeed(
      Terminal.Terminal,
      Terminal.make({
        columns: Effect.succeed(80),
        rows: Effect.succeed(24),
        size: Effect.die("not used"),
        readInput: Effect.die("not used"),
        readLine: Effect.suspend(() => {
          const answer = answers.shift();
          return answer === undefined ? Effect.fail(new Terminal.QuitError()) : Effect.succeed(answer);
        }),
        display: () => Effect.void,
      }),
    ),
  ).pipe(Layer.provideMerge(NodeServices.layer));

const install = (...args: Array<string>) => Command.runWith(command, { version: manifest.version })(args);

const LINUX_TOOLS = ["pi", "herdr-app", "hc", "wt", "tuicr", "bd", "jq", "fzf", "bgrep", "git"];

it.effect("asks before each missing tool and runs only what was answered yes, never herdr-core's installer", () => {
  const runs: Array<Run> = [];
  // pi: yes; herdr-app: yes; tuicr: no; bd: no answer at all.
  const present = LINUX_TOOLS.filter((t) => !["pi", "herdr-app", "tuicr", "bd"].includes(t));
  return Effect.gen(function* () {
    const exit = yield* Effect.exit(install());
    expect(Exit.isFailure(exit)).toBe(true);
    expect(runs.map((r) => r.argv)).toEqual([
      ["mise", "use", "-g", "pi"],
      ["bash", "-o", "pipefail", "-c", "curl -fsSL https://releases.herdr.dev/app/install.sh | sh"],
    ]);
    // mise takes a release the day it is out; the rest of the env is bercail's.
    expect(runs[0]!.env).toEqual({ PATH: "/bin", MISE_MINIMUM_RELEASE_AGE: "0s" });
    expect(yield* TestConsole.errorLines).toEqual([
      "warning: missing tuicr: not installed",
      "warning: missing bd: not installed",
      "error: 2 tool(s) still missing; run bercail install again once fixed",
    ]);
    expect(yield* TestConsole.logLines).toContain("→ present: wt");
  }).pipe(Effect.provide(host("linux", [...present, "mise"], ["y", "Y", "n"], runs)));
});

it.effect("on Windows installs MinGit, git-wt and bgrep with mise and Herdr with its PowerShell installer", () => {
  const runs: Array<Run> = [];
  return Effect.gen(function* () {
    const exit = yield* Effect.exit(install("--yes"));
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(runs.map((r) => r.argv)).toEqual([
      ["powershell", "-NoProfile", "-Command", "irm https://releases.herdr.dev/app/install.ps1 | iex"],
      ["mise", "use", "-g", "worktrunk"],
      [
        "mise",
        "use",
        "-g",
        expect.stringMatching(
          /^http:bgrep\[url=\S+\/bgrep-0\.1\.7-windows-x86_64\.zip,checksum=sha256:[0-9a-f]{64}\]@0\.1\.7$/,
        ),
      ],
      ["mise", "use", "-g", "github:git-for-windows/git[asset_pattern=MinGit-*-64-bit.zip,bin_path=cmd]"],
    ]);
  }).pipe(Effect.provide(host("windows", ["mise", "pi", "hc", "tuicr", "bd", "jq", "fzf", "wt"], [], runs)));
});

it.effect("installs bgrep's build for this CPU, pinned by its checksum, and reports a CPU it has none for", () => {
  const installed = (target: string) => {
    const runs: Array<Run> = [];
    const present = [...LINUX_TOOLS.filter((t) => t !== "bgrep"), "git-wt"];
    return Effect.exit(install("--yes")).pipe(
      Effect.map(() => runs.map((r) => r.argv)),
      Effect.provide(
        host(target.startsWith("linux") ? "linux" : "windows", [...present, "mise"], [], runs, [], target),
      ),
    );
  };
  return Effect.gen(function* () {
    const spec = (asset: string) =>
      new RegExp(
        `^http:bgrep\\[url=https://blood-lang\\.org/releases/bgrep/v0\\.1\\.7/bgrep-0\\.1\\.7-${asset},checksum=sha256:[0-9a-f]{64}\\]@0\\.1\\.7$`,
      );
    expect(yield* installed("linux-x64")).toEqual([
      ["mise", "use", "-g", expect.stringMatching(spec("linux-x86_64-baseline\\.tar\\.gz"))],
    ]);
    expect(yield* installed("linux-arm64")).toEqual([
      ["mise", "use", "-g", expect.stringMatching(spec("linux-arm64\\.tar\\.gz"))],
    ]);
    expect(yield* installed("windows-arm64")).toEqual([]);
    expect(yield* TestConsole.errorLines).toContain(
      "warning: missing bgrep: not on PATH, and bercail does not install bgrep on windows-arm64",
    );
  });
});

it.effect("--yes asks nothing, and an install that exits non-zero leaves the tool missing", () => {
  const runs: Array<Run> = [];
  return Effect.gen(function* () {
    const exit = yield* Effect.exit(install("--yes"));
    expect(Exit.isFailure(exit)).toBe(true);
    expect(runs.map((r) => r.argv)).toEqual([["mise", "use", "-g", "jq"]]);
    expect(yield* TestConsole.errorLines).toEqual([
      "warning: jq did not install (mise use -g jq: exit 1)",
      "error: 1 tool(s) still missing; run bercail install again once fixed",
    ]);
  }).pipe(Effect.provide(host("linux", [...LINUX_TOOLS.filter((t) => t !== "jq"), "mise"], [], runs, ["jq"])));
});

it.effect("without mise runs only a tool's own installer, and says mise is what the rest need", () => {
  const runs: Array<Run> = [];
  return Effect.gen(function* () {
    yield* Effect.exit(install("--yes"));
    expect(runs.map((r) => r.argv[0])).toEqual(["bash"]);
    expect(yield* TestConsole.errorLines).toContain(
      "warning: missing fzf: it installs with mise, and there is no mise on PATH (https://mise.jdx.dev)",
    );
  }).pipe(Effect.provide(host("linux", ["wt", "git"], [], runs)));
});

it.effect("--dry-run prints each install and runs and asks nothing", () => {
  const runs: Array<Run> = [];
  return Effect.gen(function* () {
    const exit = yield* Effect.exit(install("--dry-run"));
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(runs).toEqual([]);
    expect(yield* TestConsole.logLines).toContain(
      "→ [dry-run] bash -o pipefail -c 'curl -fsSL https://releases.herdr.dev/app/install.sh | sh'",
    );
  }).pipe(Effect.provide(host("linux", ["mise", "hc", "git"], [], runs)));
});

it.effect("a tool with no way for this OS is reported, not guessed, and hc never gets herdr-core's installer", () => {
  const runs: Array<Run> = [];
  const present = LINUX_TOOLS.filter((t) => t !== "git" && t !== "hc");
  return Effect.gen(function* () {
    const exit = yield* Effect.exit(install("--yes"));
    expect(Exit.isFailure(exit)).toBe(true);
    expect(runs).toEqual([]);
    expect(yield* TestConsole.errorLines).toEqual([
      "warning: missing hc: not on PATH, and bercail does not install herdr-core on linux-x64",
      "warning: missing git: not on PATH, and bercail does not install git on linux-x64",
      "error: 2 tool(s) still missing; run bercail install again once fixed",
    ]);
  }).pipe(Effect.provide(host("linux", ["mise", ...present], [], runs)));
});

// The real CLI, as a person runs it, in a box bercail sandbox makes: its own
// HOME, XDG folders, 0700 runtime folder and TMPDIR, and a PATH of stand-ins.
// curl serves an installer that records the environment it ran in; hc and
// herdr-core record any call, which must never come.
const box = (curlFails: boolean) => {
  // Real: the sandbox names its folders by their physical path.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "install-box-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const [bin, home, run] = ["bin", "home", "run"].map((dir) => join(root, dir));
  mkdirSync(bin!);
  const stub = (name: string, body: string) => {
    writeFileSync(join(bin!, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin!, name), 0o755);
  };
  // The real tools, never a shim (tests/tool_path.sh): the installer's, and
  // those bin/bercail's sandbox runs.
  const tools = ["sh", "bash", "env", "cat", "dirname", "mkdir", "find", "chmod", "grep"];
  const script = join(import.meta.dirname, "tool_path.sh");
  const linked = spawnSync("sh", ["-c", '. "$0" && tool_path "$@"', script, bin!, ...tools], { encoding: "utf8" });
  if (linked.status !== 0) throw new Error(`tool_path: ${linked.stderr}`);
  stub(
    "curl",
    curlFails
      ? `echo "curl: (22) installer unreachable" >&2; exit 22`
      : `echo "$*" >>"${root}/curl.log"; echo 'env >"$HOME/installer.env"'`,
  );
  stub("mise", `echo "$*" >>"${root}/mise.log"`);
  stub("git", "exit 0");
  stub("hc", `echo "$*" >>"${root}/hc.log"`);
  stub("herdr-core", `echo "$*" >>"${root}/hc.log"`);
  const main = join(import.meta.dirname, "../src/main.ts");
  const result = spawnSync(
    join(import.meta.dirname, "../bin/bercail"),
    ["sandbox", root, "--", process.execPath, main, "install", "--yes"],
    { encoding: "utf8", env: { PATH: bin! } },
  );
  const read = (file: string) => (existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8") : "");
  return { root, home: home!, run: run!, result, read };
};

it.skipIf(process.platform === "win32")(
  "in a private box, installs with mise and Herdr's own installer, which sees the box's runtime folder, and never calls hc",
  () => {
    const { home, run, result, read } = box(false);
    expect(result.status).toBe(0);
    expect(read("curl.log")).toBe("-fsSL https://releases.herdr.dev/app/install.sh\n");
    expect(read("mise.log").split("\n").filter(Boolean)).toHaveLength(7);
    const installer = readFileSync(join(home, "installer.env"), "utf8");
    expect(installer).toContain(`XDG_RUNTIME_DIR=${run}\n`);
    expect(installer).toContain(`HOME=${home}\n`);
    expect(read("hc.log")).toBe("");
  },
);

it.skipIf(process.platform === "win32")("in a private box, a Herdr download that fails makes install exit 1", () => {
  const { result, read } = box(true);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("warning: herdr-app did not install (bash -o pipefail -c");
  expect(read("hc.log")).toBe("");
});

// For the tests that hold a TypeScript port to its bash twin while both exist
// (tests/policy_native.test.ts, tests/describe_parity*.test.ts): a temp HOME per
// case, fixture repos built with real git in bash, a bash function run as a
// child process, and the port run in this process, both with
// GIT_OPTIONAL_LOCKS=0 as bercail describe runs them.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { vi } from "@effect/vitest";
import type { Effect as E } from "effect";
import { Cause, ConfigProvider, Effect, Exit, Layer, Runtime, Sink, Stdio, Stream } from "effect";
import { Command } from "effect/cli";
import { TestConsole } from "effect/testing";
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "../src/cli.ts";
import { OptionalLocks } from "../src/git.ts";
import { Env } from "../src/platform/capabilities.ts";
import { platformLayer } from "../src/platform/layer.ts";

export const ROOT = join(import.meta.dirname, "..");

// $ before a brace, which a template would take for its own.
const D = "$";
// tests/describe.bats's helpers, for the fixtures.
export const PRELUDE = String.raw`
set -euo pipefail
change() { printf '%s\n' "${D}{1:-new}" >>file.txt; git add file.txt; }
evidence() {
  mkdir -p .bercail
  jq -n --arg t "$(git write-tree)" --argjson rc "${D}{1:-0}" \
    '{tree: $t, checks: [{kind: "test", command: "bash tests/run.sh", exit_code: $rc, evidence: "all passed"}]}' >.bercail/validate.json
}
description() { mkdir -p .bercail; { printf -- '---\ntitle: %s\n---\n' "$1"; cat; } >.bercail/description.md; }
plain_body() { printf 'Adds a line for readers of file.txt.\n\nValidation: bash tests/run.sh passed.\n'; }
stamp() { (source "$ROOT/lib/describe.sh" && export GIT_OPTIONAL_LOCKS=0 && _desc_stamp "$(pwd -P)" >/dev/null); }
committed_policy() {
  mkdir -p .bercail
  printf '%b' "$1" >.bercail/policy.toml
  git add -f .bercail/policy.toml && git commit -qm policy
}
trust() { mkdir -p "$XDG_STATE_HOME/bercail"; jq -n --arg m "$1" --arg h "$(sha256sum "$2" | cut -d' ' -f1)" '{($m): {sha256: $h}}' >"$XDG_STATE_HOME/bercail/policy-trust.json"; }
`;

export interface Fixture {
  readonly dir: string;
  readonly home: string;
  readonly repo: string;
}

// A temp HOME and a repo with one commit, every variable the code reads pointed into it.
export const fixture = (): Fixture => {
  const dir = mkdtempSync(join(tmpdir(), "parity-"));
  const home = join(dir, "home");
  for (const sub of ["bin", "home", "tmp", "run", "scratch"]) {
    mkdirSync(join(dir, sub), { mode: 0o700 });
  }
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
  vi.stubEnv("XDG_STATE_HOME", join(home, ".local/state"));
  vi.stubEnv("XDG_DATA_HOME", join(home, ".local/share"));
  vi.stubEnv("XDG_CACHE_HOME", join(home, ".cache"));
  vi.stubEnv("XDG_RUNTIME_DIR", join(dir, "run"));
  vi.stubEnv("TMPDIR", join(dir, "tmp"));
  vi.stubEnv("BERCAIL_SCRATCH_ROOT", join(dir, "scratch"));
  vi.stubEnv("BERCAIL_CONFIG", undefined);
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(dir, "gitconfig"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CEILING_DIRECTORIES", dir);
  vi.stubEnv("PATH", `${join(dir, "bin")}:${process.env.PATH}`);
  const repo = join(dir, "repo");
  mkdirSync(repo);
  sh(
    "git config --global init.defaultBranch main && git config --global user.email test@example.com && git config --global user.name test && git init -q && printf 'base\\n' >file.txt && git add file.txt && git commit -qm base",
    repo,
  );
  return { dir, home, repo };
};

export const cleanup = (f: Fixture) => rmSync(f.dir, { recursive: true, force: true });

// A bash script with the helpers, in CWD: its stdout; a failure throws.
export const sh = (script: string, cwd: string) => {
  const ran = spawnSync("bash", ["-c", `${PRELUDE}\n${script}`], {
    cwd,
    env: { ...process.env, ROOT },
    encoding: "utf8",
  });
  if (ran.status !== 0) {
    throw new Error(`${script}\nexited ${ran.status}: ${ran.stderr}`);
  }
  return ran.stdout;
};

// FN ARGS... from bash's lib/describe.sh (which sources policy.sh), as describe runs it: under pipefail, which $(...) keeps.
export const bash = (fn: string, ...args: Array<string>) => {
  const ran = spawnSync(
    "bash",
    ["-c", 'set -o pipefail; source "$0/lib/describe.sh"; export GIT_OPTIONAL_LOCKS=0; "$@"', ROOT, fn, ...args],
    { env: process.env, encoding: "utf8" },
  );
  return { stdout: ran.stdout, stderr: ran.stderr, status: ran.status ?? 1 };
};

// The port's EFFECT in this process, with this case's environment and VARS over
// it: its value, and what it printed on stderr. The environment is read at the
// call, its children's too: a test that changes process.env later, or one still
// running past its timeout, cannot change what this run sees.
export const nativeRan = <A, Err>(
  effect: E.Effect<A, Err, any>,
  vars: Readonly<Record<string, string>> = {},
): Promise<{ value: A; stderr: string }> => {
  const env = Object.fromEntries(
    Object.entries({ ...process.env, ...vars }).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]])),
  );
  const namesIntact = Object.getOwnPropertyNames(process.env).every((name) => !name.includes("\uFFFD"));
  return Effect.gen(function* () {
    const value = yield* effect as E.Effect<A, Err, never>;
    const stderr = (yield* TestConsole.errorLines).map((line) => `${String(line)}\n`).join("");
    return { value, stderr };
  }).pipe(
    Effect.provideService(OptionalLocks, false),
    Effect.provideService(Env, Env.of({ namesIntact: Effect.succeed(namesIntact), vars: Effect.succeed(env) })),
    Effect.provide(
      platformLayer({ os: "linux", target: "linux-x64" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, TestConsole.layer)),
        Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
      ),
    ),
    Effect.runPromise,
  );
};

export const native = <A, Err>(effect: E.Effect<A, Err, any>): Promise<A> => nativeRan(effect).then((ran) => ran.value);

// The status the compiled bercail exits with for ERROR.
const exitCode = (error: unknown) =>
  typeof error === "object" && error !== null && Runtime.errorExitCode in error
    ? Number((error as Record<string, unknown>)[Runtime.errorExitCode])
    : 1;

export interface Ran {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number;
}

// bercail describe WORDS... as bash's cmd_describe ran it before the port, under bin/bercail's set -euo pipefail.
export const bashDescribe = (cwd: string, ...words: Array<string>): Ran => {
  const ran = spawnSync(
    "bash",
    [
      "-c",
      'set -euo pipefail; source "$0/lib/common.sh"; source "$0/lib/describe.sh"; cmd_describe "$@"',
      ROOT,
      ...words,
    ],
    { cwd, env: process.env, encoding: "utf8" },
  );
  return { stdout: ran.stdout, stderr: ran.stderr, status: ran.status ?? 1 };
};

// bashDescribe(DIR, ...WORDS, DIR) for each WORDS of COMMANDS, in one bash
// process: the libraries sourced once, each command in a subshell of its own.
// desc_state, which none of them writes to, runs once for DIR's root, and its
// output, stderr and status are replayed to each command that reads it: they
// call it with that root alone.
export const bashDescribeEach = (dir: string, commands: ReadonlyArray<ReadonlyArray<string>>): Array<Ran> => {
  const out = mkdtempSync(join(tmpdir(), "describe-"));
  try {
    const ran = spawnSync(
      "bash",
      [
        "-c",
        String.raw`set -euo pipefail; source "$0/lib/common.sh"; source "$0/lib/describe.sh"
        _parity_out="$1" _parity_dir="$2" _parity_i=0; shift 2; set +e
        if _parity_root="$(_desc_root "$_parity_dir" 2>/dev/null)"; then
          # As cmd_describe calls it: in a subshell, its failure handled.
          (export GIT_OPTIONAL_LOCKS=0; desc_state "$_parity_root") >"$_parity_out/state.out" 2>"$_parity_out/state.err"
          _parity_state=$?
          desc_state() {
            cat "$_parity_out/state.out"; cat "$_parity_out/state.err" >&2; return "$_parity_state"
          }
        fi
        while (($#)); do
          (set -e; cmd_describe "${D}{@:2:$1}" "$_parity_dir") >"$_parity_out/$_parity_i.out" 2>"$_parity_out/$_parity_i.err"
          printf '%s\n' "$?"
          shift "$(($1 + 1))"; _parity_i=$((_parity_i + 1))
        done`,
        ROOT,
        out,
        dir,
        ...commands.flatMap((words) => [String(words.length), ...words]),
      ],
      { cwd: dir, env: process.env, encoding: "utf8" },
    );
    if (ran.status !== 0) {
      throw new Error(`bashDescribeEach exited ${ran.status}: ${ran.stderr}`);
    }
    const status = ran.stdout.trim().split("\n").map(Number);
    return commands.map((_, i) => ({
      stdout: readFileSync(join(out, `${i}.out`), "utf8"),
      stderr: readFileSync(join(out, `${i}.err`), "utf8"),
      status: status[i] ?? 1,
    }));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
};

// bercail describe SUB WORDS..., compiled, in this process, its words after -- as bin/bercail passes them.
export const compiledDescribe = (sub: string, ...words: Array<string>): Promise<Ran> => {
  const captured = capturedStdio();
  return Effect.gen(function* () {
    const exit = yield* Effect.exit(
      Command.runWith(bercail, { version: manifest.version })(["describe", sub, "--", ...words]).pipe(
        Effect.provideService(Stdio.Stdio, captured.stdio),
      ),
    );
    const text = (lines: ReadonlyArray<unknown>) => lines.map((line) => `${String(line)}\n`).join("");
    return {
      stdout: text(yield* TestConsole.logLines) + captured.text(),
      stderr: text(yield* TestConsole.errorLines),
      status: Exit.isSuccess(exit) ? 0 : exitCode(Cause.squash(exit.cause)),
    };
  }).pipe(
    Effect.provide(
      platformLayer({ os: "linux", target: "linux-x64" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, TestConsole.layer)),
        Layer.provideMerge(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...process.env } as Record<string, string> })),
        ),
      ),
    ),
    Effect.runPromise,
  );
};

// A Stdio whose stdout keeps what is written to it, as bytes, for a command
// that writes there rather than through Console.log.
export const capturedStdio = () => {
  const out: Array<Buffer> = [];
  const err: Array<Buffer> = [];
  const keep = (into: Array<Buffer>) => () =>
    Sink.forEach((chunk: string | Uint8Array) =>
      Effect.sync(() => {
        into.push(Buffer.from(chunk));
      }),
    );
  const stdio = Stdio.make({ args: Effect.succeed([]), stdin: Stream.empty, stdout: keep(out), stderr: keep(err) });
  return { stdio, text: () => Buffer.concat(out).toString("utf8") };
};

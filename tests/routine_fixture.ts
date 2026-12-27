// The harness of tests/routine_list.test.ts and tests/routine_show.test.ts:
// bercail routine VERB, compiled, in this process with a fixed clock, a
// private HOME and state dir, and bash, jq, flock and dirname from
// tests/tool_path.sh for the cases that run lib/routine.sh beside it.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, it, vi } from "@effect/vitest";
import { Cause, ConfigProvider, Effect, Exit, Layer, Runtime, Stdio, Stream } from "effect";
import { Command } from "effect/cli";
import { TestClock, TestConsole } from "effect/testing";
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "../src/cli.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { capturedStdio } from "./parity_harness.ts";

export const ROOT = join(import.meta.dirname, "..");
export const posixOnly = it.skipIf(process.platform === "win32");
export const posixEffect = it.effect.skipIf(process.platform === "win32");
export const tools = join(process.env.HOME!, "tools");
export const USAGE =
  "error: usage: bercail routine list [--json] | show <name> [--run <id>] | run <name> [--dry-run] | pause <name> | resume <name> | enable <name> [--at <when> [--command <json>]] [--dry-run] | disable <name> [--dry-run] | ask <name> [<request>] (else on stdin) | tick | loop | start\n";

// Each case's HOME, and the routines folder in its state dir.
export const home = { dir: "", state: "" };
beforeEach(() => {
  home.dir = realpathSync(mkdtempSync(join(process.env.HOME!, "routine-")));
  home.state = join(home.dir, "state/bercail/routines");
  mkdirSync(join(home.dir, ".config/bercail"), { recursive: true });
  execFileSync("bash", ["-c", 'source tests/tool_path.sh; tool_path "$1" bash jq flock dirname', "bash", tools], {
    cwd: ROOT,
  });
});
afterEach(() => {
  rmSync(home.dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

export const config = (text: string) => writeFileSync(join(home.dir, ".config/bercail/config.toml"), text);
export const put = (rel: string, text: string) => {
  mkdirSync(join(home.state, rel, ".."), { recursive: true });
  writeFileSync(join(home.state, rel), text);
};

// bercail routine VERB with bin/bercail's words after --, compiled; the clock
// reads NOW, and stdin is INPUT.
export const routineIn = (now: string, input: string, verb: string, ...words: Array<string>) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(now));
    // This case's earlier commands already wrote to the same TestConsole.
    const before = (yield* TestConsole.errorLines).length;
    const captured = capturedStdio();
    const exit = yield* Effect.exit(
      Command.runWith(bercail, { version: manifest.version })(["routine", verb, "--", ...words]).pipe(
        Effect.provideService(
          Stdio.Stdio,
          Stdio.make({ ...captured.stdio, stdin: Stream.make(new TextEncoder().encode(input)) }),
        ),
      ),
    );
    const error = Exit.isSuccess(exit) ? undefined : Cause.squash(exit.cause);
    return {
      stdout: captured.text(),
      stderr: (yield* TestConsole.errorLines)
        .slice(before)
        .map((line) => `${String(line)}\n`)
        .join(""),
      status:
        error === undefined
          ? 0
          : typeof error === "object" && error !== null && Runtime.errorExitCode in error
            ? Number((error as Record<string, unknown>)[Runtime.errorExitCode])
            : 1,
    };
  }).pipe(
    Effect.provide(
      platformLayer({ os: "linux", target: "linux-x64" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, TestConsole.layer)),
        Layer.provideMerge(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: {
                PATH: tools,
                HOME: home.dir,
                XDG_STATE_HOME: join(home.dir, "state"),
                TMPDIR: home.dir,
                BERCAIL_ROUTINE_BOOT_WAIT: "0",
              },
            }),
          ),
        ),
      ),
    ),
  );

export const routine = (now: string, verb: string, ...words: Array<string>) => routineIn(now, "", verb, ...words);

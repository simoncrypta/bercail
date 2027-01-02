// The usage contract of the compiled bercail (src/usage.ts, docs/cli.md#exit-codes):
// a usage error is one line on stderr, nothing on stdout, and exit 2; help asked
// for still prints on stdout and succeeds.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Cause, ConfigProvider, Effect, Exit, Layer, Runtime } from "effect";
import { TestConsole } from "effect/testing";
import { platformLayer } from "../src/platform/layer.ts";
import { runCli } from "../src/usage.ts";

// The status the compiled bercail exits with for ERROR.
const exitCode = (error: unknown) =>
  typeof error === "object" && error !== null && Runtime.errorExitCode in error
    ? Number((error as Record<string, unknown>)[Runtime.errorExitCode])
    : 1;

// bercail ARGS in this process, as src/main.ts runs the tree.
const run = (...args: Array<string>) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(runCli(args));
    const text = (lines: ReadonlyArray<unknown>) => lines.map((line) => `${String(line)}\n`).join("");
    return {
      stdout: text(yield* TestConsole.logLines),
      stderr: text(yield* TestConsole.errorLines),
      status: Exit.isSuccess(exit) ? 0 : exitCode(Cause.squash(exit.cause)),
    };
  }).pipe(
    Effect.provide(
      platformLayer({ os: "linux", target: "linux-x64" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, TestConsole.layer)),
        Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
      ),
    ),
    Effect.runPromise,
  );

it("version does not load routine, and a broken routine reports a load failure, not a usage error", () => {
  const hook = `import { registerHooks } from 'node:module';
    registerHooks({ load(url, context, next) {
      if (url.endsWith('/commands/routine.ts')) throw new Error('broken routine');
      return next(url, context);
    }});`;
  const cli = (...args: Array<string>) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(hook)}`,
        join(import.meta.dirname, "../src/main.ts"),
        ...args,
      ],
      { encoding: "utf8" },
    );
  const version = cli("version");
  const literal = cli("version", "--", "--completions");
  const routine = cli("routine");
  expect(version).toMatchObject({ status: 0, stderr: "", stdout: expect.stringMatching(/^bercail /) });
  expect(literal).toMatchObject({ status: 2, stderr: expect.stringContaining('unexpected argument "--completions"') });
  expect(routine).toMatchObject({
    status: 1,
    stdout: "",
    stderr: expect.stringMatching(/could not load routine.*broken routine/),
  });
});

const usage = (stderr: string) => ({ stdout: "", stderr: `${stderr}\n`, status: 2 });

it("an unknown command is one line with one suggestion and the command's --help, exit 2", async () => {
  expect(await run("job", "shwo", "x")).toEqual(
    usage('bercail job: unknown command "shwo" (did you mean "show"?); run bercail job --help'),
  );
  expect(await run("nosuch")).toEqual(usage('bercail: unknown command "nosuch"; run bercail --help'));
});

it("an unknown option is one line with one suggestion, exit 2; --log-level and --wizard are unknown", async () => {
  expect(await run("job", "show", "trail:1", "--rep", "x")).toEqual(
    usage("bercail job show: unknown option --rep (did you mean --repo?); run bercail job show --help"),
  );
  expect(await run("--log-level", "debug", "version")).toEqual(
    usage("bercail: unknown option --log-level; run bercail --help"),
  );
  expect(await run("--wizard")).toEqual(usage("bercail: unknown option --wizard; run bercail --help"));
});

it("a word that starts with a dash is not read as -v or -h: exit 2, not the version or help", async () => {
  expect(await run("job", "show", "-verbose")).toEqual(
    usage("bercail job show: unknown option -verbose; run bercail job show --help"),
  );
  expect(await run("job", "show", "trail:1", "- check")).toEqual(
    usage('bercail job show: unexpected argument "- check"; run bercail job show --help'),
  );
});

it("a missing or extra argument is one line, exit 2", async () => {
  expect(await run("job", "show")).toEqual(usage("bercail job show: missing <trail>; run bercail job show --help"));
  expect(await run("job", "show", "trail:1", "trail:2")).toEqual(
    usage('bercail job show: unexpected argument "trail:2"; run bercail job show --help'),
  );
});

it("a group run with no command is a usage error, not its help", async () => {
  expect(await run("shep")).toEqual(usage("bercail shep: needs a command; run bercail shep --help"));
  expect(await run()).toEqual(usage("bercail: needs a command; run bercail --help"));
});

it("--help prints help on stdout and succeeds", async () => {
  const help = await run("job", "--help");
  expect([help.status, help.stderr]).toEqual([0, ""]);
  expect(help.stdout).toContain("A trail job in an Entire repo");
  expect(help.stdout).not.toContain("--log-level");
  expect(help.stdout).not.toContain("--wizard");
});

it("review-pr prints its own usage with no arguments or help, not the parser's command list", async () => {
  const help = await run("review-pr");
  expect(help).toEqual({
    status: 0,
    stderr: "",
    stdout: expect.stringMatching(/^Usage: bercail review-pr <command>\n/),
  });
  expect(await run("review-pr", "help", "run")).toEqual(help);
});

it("review-pr gives run, close and branch names their literal options", async () => {
  expect(await run("review-pr", "run", "--version")).toEqual(usage("error: unknown argument: --version"));
  expect(await run("review-pr", "close", "--version")).toEqual(
    usage("error: usage: bercail review-pr close [<PR url> | N] [--stack DIR] [--force]"),
  );
  expect(await run("review-pr", "github-stack", "--version")).toEqual(
    usage("error: usage: bercail review-pr <PR url or branch> [--no-run]"),
  );
});

it("an option missing its value, or given with words it does not go with, exits 2", async () => {
  expect(await run("describe", "check", "--out", "x.md")).toEqual(
    usage("bercail describe check: unknown option --out; run bercail describe check --help"),
  );
  expect(await run("describe", "title", "--checkpoints", "HEAD")).toEqual(
    usage("bercail describe title: unknown option --checkpoints; run bercail describe title --help"),
  );
  expect(await run("describe", "body", "--checkpoints")).toEqual(
    usage(
      "bercail describe body: Missing value for flag --checkpoints. Expected: string; run bercail describe body --help",
    ),
  );
  expect(await run("desk", "answer", "t9", "no", "--prompt", "p-1")).toEqual(
    usage("error: a no needs --reason: the desk shows it to its agent"),
  );
});

it("a command's own usage line exits 2", async () => {
  expect(await run("config")).toEqual(
    usage(
      "error: usage: bercail config get <section> <key> | set <section> <key> <value> [--dry-run] | unset <section> <key> [--dry-run] | search | settings",
    ),
  );
  expect(await run("shep", "task")).toEqual(
    usage("bercail shep task: usage: bercail shep task dispatch (JSON on stdin)"),
  );
});

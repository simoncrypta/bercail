// bercail sibling (src/commands/sibling.ts): a bstack lead's builder or judge,
// started through hc with the lead's labels. A Proc stand-in records each hc
// call's argv as the array a child would get, answers `get` with the caller's
// labels and `run` with what the lead checks. No shell, so it runs on Windows too.
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { ConfigProvider, Effect, Exit, Layer, Stream } from "effect";
import { Command } from "effect/cli";
import { TestConsole } from "effect/testing";
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "../src/cli.ts";
import { Proc } from "../src/platform/capabilities.ts";
import { platformLayer } from "../src/platform/layer.ts";

const STARTED = '{"first_message":{"sent":true}}';

let calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
let self = "{}";
beforeEach(() => {
  calls = [];
  vi.stubEnv("HC_BIN", "hc-stand-in");
  vi.stubEnv("HC_TERMINAL_ID", "t657");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const caller = (labels: Record<string, string>) => {
  self = JSON.stringify({ address: "t657", labels });
};

const hc = Layer.succeed(
  Proc,
  Proc.of({
    lines: () => Stream.empty,
    run: (command, args) =>
      Effect.sync(() => {
        calls.push({ command, args });
        return { exitCode: 0, stdout: args[0] === "get" ? self : STARTED, stderr: "" };
      }),
  }),
);

// The command in this process, reading this test's environment.
const sibling = (...words: Array<string>) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(Command.runWith(bercail, { version: manifest.version })(["sibling", ...words]));
    return { ok: Exit.isSuccess(exit), stdout: yield* TestConsole.logLines, stderr: yield* TestConsole.errorLines };
  }).pipe(
    Effect.provide(
      hc.pipe(
        Layer.provideMerge(platformLayer({ os: "linux", target: "linux-x64" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, TestConsole.layer)),
        // Merged, not only provided: the command reads HC_TERMINAL_ID through Config too.
        Layer.provideMerge(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...process.env } as Record<string, string> })),
        ),
      ),
    ),
  );

it.effect("starts the template with the caller's space and issue labels and a report line to the caller", () =>
  Effect.gen(function* () {
    caller({
      "bercail.role": "agent",
      "bercail.space": "s1",
      "bercail.issue": "app-1",
      "bercail.issue_title": "Repair login",
    });
    const result = yield* sibling("bstack-builder", "--name", "app-1-build", "--cwd", "/w", "Fix the form.\nRun it.");
    expect(result).toEqual({ ok: true, stdout: [STARTED], stderr: [] });
    expect(calls).toEqual([
      { command: "hc-stand-in", args: ["get", "t657", "--json"] },
      {
        command: "hc-stand-in",
        args: [
          "run",
          "--bg",
          "--json",
          "--name",
          "app-1-build",
          "--cwd",
          expect.stringMatching(/[/\\]w$/),
          "--label",
          "bercail.role=bstack-builder",
          "--label",
          "bercail.space=s1",
          "--label",
          "bercail.issue=app-1",
          "--label",
          "bercail.issue_title=Repair login",
          "bstack-builder",
          "Fix the form.\nRun it.\n\nReport with hc send t657 when done or stuck.",
        ],
      },
    ]);
  }),
);

it.effect("a caller with no issue gives the sibling no issue labels", () =>
  Effect.gen(function* () {
    caller({ "bercail.space": "s1", "bercail.issue": "" });
    expect((yield* sibling("bstack-judge", "--name", "judge", "Review it.")).ok).toBe(true);
    expect(calls[1]?.args.filter((word) => word.startsWith("bercail."))).toEqual([
      "bercail.role=bstack-judge",
      "bercail.space=s1",
    ]);
  }),
);

it.effect("outside an hc terminal it says so and starts nothing", () =>
  Effect.gen(function* () {
    vi.stubEnv("HC_TERMINAL_ID", "");
    caller({ "bercail.space": "s1" });
    expect(yield* sibling("bstack-builder", "--name", "b", "Fix it.")).toEqual({
      ok: false,
      stdout: [],
      stderr: ["bercail sibling: not in an hc terminal (HC_TERMINAL_ID is empty); ask the person to open a desk"],
    });
    expect(calls).toEqual([]);
  }),
);

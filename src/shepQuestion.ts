// lib/shep.sh's shep_question: the question ledger's CLI, shep/pi/question-cli.ts,
// on node, with the env bash gives it: Shep's state folder as written, the
// bercail it names (BERCAIL_SELF), and [shep] decision_timeout.
import { Buffer } from "node:buffer";
import { Console, Effect, Option } from "effect";
import { childEnv } from "./git.ts";
import { Paths, Proc, Which } from "./platform/capabilities.ts";
import { configValue, UserConfig } from "./platform/config.ts";
import { variable } from "./platform/env.ts";

interface QuestionOptions {
  // What the CLI reads on stdin, as bash's pipe into it gave it.
  readonly stdin?: string;
}

// The CLI's status and stdout. What it says on stderr goes to bercail's once it
// ends. 1, with bash's error, where there is no node; 127 where it could not start.
export const shepQuestion = (args: ReadonlyArray<string>, options: QuestionOptions = {}) =>
  Effect.gen(function* () {
    if (Option.isNone(yield* (yield* Which).find("node"))) {
      yield* Console.error("bercail shep: question commands need Node (installed with Pi)");
      return { code: 1, stdout: "" };
    }
    const paths = yield* Paths;
    const { records } = yield* UserConfig;
    const timeout = Option.match(records, {
      onNone: () => "",
      onSome: (all) => configValue(all, ["shep"], "decision_timeout") ?? "",
    });
    const env = {
      ...(yield* childEnv),
      // shep_state_dir, as written.
      BERCAIL_SHEP_STATE: paths.join(paths.bstackState ?? paths.state, "shep"),
      BERCAIL_SHEP_BIN: (yield* variable("BERCAIL_SELF")) ?? "bercail",
      BERCAIL_SHEP_DECISION_TIMEOUT: timeout,
    };
    const script = `${(yield* variable("BERCAIL_ROOT")) ?? "."}/shep/pi/question-cli.ts`;
    const ran = yield* (yield* Proc)
      .run("node", [script, ...args], {
        env,
        stdin: options.stdin === undefined ? undefined : Buffer.from(options.stdin),
        keepOutputOnSignal: true,
      })
      .pipe(Effect.orElseSucceed(() => ({ exitCode: 127, stdout: "", stderr: "" })));
    if (ran.stderr !== "") {
      yield* Console.error(ran.stderr.replace(/\n$/, ""));
    }
    return { code: ran.exitCode, stdout: ran.stdout };
  });

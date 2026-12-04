// bercail sibling TEMPLATE --name NAME [--cwd DIR] BRIEF: a bstack lead's
// builder or judge, started as an hc sibling with the lead's space and issue
// labels, without the shell a desk on Windows does not have.
import { resolve } from "node:path";
import { Console, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bin, run } from "../dispatch/host.ts";
import { at, parseJson } from "../json.ts";
import { variable } from "../platform/env.ts";
import { failAs } from "./failed.ts";

class SiblingError extends Schema.TaggedError<SiblingError>()("SiblingError", { message: Schema.String }) {}

// The caller's labels the sibling carries too.
const COPIED = ["bercail.space", "bercail.issue", "bercail.issue_title"];

// hc's own words when it said any, on one line.
const hcError = (error: { readonly message: string; readonly stderr?: string | undefined }) =>
  new SiblingError({ message: (error.stderr?.trim() || error.message).split("\n").join(" ") });

export const siblingCommand = Command.make(
  "sibling",
  {
    template: Argument.String("template").pipe(
      Argument.withDescription("the hc template: bstack-builder, bstack-judge, …"),
    ),
    name: Flag.String("name").pipe(Flag.withDescription("the sibling's terminal name")),
    cwd: Flag.String("cwd").pipe(Flag.optional, Flag.withDescription("its folder (default: here)")),
    brief: Argument.String("brief").pipe(Argument.withDescription("its task")),
  },
  ({ template, name, cwd, brief }) =>
    Effect.gen(function* () {
      const caller = yield* variable("HC_TERMINAL_ID");
      if (!caller) {
        return yield* new SiblingError({
          message: "not in an hc terminal (HC_TERMINAL_ID is empty); ask the person to open a desk",
        });
      }
      const hc = yield* bin("hc");
      const self = yield* parseJson(yield* run(hc, ["get", caller, "--json"], undefined, 30_000));
      const copied = COPIED.flatMap((key) => {
        const value = at(at(self, "labels"), key);
        return typeof value === "string" && value ? ["--label", `${key}=${value}`] : [];
      });
      const dir = resolve(Option.getOrElse(cwd, () => process.cwd()));
      const task = `${brief}\n\nReport with hc send ${caller} when done or stuck.`;
      const args = ["run", "--bg", "--json", "--name", name, "--cwd", dir];
      args.push("--label", `bercail.role=${template}`, ...copied, template, task);
      yield* Console.log(yield* run(hc, args, undefined, 30_000));
    }).pipe(Effect.catchTags({ RunError: (error) => Effect.fail(hcError(error)) }), failAs("bercail sibling")),
).pipe(Command.withDescription("Start a bstack sibling (builder, judge) with this desk's space and issue labels"));

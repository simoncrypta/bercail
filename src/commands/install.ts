// bercail install, the part ported so far: the tools lib/deps.json says
// bercail needs. An entry's install map gives each OS a mise spec, run as
// `mise use -g <spec>`, or the argv of the tool's own installer when mise has
// none (Herdr), or a spec per CPU for a download pinned by its checksum
// (bgrep); a tool missing on an OS or CPU it leaves out is reported. Each
// missing tool is asked about first. Deploying bercail's files is still bash's.
import { Console, Effect, Option, Schema, Terminal } from "effect";
import { Command, Flag } from "effect/cli";
import deps from "../../lib/deps.json" with { type: "json" };
import { Env, Host, Proc, Which } from "../platform/capabilities.ts";
import type { Os } from "../platform/Platform.ts";
import { Platform } from "../platform/Platform.ts";
import { Failed } from "./failed.ts";

const Run = Schema.Union([Schema.String, Schema.NonEmptyArray(Schema.String)]);
const PerCpu = Schema.Struct({ x64: Schema.optional(Schema.String), arm64: Schema.optional(Schema.String) });
const Way = Schema.Union([Run, PerCpu]);
const isRun = Schema.is(Run);
const Deps = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    install: Schema.optional(
      Schema.Struct({
        bin: Schema.optional(Schema.String),
        linux: Schema.optional(Way),
        macos: Schema.optional(Way),
        windows: Schema.optional(Way),
      }),
    ),
  }),
);

// Each tool bercail needs, in lib/deps.json's order, with the command
// that shows it is there and how this OS installs it, on CPU (x64 or arm64).
const installs = (os: Os, cpu: "x64" | "arm64") =>
  Schema.decodeUnknownSync(Deps)(deps).flatMap(({ name, install }) => {
    const way = install?.[os];
    return install === undefined
      ? []
      : [{ name, bin: install.bin ?? name, way: way === undefined || isRun(way) ? way : way[cpu] }];
  });

export const install = Command.make(
  "install",
  {
    yes: Flag.Boolean("yes").pipe(
      Flag.withAlias("y"),
      Flag.withDefault(false),
      Flag.withDescription("install each missing tool without asking"),
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDefault(false),
      Flag.withDescription("print what would run; ask and install nothing"),
    ),
  },
  ({ yes, dryRun }) =>
    Effect.gen(function* () {
      const { os, target } = yield* Platform;
      const which = yield* Which;
      const host = yield* Host;
      const proc = yield* Proc;
      const terminal = yield* Terminal.Terminal;
      // mise holds a release back a day by default; a minimum in lib/deps.json
      // can move the day one comes out.
      const env = { ...(yield* (yield* Env).vars), MISE_MINIMUM_RELEASE_AGE: "0s" };
      const hasMise = Option.isSome(yield* which.find("mise"));
      let missing = 0;
      const lack = (message: string) => {
        missing += 1;
        return Console.error(`warning: ${message}`);
      };
      // No answer, or no terminal to read one from, is no.
      const ask = (question: string) =>
        terminal.display(`${question} [y/N] `).pipe(
          Effect.andThen(terminal.readLine),
          Effect.map((reply) => /^[Yy]$/.test(reply.trim())),
          Effect.orElseSucceed(() => false),
        );

      // Platform's targets end in x64 or arm64, the only CPUs bercail builds for.
      for (const tool of installs(os, target.endsWith("-arm64") ? "arm64" : "x64")) {
        // worktrunk is git-wt on Windows, where wt is Windows Terminal.
        const bin = tool.name === "worktrunk" ? host.worktrunk : tool.bin;
        if (Option.isSome(yield* which.find(bin))) {
          yield* Console.log(`→ present: ${bin}`);
          continue;
        }
        if (tool.way === undefined) {
          yield* lack(`missing ${bin}: not on PATH, and bercail does not install ${tool.name} on ${target}`);
          continue;
        }
        if (typeof tool.way === "string" && !hasMise) {
          yield* lack(`missing ${bin}: it installs with mise, and there is no mise on PATH (https://mise.jdx.dev)`);
          continue;
        }
        const [command, ...args] = typeof tool.way === "string" ? ["mise", "use", "-g", tool.way] : tool.way;
        const shown = [command, ...args.map((arg) => (arg.includes(" ") ? `'${arg}'` : arg))].join(" ");
        if (dryRun) {
          yield* Console.log(`→ [dry-run] ${shown}`);
          continue;
        }
        if (!yes && !(yield* ask(`install ${tool.name}: ${shown}?`))) {
          yield* lack(`missing ${bin}: not installed`);
          continue;
        }
        yield* Console.log(`→ installing ${tool.name}: ${shown}`);
        const exitCode = yield* proc.run(command, args, { env, inheritOutput: true }).pipe(
          Effect.map((result) => result.exitCode),
          Effect.orElseSucceed(() => undefined),
        );
        if (exitCode !== 0) {
          const why = exitCode === undefined ? `cannot start ${command}` : `exit ${exitCode}`;
          yield* lack(`${tool.name} did not install (${shown}: ${why})`);
        }
      }
      if (missing > 0) {
        yield* Console.error(`error: ${missing} tool(s) still missing; run bercail install again once fixed`);
        return yield* new Failed();
      }
    }),
).pipe(Command.withDescription("Install the tools bercail needs, asking first (the part ported so far)"));

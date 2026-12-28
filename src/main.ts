// The compiled bercail: packaging/build.sh bundles it into one script and
// builds it into a Node single executable per OS, with Node's services and
// the capabilities of the platform it runs on.
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer, Runtime } from "effect";
import { load, policy } from "./cli.ts";
import { InterruptOnChildSigint } from "./git.ts";
import { recordTiming } from "./heavyTiming.ts";
import type { Observation } from "./platform/heavyRecorder.ts";
import { platformLayer } from "./platform/layer.ts";
import { detect } from "./platform/Platform.ts";
import { prepareCli } from "./usage.ts";

// The Bash scaffold needs a status, not a public compiled subcommand.
const prepare = (args: ReadonlyArray<string>) => {
  const [command, flag, root, main, backend, pwd] = args;
  return command === "policy" &&
    flag === "--init-backend" &&
    root &&
    main &&
    backend &&
    pwd !== undefined &&
    args.length === 6
    ? load("policy", policy).pipe(Effect.map(({ initBackend }) => initBackend(root, main, backend, pwd)))
    : prepareCli(args);
};

if (process.send && process.argv.length === 3 && process.argv[2] === "--heavy-recorder") {
  process.once("disconnect", () => process.kill(process.pid, "SIGKILL"));
  process.once("message", (request: Observation) => {
    process.channel?.unref();
    recordTiming(request).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
  });
} else {
  // Keep Node's SIGTERM and SIGINT defaults until imports finish. NodeRuntime
  // treats both as interrupts (130), even before the command has started.
  const program = await Effect.runPromiseExit(prepare(process.argv.slice(2)));
  // lib/todo.sh execs these commands. Remember TERM even during config loading,
  // then let the runtime interrupt the backend and report any uncertain write.
  let terminated = false;
  if (process.argv[2] === "todo" && ["add", "target", "route", "done", "supersede"].includes(process.argv[3] ?? "")) {
    process.once("SIGTERM", () => {
      terminated = true;
    });
  }
  Effect.flatten(program).pipe(
    // A git that SIGINT killed interrupts bercail, as it would a shell script.
    Effect.provideService(InterruptOnChildSigint, true),
    Effect.provide(Layer.unwrap(Effect.map(detect(), platformLayer)).pipe(Layer.provideMerge(NodeServices.layer))),
    NodeRuntime.runMain({
      teardown(exit, onExit) {
        // NodeRuntime has removed its listeners. Only Ctrl-C should get 130.
        if (terminated) {
          process.kill(process.pid, "SIGTERM");
        } else {
          Runtime.defaultTeardown(exit, onExit);
        }
      },
    }),
  );
}

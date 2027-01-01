// The compiled bercail: packaging/build.sh bundles it into one script and
// builds it into a Node single executable per OS, with Node's services and
// the capabilities of the platform it runs on.
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer, Runtime } from "effect";
import { interruptSelf, OnChildSigint } from "./git.ts";
import { recordTiming } from "./heavyTiming.ts";
import type { Observation } from "./platform/heavyRecorder.ts";
import { platformLayer } from "./platform/layer.ts";
import { detect } from "./platform/Platform.ts";
import { launcherHelp, prepareCli } from "./usage.ts";

// Wait for the first console.log: touching process.stdout makes a pipe
// nonblocking, breaking direct writes to fd 1 (e.g. shep diagram).
subscribe("console.log", function watchStdout() {
  unsubscribe("console.log", watchStdout);
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    // Effect's stdout sink handles its own write failures.
    if (process.stdout.listenerCount("error") > 1) {
      return;
    }
    if (error.code === "EPIPE") {
      process.exit(141);
    }
    throw error;
  });
});

const args = process.argv.slice(2);

if (process.send && process.argv.length === 3 && process.argv[2] === "--heavy-recorder") {
  process.once("disconnect", () => process.kill(process.pid, "SIGKILL"));
  process.once("message", (request: Observation) => {
    process.channel?.unref();
    recordTiming(request).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
  });
} else if (args[0] === "help" && process.env.BERCAIL_BUILD_ID !== undefined) {
  // Only the launcher supplies a build ID. Native help (Windows) must not
  // advertise Bash commands. Launcher help needs no config or platform layer.
  NodeRuntime.runMain(launcherHelp(args.slice(1), process.env.BERCAIL_BUILD_ID));
} else {
  // Keep Node's SIGTERM and SIGINT defaults until imports finish. NodeRuntime
  // treats both as interrupts (130), even before the command has started.
  const program = await Effect.runPromiseExit(prepareCli(args));
  // Bash execs these commands. Remember TERM even during config loading, then let
  // the runtime interrupt the backend and report any uncertain write, or let cleanup
  // finish a removal git has started.
  let terminated = false;
  const verbs = { todo: ["add", "target", "route", "done", "supersede"], cleanup: ["run"] };
  if (Object.entries(verbs).some(([name, held]) => args[0] === name && held.includes(args[1] ?? ""))) {
    process.once("SIGTERM", () => {
      terminated = true;
    });
  }
  Effect.flatten(program).pipe(
    // A git that SIGINT killed interrupts bercail, as it would a shell script.
    Effect.provideService(OnChildSigint, interruptSelf),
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

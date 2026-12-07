import { machine } from "node:os";
import { Effect, Layer } from "effect";
import { Host, Processes } from "../capabilities.ts";
import { nodeMemory } from "../memory.ts";
import { Unsupported } from "../Platform.ts";
import { AgentShellPosix } from "../posix/agent-shell.ts";
import { alive } from "../posix/alive.ts";
import { notifyWith } from "../posix/notify.ts";
import { PathsPosix } from "../posix/paths.ts";
import { ShellProfilePosix } from "../posix/shell-profile.ts";
import { WhichPosix } from "../posix/which.ts";

// The title and body reach the script as argv, so neither is AppleScript source.
const SCRIPT = ["on run argv", "display notification (item 2 of argv) with title (item 1 of argv)", "end run"];
const NotifyMacos = notifyWith("osascript", (title, body) => [...SCRIPT.flatMap((line) => ["-e", line]), title, body]);

// macOS has no /proc: libproc or ps come with native macOS desks.
const unsupported = () => Effect.fail(new Unsupported({ capability: "Processes", os: "macos" }));
const ProcessesMacos = Layer.succeed(
  Processes,
  Processes.of({
    startTicks: unsupported,
    parent: unsupported,
    exe: unsupported,
    cwd: unsupported,
    inEnvironment: unsupported,
    alive,
  }),
);

export const layer = Layer.mergeAll(
  PathsPosix,
  ShellProfilePosix,
  AgentShellPosix,
  NotifyMacos,
  WhichPosix,
  ProcessesMacos,
  Layer.succeed(
    Host,
    Host.of({
      name: Effect.sync(() => `macos/${machine()}`),
      worktrunk: "wt",
      program: (name) => name,
      uid: process.geteuid?.(),
      memory: nodeMemory,
    }),
  ),
);

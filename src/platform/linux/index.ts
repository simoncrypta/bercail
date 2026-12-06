import { machine } from "node:os";
import { Effect, FileSystem, Layer, Option } from "effect";
import { Host } from "../capabilities.ts";
import { nodeMemory } from "../memory.ts";
import { AgentShellPosix } from "../posix/agent-shell.ts";
import { notifyWith } from "../posix/notify.ts";
import { PathsPosix } from "../posix/paths.ts";
import { ShellProfilePosix } from "../posix/shell-profile.ts";
import { WhichPosix } from "../posix/which.ts";
import { HyprlandLinux } from "./hyprland.ts";
import { ProcessesLinux } from "./processes.ts";

const NotifyLinux = notifyWith("notify-send", (title, body) => [title, body]);

// detect_linux_distro: os-release's ID, linux when it has none, unknown
// without one.
export const linuxDistro = (osRelease: string | undefined) =>
  osRelease === undefined ? "unknown" : /^ID=(["']?)(.*)\1$/m.exec(osRelease)?.[2] || "linux";

const HostLinux = Layer.effect(
  Host,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return Host.of({
      name: fs.readFileString("/etc/os-release").pipe(
        Effect.option,
        Effect.map((text) => `linux/${linuxDistro(Option.getOrUndefined(text))}/${machine()}`),
      ),
      worktrunk: "wt",
      program: (name) => name,
      uid: process.geteuid?.(),
      memory: nodeMemory,
    });
  }),
);

export const layer = Layer.mergeAll(
  PathsPosix,
  ShellProfilePosix,
  AgentShellPosix,
  NotifyLinux,
  WhichPosix,
  HostLinux,
  ProcessesLinux,
  HyprlandLinux,
);

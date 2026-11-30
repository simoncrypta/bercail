import { Layer } from "effect";
import { AgentShellPosix } from "../posix/agent-shell.ts";
import { notifyWith } from "../posix/notify.ts";
import { PathsPosix } from "../posix/paths.ts";
import { ShellProfilePosix } from "../posix/shell-profile.ts";

const NotifyLinux = notifyWith("notify-send", (title, body) => [title, body]);

export const layer = Layer.mergeAll(PathsPosix, ShellProfilePosix, AgentShellPosix, NotifyLinux);

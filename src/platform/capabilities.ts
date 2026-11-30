// What commands ask of the host. Each OS folder gives every one a Layer; what
// an OS cannot do yet fails with Unsupported when it is used, not when the
// Layer is built, so `bercail version` runs everywhere.
import type { Effect } from "effect";
import { Context, Schema } from "effect";
import type { PlatformError } from "effect/PlatformError";
import type { Unsupported } from "./Platform.ts";

// bercail's own folders: where bash keeps them on Linux and macOS.
export class Paths extends Context.Service<
  Paths,
  {
    readonly home: string;
    readonly config: string;
    readonly data: string;
    readonly state: string;
    readonly cache: string;
  }
>()("bercail/Paths") {}

export class ProcError extends Schema.TaggedError<ProcError>()("ProcError", {
  command: Schema.String,
  cause: Schema.Defect(),
}) {}

export interface ProcResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

// A program and its argv, never a shell string: nothing in bercail depends on
// sh, bash or cmd quoting. A non-zero exit is a result, not an error.
export class Proc extends Context.Service<
  Proc,
  {
    run(
      command: string,
      args: ReadonlyArray<string>,
      options?: { readonly cwd?: string },
    ): Effect.Effect<ProcResult, ProcError>;
  }
>()("bercail/Proc") {}

export class LockHeld extends Schema.TaggedError<LockHeld>()("LockHeld", {
  path: Schema.String,
  holder: Schema.String,
}) {
  override get message() {
    return `${this.path} is held by ${this.holder}`;
  }
}

// flock on no OS: a lockfile made by exclusive create, holding "pid time",
// removed when the effect ends or is interrupted. A killed process leaves it.
export class Locks extends Context.Service<
  Locks,
  {
    withLock<A, E, R>(path: string, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | LockHeld | PlatformError, R>;
  }
>()("bercail/Locks") {}

// The rc file bercail's marker block goes in.
export class ShellProfile extends Context.Service<
  ShellProfile,
  {
    readonly rcFile: Effect.Effect<string, Unsupported>;
  }
>()("bercail/ShellProfile") {}

// The shell desk agents get, written into each desk's Pi settings.
export class AgentShell extends Context.Service<
  AgentShell,
  {
    readonly kind: "bash" | "powershell";
    readonly piTools: ReadonlyArray<string>;
    readonly guardFrontend: "bash" | "powershell";
  }
>()("bercail/AgentShell") {}

// A desktop notification.
export class Notify extends Context.Service<
  Notify,
  {
    send(title: string, body: string): Effect.Effect<void, Unsupported | ProcError>;
  }
>()("bercail/Notify") {}

// What commands ask of the host. Each OS folder gives every one a Layer; what
// an OS cannot do yet fails with Unsupported when it is used, not when the
// Layer is built, so `bercail version` runs everywhere.
import type { Effect, Option, Stream } from "effect";
import { Context, Schema } from "effect";
import type { PlatformError } from "effect/PlatformError";
import type { Unsupported } from "./Platform.ts";

// bercail's own folders, and config.toml: where bash keeps them on Linux and
// macOS. join builds a path under one of them the way this OS writes it.
// worktrunkHelper is the herdr-layout.sh worktrunk's hooks source, and
// herdrApp the Herdr app's home, as bash spells it, on an OS that installs
// them, piAgent Pi's folder, herdrTemplates
// lib/bstack.sh's BSTACK_PI_TEMPLATES, bstackState the state folder as
// lib/bstack.sh spells it (state is normalized), and
// agentSkills the canonical skills folder, ~/.agents/skills, as bash spells it.
export class Paths extends Context.Service<
  Paths,
  {
    readonly join: (...parts: ReadonlyArray<string>) => string;
    readonly home: string;
    readonly config: string;
    readonly configFile: string;
    readonly data: string;
    readonly state: string;
    readonly cache: string;
    readonly worktrunkHelper: string | undefined;
    readonly herdrApp: string | undefined;
    readonly piAgent: string | undefined;
    readonly herdrTemplates: string | undefined;
    readonly bstackState: string | undefined;
    readonly agentSkills: string | undefined;
  }
>()("bercail/Paths") {}

export class ProcError extends Schema.TaggedError<ProcError>()("ProcError", {
  command: Schema.String,
  cause: Schema.Defect(),
}) {}

// The child ran past its time limit and was killed.
export class ProcTimeout extends Schema.TaggedError<ProcTimeout>()("ProcTimeout", {
  command: Schema.String,
  timeout: Schema.Number,
}) {
  override get message() {
    return `${this.command} did not finish in ${this.timeout}ms`;
  }
}

// The child wrote more than maxBuffer bytes to stdout and stderr together and
// was killed; stdout and stderr are what was read of them before.
export class ProcOutputLimit extends Schema.TaggedError<ProcOutputLimit>()("ProcOutputLimit", {
  command: Schema.String,
  maxBuffer: Schema.Number,
  stdout: Schema.String,
  stderr: Schema.String,
}) {
  override get message() {
    return `${this.command} wrote more than ${this.maxBuffer} bytes`;
  }
}

export interface ProcResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  // With keepOutputOnSignal, the signal that ended the child, when one did.
  readonly signal?: string;
}

export interface ProcOptions {
  readonly cwd?: string;
  // Milliseconds before the child is killed and the run fails with ProcTimeout.
  readonly timeout?: number;
  // The child's whole environment: nothing else is inherited.
  readonly env?: Readonly<Record<string, string>>;
  // Bytes stdout and stderr together may hold before the child is killed and
  // the run fails with ProcOutputLimit.
  readonly maxBuffer?: number;
  // Bytes for the child's stdin, or the caller's fd 0 if it is a terminal.
  // Otherwise empty: a piped installer has script text on stdin.
  readonly stdin?: Uint8Array | "terminal";
  // Default UTF-8. Use latin1 to compare byte strings such as POSIX paths without loss.
  readonly stdoutEncoding?: "utf8" | "latin1";
  readonly stderrEncoding?: "utf8" | "latin1";
  // Drain a signaled child's output and return exitCode 128 + its signal, as
  // bash's $? does, instead of failing with ProcError.
  readonly keepOutputOnSignal?: boolean;
  // POSIX: let a foreground write finish through the caller's Ctrl-C.
  readonly deferSigint?: boolean;
  // POSIX: run the child in its own process group, and when the run ends kill
  // the whole group, KILL 100ms after TERM: a probe leaves no helper behind,
  // and one that ignores TERM cannot outlast its timeout.
  readonly killGroup?: boolean;
  // Milliseconds from killGroup's TERM to its KILL, for a child with work to undo. Default 100.
  readonly killAfter?: number;
  // As bash's _git_backend_bounded: the time limit bounds the child, not its
  // pipes. Once it has ended, what it left in its group (with killGroup) is
  // killed at once, and its status stands even if its pipes outlast the limit,
  // with the output read by then.
  readonly boundChild?: boolean;
  // At the time limit, succeed with exit status 124 and what was read by then,
  // as a reader of the child's pipe under timeout(1) saw it, not ProcTimeout.
  readonly keepOutputOnTimeout?: boolean;
  // stdin, stdout and stderr on /dev/null: nothing the child or what it
  // leaves running prints is read, and none of them holds a pipe of the run's.
  readonly silent?: boolean;
  // stdout and stderr go to bercail's own, for a long child the person
  // watches (an install); the result holds neither.
  readonly inheritOutput?: boolean;
  // stdout, or stderr, written straight to this open file descriptor, as a
  // shell's >>FILE: the result holds none of it.
  readonly stdoutFd?: number;
  readonly stderrFd?: number;
  // Inherit this open file as fd 3, e.g. the lock on an in-flight push.
  readonly inheritFd?: number;
  // Called with the child's pid once it started, which with killGroup is its group's id.
  readonly started?: (pid: number) => void;
}

// A program and its argv, never a shell string: nothing in bercail depends on
// sh, bash or cmd quoting. A non-zero exit is a result, not an error.
export class Proc extends Context.Service<
  Proc,
  {
    run(
      command: string,
      args: ReadonlyArray<string>,
      options?: ProcOptions,
    ): Effect.Effect<ProcResult, ProcError | ProcTimeout | ProcOutputLimit>;
    // A long-running child's stdout, line by line as it writes them, its
    // stderr on bercail's. The stream ends when the child does, and fails
    // when it exits non-zero.
    lines(command: string, args: ReadonlyArray<string>): Stream.Stream<string, ProcError>;
  }
>()("bercail/Proc") {}

// command -v: the path PATH gives an executable by that name, as a shell
// would run it, or none.
export class Which extends Context.Service<
  Which,
  {
    find(command: string): Effect.Effect<Option.Option<string>>;
  }
>()("bercail/Which") {}

// Bytes free for a new program, and in all.
export interface Memory {
  readonly free: number;
  readonly total: number;
  // macOS: free leaves out what the kernel can reclaim, so a low one says nothing.
  readonly freePagesOnly?: boolean;
}

// The host as doctor names it, like detect_platform (lib/detect.sh):
// linux/<distro>/<machine>, macos/<machine>, windows/<machine>. The
// command worktrunk goes by: wt, or git-wt on Windows, where wt is Windows
// Terminal. And a program's file name: lean, or lean.exe on Windows. uid is
// the effective user, whose files test -O takes for yours; Windows has none.
export class Host extends Context.Service<
  Host,
  {
    readonly name: Effect.Effect<string>;
    readonly worktrunk: string;
    readonly program: (name: string) => string;
    readonly uid: number | undefined;
    readonly memory: Effect.Effect<Memory>;
  }
>()("bercail/Host") {}
// bercail's own environment, whole, for a child given a filtered copy of it.
// A single variable is read through Config.
export class Env extends Context.Service<
  Env,
  {
    readonly vars: Effect.Effect<Readonly<Record<string, string>>>;
    // A native name can be visible to enumeration but lost from the string map.
    readonly namesIntact: Effect.Effect<boolean>;
  }
>()("bercail/Env") {}

// What processes hold could not be read whole: MESSAGE names the process and the path.
export class HeldUnknown extends Schema.TaggedError<HeldUnknown>()("HeldUnknown", { message: Schema.String }) {}

// A process as one read of the kernel's list had it. A pid is given out again: start
// (clock ticks after boot) tells this one from another that has its pid since.
export interface Running {
  readonly pid: number;
  readonly start: string;
  readonly parent: number;
  readonly session: number;
  // The folder it works in now, a character a byte, and the name the kernel has for
  // it. None when it is gone or not this user's.
  readonly at: Effect.Effect<{ readonly folder: string; readonly name: Uint8Array } | undefined>;
  readonly still: Effect.Effect<boolean>;
  // Kernel name if this user's process works in FOLDER (latin1) or has its Herdr
  // socket there. With a signal, recheck and send synchronously or return no name.
  scratch(folder: string, signal?: "SIGTERM" | "SIGKILL"): Uint8Array | undefined;
  // Signals it, only while its pid is still this process: whether the signal went.
  signal(name: "SIGTERM" | "SIGKILL"): Effect.Effect<boolean>;
}

// Other processes, as the kernel describes them: dispatch tells a live desk
// from a reused pid by its start time, and walks the parents of a foreground.
export class Processes extends Context.Service<
  Processes,
  {
    // Clock ticks after boot when pid started (field 22 of /proc/<pid>/stat).
    startTicks(pid: number): Effect.Effect<string | undefined, Unsupported | PlatformError>;
    parent(pid: number): Effect.Effect<number, Unsupported | PlatformError>;
    // The program pid runs, still named after an upgrade removed it.
    exe(pid: number): Effect.Effect<string, Unsupported | PlatformError>;
    // The folder pid runs in, links resolved.
    cwd(pid: number): Effect.Effect<string, Unsupported | PlatformError>;
    // Whether a process of this user's, other than this one, has ENTRY
    // (NAME=value) in its environment. Never where there is no /proc.
    inEnvironment(entry: string): Effect.Effect<boolean, Unsupported>;
    // Those of DIRS that a process of this user's, other than this one and
    // EXCEPT, has as TMPDIR: all of them when one's environment stays unread.
    tmpdirs(dirs: ReadonlyArray<string>, except: number): Effect.Effect<ReadonlySet<string>, Unsupported>;
    // The files this user's live processes, this one too, have open, work in, run
    // or have as TMPDIR, as device:inode, and those they map, as an inode alone.
    // Not paths: a hard link or a bind mount gives a file another one. Fails when
    // a read does, but for a process that ended or that this one may not read.
    readonly held: Effect.Effect<ReadonlySet<string>, HeldUnknown | Unsupported>;
    // Every process, any user's, that has not ended (a zombie has). None on macOS and
    // Windows, which have no /proc. One it cannot read is a defect, never an empty list.
    readonly running: Effect.Effect<ReadonlyArray<Running>>;
    // kill -0 PID's verdict: this process may signal it.
    alive(pid: number): Effect.Effect<boolean, Unsupported>;
  }
>()("bercail/Processes") {}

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

// Only Linux provides the optional Hyprland binding check.
export class Hyprland extends Context.Service<
  Hyprland,
  { readonly hasOmarchy: (home: string) => Effect.Effect<boolean> }
>()("bercail/Hyprland") {}

// A desktop notification.
export class Notify extends Context.Service<
  Notify,
  {
    send(title: string, body: string): Effect.Effect<void, Unsupported | ProcError>;
  }
>()("bercail/Notify") {}

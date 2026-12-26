import { homedir, machine } from "node:os";
import { win32 } from "node:path";
import { Config, Effect, Layer } from "effect";
import { AgentShell, Host, Notify, Paths, Processes, ShellProfile } from "../capabilities.ts";
import { nodeMemory } from "../memory.ts";
import { Unsupported } from "../Platform.ts";
import { whichFrom } from "../which.ts";

// %APPDATA% roams with the user; the rest stays on this machine.
const PathsWindows = Layer.effect(
  Paths,
  Effect.gen(function* () {
    const home = yield* Config.String("USERPROFILE").pipe(Config.withDefault(homedir()));
    const roaming = yield* Config.String("APPDATA").pipe(Config.withDefault(win32.join(home, "AppData", "Roaming")));
    const local = yield* Config.String("LOCALAPPDATA").pipe(Config.withDefault(win32.join(home, "AppData", "Local")));
    return Paths.of({
      join: win32.join,
      home,
      config: win32.join(roaming, "bercail"),
      configFile: win32.join(roaming, "bercail", "config.toml"),
      data: win32.join(local, "bercail"),
      state: win32.join(local, "bercail", "state"),
      cache: win32.join(local, "bercail", "cache"),
      // Native Windows has no sh for worktrunk's hooks yet.
      worktrunkHelper: undefined,
      herdrApp: undefined,
      piAgent: undefined,
      herdrTemplates: undefined,
      bstackState: undefined,
      agentSkills: undefined,
    });
  }),
);

// Windows keeps PATH as Path, split on ";". A bare name runs with each PATHEXT
// extension; one that has one of them runs as it is.
const WhichWindows = Layer.unwrap(
  Effect.gen(function* () {
    const path = yield* Config.String("Path").pipe(
      Config.orElse(() => Config.String("PATH")),
      Config.withDefault(""),
    );
    const exts = (yield* Config.String("PATHEXT").pipe(Config.withDefault(".COM;.EXE;.BAT;.CMD")))
      .split(";")
      .filter(Boolean);
    const named = (command: string) => exts.some((ext) => command.toUpperCase().endsWith(ext.toUpperCase()));
    return whichFrom({
      dirs: path.split(";").filter(Boolean),
      names: (command) => (named(command) ? [command] : exts.map((ext) => command + ext.toLowerCase())),
      join: win32.join,
      hasFolder: (command) => /[\\/]/.test(command),
      runs: () => Effect.succeed(true),
    });
  }),
);

// Native PowerShell, no Git Bash: Pi's powershell tool in place of bash.
const AgentShellWindows = Layer.succeed(
  AgentShell,
  AgentShell.of({ kind: "powershell", piTools: ["read", "powershell", "edit", "write"], guardFrontend: "powershell" }),
);

// The PowerShell profile block and toasts come with native Windows desks.
const ShellProfileWindows = Layer.succeed(
  ShellProfile,
  ShellProfile.of({ rcFile: Effect.fail(new Unsupported({ capability: "ShellProfile", os: "windows" })) }),
);
const NotifyWindows = Layer.succeed(
  Notify,
  Notify.of({ send: () => Effect.fail(new Unsupported({ capability: "Notify", os: "windows" })) }),
);

const unsupported = () => Effect.fail(new Unsupported({ capability: "Processes", os: "windows" }));
const ProcessesWindows = Layer.succeed(
  Processes,
  Processes.of({
    startTicks: unsupported,
    parent: unsupported,
    exe: unsupported,
    cwd: unsupported,
    inEnvironment: unsupported,
    tmpdirs: unsupported,
    held: unsupported(),
    running: Effect.succeed([]),
    alive: unsupported,
  }),
);

export const layer = Layer.mergeAll(
  PathsWindows,
  AgentShellWindows,
  ShellProfileWindows,
  NotifyWindows,
  WhichWindows,
  Layer.succeed(
    Host,
    Host.of({
      name: Effect.sync(() => `windows/${machine()}`),
      worktrunk: "git-wt",
      program: (name) => `${name}.exe`,
      uid: undefined,
      memory: nodeMemory,
    }),
  ),
  ProcessesWindows,
);

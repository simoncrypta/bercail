import { homedir } from "node:os";
import { win32 } from "node:path";
import { Config, Effect, Layer } from "effect";
import { AgentShell, Notify, Paths, ShellProfile } from "../capabilities.ts";
import { Unsupported } from "../Platform.ts";

// %APPDATA% roams with the user; the rest stays on this machine.
const PathsWindows = Layer.effect(
  Paths,
  Effect.gen(function* () {
    const home = yield* Config.String("USERPROFILE").pipe(Config.withDefault(homedir()));
    const roaming = yield* Config.String("APPDATA").pipe(Config.withDefault(win32.join(home, "AppData", "Roaming")));
    const local = yield* Config.String("LOCALAPPDATA").pipe(Config.withDefault(win32.join(home, "AppData", "Local")));
    return Paths.of({
      home,
      config: win32.join(roaming, "bercail"),
      data: win32.join(local, "bercail"),
      state: win32.join(local, "bercail", "state"),
      cache: win32.join(local, "bercail", "cache"),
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

export const layer = Layer.mergeAll(PathsWindows, AgentShellWindows, ShellProfileWindows, NotifyWindows);

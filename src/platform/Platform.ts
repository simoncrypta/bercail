import { Context, Effect, Schema } from "effect";

// One folder per OS under src/platform/, each with its own Layers.
export type Os = "linux" | "macos" | "windows";

// The build this binary is, named like its release artifact and Bun's
// --target: linux-x64, linux-arm64, darwin-arm64, windows-x64.
export class Platform extends Context.Service<
  Platform,
  {
    readonly os: Os;
    readonly target: string;
  }
>()("bercail/Platform") {}

// A capability an OS has no Layer for yet. Commands report it and never
// branch on the OS themselves.
export class Unsupported extends Schema.TaggedError<Unsupported>()("Unsupported", {
  capability: Schema.String,
  os: Schema.String,
}) {
  override get message() {
    return `${this.capability} is not supported on ${this.os} yet`;
  }
}

const OS: Partial<Record<string, { os: Os; name: string }>> = {
  linux: { os: "linux", name: "linux" },
  darwin: { os: "macos", name: "darwin" },
  win32: { os: "windows", name: "windows" },
};

// The host this runs on. Outside src/platform/, nothing reads process.platform.
export const detect = (platform: string = process.platform, arch: string = process.arch) => {
  const host = OS[platform];
  return host && (arch === "x64" || arch === "arm64")
    ? Effect.succeed(Platform.of({ os: host.os, target: `${host.name}-${arch}` }))
    : Effect.fail(new Unsupported({ capability: "bercail", os: `${platform}-${arch}` }));
};

import { Layer } from "effect";
import { UserConfigLive } from "./config.ts";
import { EnvLive } from "./env.ts";
import { layer as linux } from "./linux/index.ts";
import { LocksLive } from "./locks.ts";
import { layer as macos } from "./macos/index.ts";
import { Platform } from "./Platform.ts";
import { ProcLive } from "./proc.ts";
import { layer as windows } from "./windows/index.ts";

const OS_LAYERS = { linux, macos, windows };

// Every capability for one platform, and config.toml read from its Paths: the
// only switch on the OS.
export const platformLayer = (platform: Platform["Service"]) =>
  UserConfigLive.pipe(
    Layer.provideMerge(OS_LAYERS[platform.os]),
    Layer.provideMerge(Layer.mergeAll(ProcLive, LocksLive, EnvLive, Layer.succeed(Platform, platform))),
  );

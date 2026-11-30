import { Layer } from "effect";
import { layer as linux } from "./linux/index.ts";
import { LocksLive } from "./locks.ts";
import { layer as macos } from "./macos/index.ts";
import { Platform } from "./Platform.ts";
import { ProcLive } from "./proc.ts";
import { layer as windows } from "./windows/index.ts";

const OS_LAYERS = { linux, macos, windows };

// Every capability for one platform: the only switch on the OS.
export const platformLayer = (platform: Platform["Service"]) =>
  OS_LAYERS[platform.os].pipe(
    Layer.provideMerge(Layer.mergeAll(ProcLive, LocksLive, Layer.succeed(Platform, platform))),
  );

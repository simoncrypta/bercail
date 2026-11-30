import { Layer } from "effect";
import * as Linux from "./linux/index.ts";
import { LocksLive } from "./locks.ts";
import * as Macos from "./macos/index.ts";
import { Platform } from "./Platform.ts";
import { ProcLive } from "./proc.ts";
import * as Windows from "./windows/index.ts";

const OS_LAYERS = { linux: Linux.layer, macos: Macos.layer, windows: Windows.layer };

// Every capability for one platform: the only switch on the OS.
export const platformLayer = (platform: Platform["Service"]) =>
  OS_LAYERS[platform.os].pipe(
    Layer.provideMerge(Layer.mergeAll(ProcLive, LocksLive, Layer.succeed(Platform, platform))),
  );

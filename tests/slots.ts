// Source entry for the scripts and Vitest, before tests/run.sh packs the CLI.
import { spawnSync } from "node:child_process";
import { layer } from "@effect/platform-node/NodeFileSystem";
import { Effect, FileSystem } from "effect";
import { heldBy, slotCount } from "../src/heavy.ts";
import { readUserConfig } from "../src/platform/config.ts";
import { parentPid } from "../src/platform/linux/processes.ts";

const held = Effect.gen(function* () {
  const slot = process.env.BERCAIL_TEST_SLOT;
  if (!slot || slot === "none") return slot === "none";
  const fs = yield* FileSystem.FileSystem;
  const proc = process.env.BERCAIL_PROC_DIR || "/proc";
  return yield* heldBy(slot, process.ppid, (pid) =>
    fs.readFileString(`${proc}/${pid}/stat`).pipe(
      Effect.map(parentPid),
      Effect.orElseSucceed(() => {
        const ps = spawnSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" });
        const value = ps.stdout?.trim();
        return value && /^\d+$/.test(value) ? Number(value) : undefined;
      }),
      Effect.map((n) => (Number.isInteger(n) ? n : undefined)),
    ),
  );
});

if (process.argv[2] === "count") {
  const file = process.env.BERCAIL_USER_CONFIG || `${process.env.HOME}/.config/bercail/config.toml`;
  const count = Effect.flatMap(readUserConfig(file), (config) => slotCount(config.records));
  const result = await Effect.runPromise(count.pipe(Effect.provide(layer), Effect.result));
  if (result._tag === "Failure") {
    console.error(`bercail: ${result.failure.message}`);
    process.exitCode = 1;
  } else {
    process.stdout.write(result.success);
  }
} else {
  // Distinguish "queue me" from a failed Node startup. Only the former may re-exec.
  process.exitCode = (await Effect.runPromise(held.pipe(Effect.provide(layer)))) ? 0 : 3;
}

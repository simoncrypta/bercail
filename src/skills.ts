import { Effect, FileSystem, Option } from "effect";
import { Proc, Which } from "./platform/capabilities.ts";

// lib/common.sh's BERCAIL_SKILL_IDS, in its order. tests/doctor_compiled.test.ts
// fails when the two lists differ.
const SKILL_IDS = [
  "handoff",
  "bstack",
  "autopilot",
  "how",
  "why",
  "unslop",
  "desk-restore",
  "unit-testing",
  "describe",
];

export const skillIds = (statechart: boolean): ReadonlyArray<string> =>
  statechart ? [...SKILL_IDS, "statechart"] : SKILL_IDS;

export const skillLink = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const proc = yield* Proc;
  const which = yield* Which;
  const realpath = yield* which.find("realpath");

  // Compare all the bytes, including trailing newlines. A lossy or trimmed
  // name could make a foreign Pi link look like ours to remove.
  const resolvedPath = (bin: string, path: string) =>
    proc.run(bin, ["--", path], { stdoutEncoding: "latin1" }).pipe(
      Effect.map(({ stdout, exitCode }) => (exitCode === 0 ? stdout : "")),
      Effect.orElseSucceed(() => ""),
    );

  return Effect.fn(function* (link: string, dest: string) {
    const symlink = yield* fs.lstat(link).pipe(
      Effect.map((info) => info.type === "SymbolicLink"),
      Effect.orElseSucceed(() => false),
    );
    if (!symlink) {
      return "not-link" as const;
    }
    if (Option.isSome(realpath)) {
      const resolved = yield* resolvedPath(realpath.value, link);
      if (resolved !== "" && resolved === (yield* resolvedPath(realpath.value, dest))) {
        return "ours" as const;
      }
    }
    return "foreign" as const;
  });
});

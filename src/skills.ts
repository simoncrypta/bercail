import { Effect, FileSystem, Option } from "effect";
import { Proc, Which } from "./platform/capabilities.ts";

export const judgmentSkills = ["design-principles", "project-goals", "empirical-research", "code-review"];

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
  ...judgmentSkills,
];

export const skillIds = (statechart: boolean): ReadonlyArray<string> =>
  statechart ? [...SKILL_IDS, "statechart"] : SKILL_IDS;

export const skillLink = Effect.fn(function* (caller: "doctor" | "install") {
  const fs = yield* FileSystem.FileSystem;
  const proc = yield* Proc;
  const which = yield* Which;
  const realpath = yield* which.find("realpath");

  // Doctor reads it as $(realpath PATH || true) does. Install can remove a
  // link, so only a successful, byte-exact answer proves ownership there.
  const resolvedPath = (bin: string, path: string) =>
    proc.run(bin, caller === "doctor" ? [path] : ["--", path], { stdoutEncoding: "latin1" }).pipe(
      Effect.map(({ stdout, exitCode }) => {
        if (caller === "doctor") {
          return stdout.replaceAll("\0", "").replace(/\n+$/, "");
        }
        return exitCode === 0 ? stdout : "";
      }),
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

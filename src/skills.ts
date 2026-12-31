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

// Whether LINK is a symlink to DEST. The caller removes it, so only a
// successful, byte-exact answer from realpath proves that.
export const linkIsOurs = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const proc = yield* Proc;
  const which = yield* Which;
  const realpath = yield* which.find("realpath");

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
    if (!symlink || Option.isNone(realpath)) {
      return false;
    }
    const resolved = yield* resolvedPath(realpath.value, link);
    return resolved !== "" && resolved === (yield* resolvedPath(realpath.value, dest));
  });
});

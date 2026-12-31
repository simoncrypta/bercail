import { createHash } from "node:crypto";
import { dirname } from "node:path";
import { Console, Effect, FileSystem, Stream } from "effect";
import inventory from "../lib/retired-skills.json" with { type: "json" };
import { Env, Proc } from "./platform/capabilities.ts";
import { judgmentSkills } from "./skills.ts";

const { handoff, statechart, ...retired } = inventory;
export { retired };

const kind = (path: string) =>
  FileSystem.FileSystem.use((fs) => fs.lstat(path)).pipe(
    Effect.map((info) => info.type),
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.undefined,
    ),
  );

export const installedKind = (path: string) => kind(path).pipe(Effect.orElseSucceed(() => undefined));

export const sha256 = Effect.fn(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const hash = createHash("sha256");
  yield* Stream.runForEach(fs.stream(file), (bytes) => Effect.sync(() => hash.update(bytes)));
  return hash.digest("hex");
});

export const shipped = Effect.fn(function* (file: string, hashes: ReadonlyArray<string>) {
  if ((yield* installedKind(file)) !== "File") {
    return false;
  }
  return yield* sha256(file).pipe(
    Effect.map((hash) => hashes.includes(hash)),
    Effect.catch((error) => Console.error(`warning: cannot read ${file}: ${error.reason._tag}`).pipe(Effect.as(false))),
  );
});

// diff alone follows links, including a link back to a shipped file.
export const unchanged = Effect.fn(
  function* (src: string, dest: string) {
    const fs = yield* FileSystem.FileSystem;
    const proc = yield* Proc;
    if ((yield* kind(`${src}/SKILL.md`)) !== "File" || (yield* fs.realPath(src)) === (yield* fs.realPath(dest))) {
      return false;
    }
    const special = yield* proc.run("find", [src, dest, "!", "-type", "f", "!", "-type", "d", "-print", "-quit"]);
    return (
      special.exitCode === 0 &&
      special.stdout === "" &&
      (yield* proc.run("diff", ["-qr", "--", src, dest])).exitCode === 0
    );
  },
  Effect.orElseSucceed(() => false),
);

// A later deploy can finish a partial upgrade: each installed file must still
// match its incoming copy or a version shipped at that path. No links or extra
// directories, even empty ones where the next version needs to put a file.
const statechartOurs = Effect.fn(function* (dest: string, source: string | undefined) {
  const fs = yield* FileSystem.FileSystem;
  if (
    (yield* kind(`${dest}/scripts`)) !== "Directory" ||
    (yield* kind(`${dest}/scripts/statechart-bstack`)) !== "File" ||
    (yield* kind(`${dest}/SKILL.md`)) !== "File"
  ) {
    return false;
  }
  if (source && (yield* unchanged(source, dest))) {
    return true;
  }
  const known = new Map(Object.entries(statechart));
  const folders = [""];
  for (const folder of folders) {
    for (const entry of yield* fs.readDirectoryEntries(`${dest}/${folder}`)) {
      if (entry.name.includes("\uFFFD")) {
        return false;
      }
      const path = `${folder}${entry.name}`;
      const incoming = source && `${source}/${path}`;
      // A newer source may omit a shipped file. Leave it in place, but
      // reject a change of type before the first write.
      const type = incoming ? yield* kind(incoming) : undefined;
      if (type !== undefined && type !== entry.type) {
        return false;
      }
      if (entry.type === "Directory") {
        if (!type && !Object.keys(statechart).some((key) => key.startsWith(`${path}/`))) {
          return false;
        }
        folders.push(`${path}/`);
      } else if (entry.type === "File") {
        const sum = yield* sha256(`${dest}/${path}`);
        if (!known.get(path)?.includes(sum) && (!incoming || !type || (yield* sha256(incoming)) !== sum)) {
          return false;
        }
      } else {
        return false;
      }
    }
  }
  return true;
});

// Check both passes: a skipped copy must not get a new Pi link either.
export const skillPlan = Effect.fn(
  function* (dir: string, source: string | undefined, id: string) {
    const stale: Array<string> = [];
    if (id !== "handoff" && id !== "statechart" && !judgmentSkills.includes(id)) {
      return { stale };
    }
    // lstat follows a link spelled link/ or link/.; never resolve link/.. lexically.
    const components = dir.split("/").filter((part) => part && part !== ".");
    if (components.includes("..")) {
      return;
    }
    const { HOME: home } = yield* (yield* Env).vars;
    let root = (dir.startsWith("/") ? "/" : "") + components.join("/");
    while (root !== home && root !== dirname(root)) {
      if ((yield* kind(root)) === "SymbolicLink") {
        return;
      }
      root = dirname(root);
    }
    const dest = `${dir}/${id}`;
    const entry = yield* kind(dest);
    if (entry === undefined) {
      return { stale };
    }
    if (entry === "SymbolicLink") {
      return;
    }
    if (id === "statechart") {
      return (yield* statechartOurs(dest, source && `${source}/${id}`)) ? { stale } : undefined;
    }
    const marker = `${dest}/SKILL.md`;
    if (id !== "handoff") {
      if ((yield* kind(marker)) !== "File") {
        return;
      }
      const { exitCode } = yield* (yield* Proc).run("grep", ["-qxF", "# managed by bercail (bstack)", "--", marker]);
      return exitCode === 0 ? { stale } : undefined;
    }
    if ((yield* kind(`${dest}/resources`)) === "SymbolicLink" || (yield* kind(marker)) === "SymbolicLink") {
      return;
    }
    const { "SKILL.md": markers, ...documents } = handoff;
    let legacy = false;
    for (const [path, hashes] of Object.entries(documents)) {
      const file = `${dest}/${path}`;
      if ((yield* kind(file)) === undefined) {
        continue;
      }
      legacy = true;
      // An older source would copy over the very file we are trying to keep.
      const incoming = source && `${source}/${id}/${path}`;
      if (incoming && (yield* kind(incoming)) !== undefined) {
        if (
          (yield* kind(file)) !== "File" ||
          (yield* kind(incoming)) !== "File" ||
          (yield* sha256(file)) !== (yield* sha256(incoming))
        ) {
          return;
        }
        continue;
      }
      if (yield* shipped(file, hashes)) {
        stale.push(file);
      }
    }
    if (legacy && !(yield* shipped(marker, markers))) {
      // A fresh copy from a local clone can have its own marker. Matching
      // that marker permits linking, never removal of an old document.
      const recipe = source && `${source}/${id}/SKILL.md`;
      if (
        stale.length ||
        !recipe ||
        (yield* kind(recipe)) !== "File" ||
        (yield* kind(marker)) !== "File" ||
        (yield* sha256(recipe)) !== (yield* sha256(marker))
      ) {
        return;
      }
    }
    return { stale };
  },
  Effect.orElseSucceed(() => undefined),
);

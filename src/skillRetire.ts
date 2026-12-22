import { createHash } from "node:crypto";
import { Console, Effect, FileSystem, Stream } from "effect";
import retired from "../lib/retired-skills.json" with { type: "json" };
import { FileError } from "./files.ts";
import { Proc } from "./platform/capabilities.ts";
import { skillLink } from "./skills.ts";

export const skillRetire = (dir: string, pi: string, dryRun: boolean, removeStatechart: boolean) =>
  Effect.gen(function* () {
    if (dir.includes("\uFFFD") || pi.includes("\uFFFD")) {
      return yield* new FileError({ message: "ambiguous skill directory name; use the Bash installer" });
    }
    const fs = yield* FileSystem.FileSystem;
    const proc = yield* Proc;
    const checkLink = yield* skillLink("install");
    const kind = (path: string) =>
      fs.lstat(path).pipe(
        Effect.map((info) => info.type),
        Effect.orElseSucceed(() => undefined),
      );
    const shipped = Effect.fn(function* (file: string, hashes: ReadonlyArray<string>) {
      if ((yield* kind(file)) !== "File") {
        return false;
      }
      const hash = createHash("sha256");
      return yield* Stream.runForEach(fs.stream(file), (bytes) => Effect.sync(() => hash.update(bytes))).pipe(
        Effect.map(() => hashes.includes(hash.digest("hex"))),
        Effect.catch((error) =>
          Console.error(`warning: cannot read ${file}: ${error.reason._tag}`).pipe(Effect.as(false)),
        ),
      );
    });
    const unlink = Effect.fn(function* (file: string) {
      yield* Console.log(`→ remove: ${file}`);
      if (dryRun) {
        yield* Console.log(`→ [dry-run] rm -f ${file}`);
      } else {
        yield* fs.remove(file, { force: true });
      }
    });
    // Unlike fs.remove, rmdir never unlinks a file or symlink in place of a directory.
    const rmdir = Effect.fn(function* (path: string) {
      if (dryRun) {
        yield* Console.log(`→ [dry-run] rmdir ${path}`);
        return true;
      }
      return (yield* proc.run("rmdir", ["--", path])).exitCode === 0;
    });
    const removeLink = Effect.fn(function* (id: string) {
      const link = `${pi}/${id}`;
      if ((yield* checkLink(link, `${dir}/${id}`)) === "ours") {
        yield* unlink(link);
      }
    });
    if (removeStatechart) {
      const dest = `${dir}/statechart`;
      if (
        (yield* kind(dest)) === "Directory" &&
        (yield* kind(`${dest}/scripts`)) === "Directory" &&
        (yield* kind(`${dest}/scripts/statechart-bstack`)) === "File"
      ) {
        yield* removeLink("statechart");
        yield* Console.log(`→ remove: ${dest}`);
        if (dryRun) {
          yield* Console.log(`→ [dry-run] rm -rf ${dest}`);
        } else {
          yield* fs.remove(dest, { recursive: true, force: true });
        }
      }
    }
    for (const [id, files] of Object.entries(retired)) {
      const dest = `${dir}/${id}`;
      if ((yield* kind(dest)) !== "Directory" || !(yield* shipped(`${dest}/SKILL.md`, files["SKILL.md"]))) {
        continue;
      }
      yield* removeLink(id);
      const folders = new Set<string>();
      for (const [path, hashes] of Object.entries(files)) {
        const file = `${dest}/${path}`;
        // The only shipped subfolder is review/scripts. Never follow a replacement link.
        if (path.includes("/")) {
          const folder = file.slice(0, file.lastIndexOf("/"));
          if ((yield* kind(folder)) !== "Directory") {
            continue;
          }
          folders.add(folder);
        }
        if (yield* shipped(file, hashes)) {
          yield* unlink(file);
        }
      }
      for (const folder of folders) {
        yield* rmdir(folder);
      }
      if (!(yield* rmdir(dest))) {
        yield* Console.error(`warning: kept ${dest}: it holds files bercail did not install`);
      }
    }
  });

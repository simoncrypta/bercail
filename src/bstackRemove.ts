import { randomBytes } from "node:crypto";
import { Console, Effect, FileSystem } from "effect";
import { outsideShare, removeKeys } from "./bstackPi.ts";
import { profileInventory, retiredTemplates } from "./bstackProfile.ts";
import { FileError, readText } from "./files.ts";
import { Paths } from "./platform/capabilities.ts";
import { copier, kind } from "./skillCopy.ts";
import { sha256 } from "./skillOwnership.ts";

// Never follow a link in the retired tree or take a path from the receipt.
const clean = Effect.fn(function* (backup: string, receipt: string) {
  const dir = `${backup}/pi`;
  const { paths, run } = yield* copier(false);
  if ((yield* kind(dir, false)) === "Directory" && (yield* kind(receipt, false)) === "File") {
    const hashes = new Set((yield* readText(receipt)).split("\n"));
    const fs = yield* FileSystem.FileSystem;
    for (const path of yield* paths("find", backup, "-depth", "-print0")) {
      const rel = path.slice(dir.length + 1);
      const type = yield* kind(path, false);
      if (type === "Directory" && (!rel || [...profileInventory].some((file) => file.startsWith(`${rel}/`)))) {
        yield* run("find", path, "-maxdepth", "0", "-empty", "-delete");
      } else if (type === "File" && profileInventory.has(rel) && hashes.has(`${yield* sha256(path)}  ${rel}`)) {
        yield* fs.remove(path);
      }
    }
    yield* run("rm", "-f", receipt);
  }
  if ((yield* kind(backup, false)) !== undefined) {
    yield* Console.error(`warning: kept unverified bstack files in ${dir}`);
  }
});

export const removeProfile = Effect.fn(function* (retired: ReadonlyArray<string>, dry: boolean) {
  const { home, data, herdrTemplates, bstackState } = yield* Paths;
  if (!herdrTemplates || !bstackState || [data, herdrTemplates, bstackState].some((path) => path.includes("\uFFFD"))) {
    return yield* new FileError({ message: "check HOME, XDG_CONFIG_HOME and XDG_STATE_HOME before removing bstack" });
  }
  const dir = `${data}/pi`;
  const type = yield* kind(dir, false);
  if (type !== undefined && type !== "Directory") {
    return yield* new FileError({ message: `move ${dir} and its target outside bercail before uninstalling` });
  }
  const present = type === "Directory";
  const backup = `${home}/.local/share/bercail-pi.${randomBytes(6).toString("hex")}`;
  const fs = yield* FileSystem.FileSystem;
  const { run, paths } = yield* copier(dry);
  if ((yield* kind(herdrTemplates)) === "Directory") {
    yield* outsideShare(yield* fs.realPath(herdrTemplates));
  }
  const templates = yield* retiredTemplates(herdrTemplates, retired, "remove");
  if (present) {
    // Decode every name now. Only direct links outside share survive the move.
    for (const path of yield* paths("find", dir, "-print0")) {
      if ((yield* kind(path, false)) === "SymbolicLink") {
        const target = yield* fs.realPath(path);
        if ((yield* fs.readLink(path)) !== target) {
          return yield* new FileError({ message: `point ${path} directly outside bercail before uninstalling` });
        }
        yield* outsideShare(target);
      }
    }
    // One rename withdraws all commands, even in mixed mode.
    if (!dry) {
      yield* fs.makeDirectory(backup, { mode: 0o700 });
      yield* fs.rename(dir, `${backup}/pi`).pipe(Effect.tapError(() => run("rmdir", backup)));
    }
  }
  yield* Effect.gen(function* () {
    yield* removeKeys(`${bstackState}/pi-keybindings.json`, dry);
    for (const path of templates) {
      yield* Console.log(`→ remove: ${path}`);
      if (dry) {
        yield* Console.log(`→ [dry-run] rm -f ${path}`);
      } else {
        // Older releases left a marker, not the original bytes. An edit may still carry it.
        const saved = `${path}.bak.${randomBytes(6).toString("hex")}`;
        yield* fs.rename(path, saved);
        yield* Console.error(`warning: kept old bstack template in ${yield* fs.realPath(saved)}`);
      }
    }
    if (present) {
      yield* Console.log(`→ remove: ${dir}`);
      yield* dry ? Console.log(`→ [dry-run] rm -rf ${dir}`) : clean(backup, `${dir}.sha256`);
    } else if (!templates.length) {
      yield* Console.log(`→ bstack: nothing to remove in ${dir}`);
    }
  }).pipe(
    Effect.tapError(() =>
      present && !dry ? Console.error(`warning: stopped with bstack files in ${backup}/pi`) : Effect.void,
    ),
  );
});

import { Console, Effect, FileSystem, Option } from "effect";
import { FileError } from "./files.ts";
import { Env, Proc, Which } from "./platform/capabilities.ts";
import { copier } from "./skillCopy.ts";

// Loading the spaces mod runs hc. Give the checker neither a live Herdr
// address nor a way to launch a core, even after it changes directory.
const check = Effect.fn(function* (dest: string, mods: ReadonlyArray<string>, path: string) {
  const fs = yield* FileSystem.FileSystem;
  const proc = yield* Proc;
  const which = yield* Which;
  const dir = yield* fs.makeTempDirectoryScoped().pipe(Effect.orElseSucceed(() => undefined));
  if (!dir) {
    return yield* Console.error("warning: skipped checking the Herdr mods: no folder for a private hc");
  }
  const skip = Console.error(`warning: skipped checking the Herdr mods: no private hc to give them in ${dir}`);
  const target = Option.getOrUndefined(yield* which.find("false"));
  if (!dir.startsWith("/") || dir.includes(":") || !target?.startsWith("/")) {
    return yield* skip;
  }
  const hc = `${dir}/hc`;
  if (!(yield* fs.symlink(target, hc).pipe(Effect.isSuccess)) || Option.isNone(yield* which.find(hc))) {
    return yield* skip;
  }
  const env = { PATH: `${dir}:${path}`, HOME: dir, XDG_RUNTIME_DIR: dir, TMPDIR: dir };
  for (const mod of mods) {
    const ok = yield* proc.run("herdr-app", ["check", `${dest}/mods/${mod}`], { env, silent: true }).pipe(
      Effect.map(({ exitCode }) => exitCode === 0),
      Effect.orElseSucceed(() => false),
    );
    if (!ok) {
      yield* Console.error(
        `warning: herdr-app check failed for the ${mod} mod: this Herdr app may not load it; update Herdr, then run bercail update`,
      );
    }
  }
}, Effect.scoped);

export const installHerdrMods = Effect.fn(function* (args: {
  readonly step: "probe" | "copy" | "check";
  readonly dry: boolean;
  readonly source: Option.Option<string>;
  readonly dest: string;
  readonly entries: ReadonlyArray<string>;
}) {
  const { step, dry, dest, entries } = args;
  const source = Option.getOrUndefined(args.source);
  const { PATH = "", TMPDIR = "", TMP = "", TEMP = "" } = yield* (yield* Env).vars;
  if ([source, dest, PATH, TMPDIR, TMP, TEMP].some((path) => path?.includes("\uFFFD"))) {
    return yield* new FileError({ message: "ambiguous Herdr path; use the Bash installer" });
  }
  // A copy takes the calling release's file list. Checks take mod names.
  const valid = source ? /^mods\/[a-z][a-z0-9-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)+$/ : /^[a-z][a-z0-9-]*$/;
  if (!entries.every((entry) => valid.test(entry)) || (step === "check" && source)) {
    return yield* new FileError({ message: "invalid Herdr mod file or name" });
  }
  if (step === "probe") {
    return yield* Console.log("install-herdr-mods-v1");
  }
  if (step === "check") {
    return dry ? undefined : yield* check(dest, entries, PATH);
  }
  if (!source) {
    return yield* new FileError({ message: "install herdr-mods copy needs --source" });
  }
  const { copy } = yield* copier(dry);
  for (const file of entries) {
    yield* copy(`${source}/${file}`, `${dest}/${file}`);
  }
});

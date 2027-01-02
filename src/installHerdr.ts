// Linux Herdr deployment. The Bash bootstrap runs the same jq filters from
// the lib directory that supplied config.sh, not a possibly older install.
import { Console, Effect, FileSystem } from "effect";
import { Failed } from "./commands/failed.ts";
import { FileError } from "./files.ts";
import { keyConflicts } from "./herdr.ts";
import { Env, Proc } from "./platform/capabilities.ts";
import { isFile } from "./repo.ts";
import { copier, kind } from "./skillCopy.ts";

interface Install {
  readonly step: "probe" | "layout" | "keys";
  readonly source: string;
  readonly lib: string;
  readonly dest: string;
  readonly shipped: string;
  readonly dry: boolean;
  readonly force: boolean;
}

// As in copy_file, new files take their mode from mktemp, not the checkout.
const temporary = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const proc = yield* Proc;
  return yield* Effect.acquireRelease(
    Effect.gen(function* () {
      const result = yield* proc.run("mktemp", [], { stderrFd: 2 });
      if (result.exitCode !== 0 || !result.stdout) {
        return yield* new Failed();
      }
      return result.stdout.replace(/\n+$/, "");
    }),
    (file) => fs.remove(file, { force: true }).pipe(Effect.orDie),
  );
});

// A failed copy must leave the old record in place for the next update.
const publish = Effect.fn(
  function* (src: string, dest: string, dry: boolean, what: "layout" | "keys" | "record") {
    const { copy, paths } = yield* copier(dry);
    const display = what === "layout" ? dest : null;
    if (what === "record" || dry) {
      return yield* copy(src, dest, display);
    }
    // copy writes through links in place. Give it the target so it stages beside it instead.
    const entry = yield* kind(dest, false);
    const target = entry === "SymbolicLink" ? (yield* paths("realpath", "-ez", "--", dest))[0] : dest;
    if (!target || (entry !== undefined && !(yield* isFile(target)))) {
      return yield* new FileError({ message: `${dest} does not point to a regular file` });
    }
    yield* copy(src, target, display);
  },
  Effect.tapError(({ message }) => Console.error(message.startsWith("cp:") ? message : `error: ${message}`)),
  Effect.isSuccess,
);

const layout = Effect.fn(function* ({ source, dest, shipped, lib, force, dry }: Install) {
  const fs = yield* FileSystem.FileSystem;
  const proc = yield* Proc;
  // Missing filters must not make two failed shape checks look equal or
  // turn a desk merge into an unconditional replacement.
  const shapeFilter = yield* fs.readFileString(`${lib}/herdr-shape.jq`);
  const desksFilter = yield* fs.readFileString(`${lib}/herdr-desks.jq`);
  if (!shapeFilter.trim() || !desksFilter.trim()) {
    return yield* new FileError({ message: `empty layout filter in ${lib}; keeping ${dest}` });
  }
  const next = yield* temporary;
  const read = yield* proc.run("cp", ["--", `${source}/layouts/bercail.json`, next], { inheritOutput: true });
  if (read.exitCode !== 0) {
    yield* Console.error("warning: could not read the shipped bercail layout");
    return yield* new Failed();
  }

  const failure = (reason: string) =>
    Console.error(`warning: could not ${reason}; keeping ${dest}`).pipe(Effect.andThen(Effect.fail(new Failed())));
  const filter = (args: Array<string>, input = "") =>
    proc.run("jq", args, { stdin: Buffer.from(input) }).pipe(Effect.catch(() => failure("run jq")));
  const layoutObject = Effect.fn(function* (args: Array<string>) {
    const result = yield* filter(args);
    if (result.exitCode !== 0) {
      return;
    }
    const valid = yield* filter(["-se", 'length == 1 and (.[0] | type == "object")'], result.stdout);
    return valid.exitCode === 0 ? result.stdout : undefined;
  });
  // A failed filter alone doesn't mean the live file lacks a layout object.
  const badLayout = filter(["-ne", 'try ([inputs][0] | type != "object") catch true', dest]);
  const live = yield* isFile(dest);
  if (!force && live) {
    const recorded = yield* isFile(shipped);
    const same = yield* proc.run("cmp", ["-s", "--", next, recorded ? shipped : dest]);
    const unchanged = Console.log(`→ unchanged: ${dest} (layout changes made in the app stay)`);
    if (recorded && same.exitCode === 0) {
      return yield* unchanged;
    }
    // Adopt an unrecorded copy only if the differences are app state, not edits.
    if (!recorded && same.exitCode !== 0) {
      const ours = yield* layoutObject(["-Se", shapeFilter, next]);
      const theirs = yield* layoutObject(["-Se", shapeFilter, dest]);
      const keep = Console.log(`→ keeping existing ${dest} (bercail update --force replaces it)`);
      if (!ours || !theirs) {
        const check = yield* badLayout;
        return yield* check.exitCode === 0 ? keep : failure("compare bercail layouts");
      }
      if (ours !== theirs) {
        return yield* keep;
      }
      yield* unchanged;
      if (!dry) {
        yield* publish(next, shipped, false, "record");
      }
      return;
    }
  }

  let out = next;
  if (live) {
    const merged = yield* layoutObject(["-e", "--slurpfile", "live", dest, desksFilter, next]);
    if (merged) {
      out = yield* temporary;
      yield* fs.writeFileString(out, merged);
      const toast = yield* proc.run("jq", ["-e", 'has("toast")', dest]);
      if (toast.exitCode === 0) {
        const { stdout } = yield* proc.run("jq", ["-c", ".toast", dest], { stderrFd: 2 });
        yield* Console.log(`→ kept your toast mod ${stdout.replace(/\n+$/, "")} in ${dest}`);
      }
    } else if ((yield* badLayout).exitCode !== 0) {
      return yield* failure("merge live desks");
    }
  }
  const installed = yield* publish(out, dest, dry, "layout");
  if (installed && !dry) {
    yield* publish(next, shipped, false, "record");
  }
});

const keys = Effect.fn(function* ({ source, dest, shipped, lib, dry }: Install) {
  const fs = yield* FileSystem.FileSystem;
  const proc = yield* Proc;
  const section = "layout:bercail";
  const ours = yield* temporary;
  const tmp = yield* temporary;
  const warning = Console.error(
    `warning: could not merge bercail's keys into ${dest}; copy its sections from bercail/keys.json and bercail/herdr-keys`,
  );
  // Herdr reads the whole keymap from this file, so include its defaults.
  const defaults = yield* proc.run(
    "jq",
    ["-s", ".[0] * .[1]", `${source}/herdr-keys/keys.json`, `${source}/keys.json`],
    { stderrFd: 2 },
  );
  if (defaults.exitCode !== 0) {
    return yield* warning;
  }
  yield* fs.writeFileString(ours, defaults.stdout);
  const live = yield* isFile(dest);
  // A reset starts fresh. Otherwise use the first complete record, as Bash's
  // read does even when jq reports a later parse error. No record on argv.
  const previous = yield* temporary;
  const old =
    live && (yield* isFile(shipped))
      ? (yield* proc.run("jq", ["-c", ".", shipped], { stderrFd: 2 })).stdout.split("\n", 1)[0]
      : "{}";
  if (!old) {
    return yield* warning;
  }
  yield* fs.writeFileString(previous, old);
  const args = ["--arg", "layout", section, "--argjson", "mac", "false", "--slurpfile", "new", ours];
  const stdin = live ? yield* fs.readFile(dest) : Buffer.from("{}\n");
  const merged = yield* proc.run("jq", [...args, "--slurpfile", "old", previous, "-f", `${lib}/herdr-keys.jq`], {
    stdin,
    stderrFd: 2,
  });
  if (merged.exitCode !== 0) {
    return yield* warning;
  }
  yield* fs.writeFileString(tmp, merged.stdout);
  // Expect one object per input value, none for an empty or whitespace-only file.
  const valid = yield* proc.run(
    "jq",
    ["-se", "--slurpfile", "merged", tmp, 'length == ($merged | length) and all($merged[]; type == "object")'],
    { stdin, stderrFd: 2 },
  );
  if (valid.exitCode !== 0) {
    return yield* warning;
  }
  const same = live && (yield* proc.run("jq", ["-e", "--slurpfile", "new", tmp, ". == $new[0]", dest])).exitCode === 0;
  yield* Console.log(`→ ${same ? "unchanged" : "install"}: ${dest} (bercail's keys)`);
  if (dry) {
    return;
  }
  if (same || (yield* publish(tmp, dest, false, "keys"))) {
    yield* publish(ours, shipped, false, "record");
  }
  if (yield* isFile(dest)) {
    for (const line of yield* keyConflicts("jq", dest, section, Buffer.from(defaults.stdout))) {
      yield* Console.error(`warning: ${line}`);
    }
  }
});

export const installHerdr = Effect.fn(function* (args: Install) {
  const { TMPDIR = "", PATH = "" } = yield* (yield* Env).vars;
  if ([args.source, args.lib, args.dest, args.shipped, TMPDIR, PATH].some((path) => path.includes("\uFFFD"))) {
    return yield* new FileError({ message: "ambiguous Herdr path; use the Bash installer" });
  }
  if (args.step === "probe") {
    return yield* Console.log("install-herdr-v1");
  }
  yield* Effect.scoped(args.step === "layout" ? layout(args) : keys(args));
});

// Entire's Pi extension, for the launchers. Roles run Pi with --no-extensions, and
// this is the one project extension they load anyway, with -e: without it Entire
// records no session. -e skips Pi's trust check, so the check is here, and what
// it cannot read, or does not know, is a no.
import { posix } from "node:path";
import { Effect } from "effect";
import { run } from "./dispatch/host.ts";
import { entryAt, readJson } from "./files.ts";
import { at, isJsonObject } from "./json.ts";
import { Paths } from "./platform/capabilities.ts";
import { entireSettings, isFile, physical, tilde } from "./repo.ts";

const EXTENSION = ".pi/extensions/entire/index.ts";

// Whether anything may be at PATH: only a clear "not there" is no.
const mayBe = (path: string) => entryAt(path).pipe(Effect.orElseSucceed(() => true));

// The JSON in a regular file, by Pi's own parser, or undefined. A number too big
// to hold is a defect in readJson.
const jsonIn = (path: string) =>
  isFile(path).pipe(
    Effect.flatMap((file) => (file ? readJson(path) : Effect.succeed(undefined))),
    Effect.catchDefect(() => Effect.succeed(undefined)),
    Effect.orElseSucceed(() => undefined),
  );

// Pi's trust decision for DIR, a physical path, as its trust-manager.js finds it:
// the closest true or false in AGENT's trust.json, else defaultProjectTrust
// (always, ask, never). A trust.json Pi would refuse, or that names a folder by a
// relative path, is unknown. So is an AGENT written as a file: URL; ~ is HOME, and
// a relative one is under DIR, where Pi starts.
export const projectTrust = (dir: string, given: string) =>
  Effect.gen(function* () {
    if (given.startsWith("file:")) {
      return "unknown";
    }
    const { home } = yield* Paths;
    const agent = given === "~" ? home : posix.resolve(dir, tilde(home, given));
    if (yield* mayBe(`${agent}/trust.json`)) {
      const saved = yield* jsonIn(`${agent}/trust.json`);
      if (!isJsonObject(saved)) {
        return "unknown";
      }
      const decisions = new Map<string, boolean>();
      for (const [key, value] of Object.entries(saved)) {
        if (!posix.isAbsolute(key) || (value !== null && typeof value !== "boolean")) {
          return "unknown";
        }
        const folder = posix.resolve(key);
        if (value !== null) {
          // Two spellings of one folder: a no wins.
          decisions.set(folder, value && decisions.get(folder) !== false);
        }
      }
      for (let folder = dir, below = ""; folder !== below; below = folder, folder = posix.dirname(folder)) {
        const decision = decisions.get(folder);
        if (decision !== undefined) {
          return String(decision);
        }
      }
    }
    const fallback = at(yield* jsonIn(`${agent}/settings.json`), "defaultProjectTrust");
    return fallback === "always" || fallback === "never" ? fallback : "ask";
  });

// Entire is on in ROOT, and each of its settings files that may be there says so
// in a way bercail reads. entireCapture alone, which the policy shares, passes
// over one it cannot read when the other says on.
const entireOn = (root: string) =>
  Effect.gen(function* () {
    for (const file of [`${root}/.entire/settings.json`, `${root}/.entire/settings.local.json`]) {
      if (!(yield* mayBe(file))) {
        continue;
      }
      const settings = yield* jsonIn(file);
      if (!isJsonObject(settings) || !["boolean", "undefined"].includes(typeof settings.enabled)) {
        return false;
      }
    }
    return (yield* entireSettings(root))?.on ?? false;
  });

// The extension's path for a Pi that starts in GIVEN with AGENT as its --agent-dir,
// or undefined. All four must hold: GIVEN is no review worktree (<repo>.review-<n>),
// whose .pi/ is a PR author's code, Entire is on, Pi trusts the folder, and HEAD
// has the file.
export const entireExtension = (given: string, agent = "") =>
  Effect.gen(function* () {
    const { piAgent } = yield* Paths;
    const dir = yield* physical(given);
    if (
      piAgent === undefined ||
      /\.review-\d+\//.test(`${given}/${dir}/`) ||
      !(yield* isFile(`${dir}/${EXTENSION}`)) ||
      !(yield* entireOn(dir))
    ) {
      return undefined;
    }
    const trust = yield* projectTrust(dir, agent || piAgent);
    if (trust !== "true" && trust !== "always") {
      return undefined;
    }
    // This run drops an inherited GIT_DIR, which would ask another repo.
    return yield* run("git", ["cat-file", "-e", `HEAD:./${EXTENSION}`], dir, 30_000).pipe(
      Effect.as(`${dir}/${EXTENSION}`),
      Effect.orElseSucceed(() => undefined),
    );
  });

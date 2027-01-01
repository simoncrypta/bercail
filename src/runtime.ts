// Read-only source/install/loaded diagnostics. A current file hash never proves
// what an already-running process evaluated; only its own startup record can.
import { Buffer, isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { Effect, Option, Schema } from "effect";
import { entryAt, exists, FileError, readDirectory } from "./files.ts";
import type { JsonError } from "./json.ts";
import { decodeFields, isJsonObject, parseJson } from "./json.ts";
import { Env, Paths, Proc, Processes, Which } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";

const resources: Array<[string, string]> = [
  ["lib/shep.sh", "lib/shep.sh"],
  ["shep/SHEP.md", "shep/SHEP.md"],
  ["shep/BACKGROUND.md", "shep/BACKGROUND.md"],
  ["shep/pi/background.ts", "shep/pi/background.ts"],
  ["config/pi/extensions/bercail-desk.ts", "pi-extensions/bercail-desk.ts"],
  ["bstack/pi/extensions/guard.ts", "pi/extensions/guard.ts"],
  ["bstack/pi/instructions.md", "pi/instructions.md"],
  ["config/worktrunk/herdr-layout.sh", "../config/worktrunk/herdr-layout.sh"],
  ...["handoff", "desk-restore", "how", "why", "unslop", "describe"].map((name): [string, string] => [
    `skills/${name}/SKILL.md`,
    `skills/${name}/SKILL.md`,
  ]),
];

// A regular file's bytes, at most 4 MiB of them: never waits on a FIFO's
// writer (O_NONBLOCK) or takes a giant file whole. Anything else is undefined.
const LIMIT = 4 * 1024 * 1024;
export const readBoundedFile = (path: string, access?: "private") =>
  Effect.promise(async () => {
    let file: FileHandle | undefined;
    try {
      const flags = constants.O_RDONLY | constants.O_NONBLOCK | (access === "private" ? constants.O_NOFOLLOW : 0);
      file = await open(path, flags);
      const info = await file.stat();
      if (access === "private" && (info.nlink !== 1 || (info.mode & 0o077) !== 0)) {
        return undefined;
      }
      if (!info.isFile() || info.size > LIMIT) {
        return undefined;
      }
      // One byte more than stat said, to see a file that grew since.
      const buf = Buffer.alloc(info.size + 1);
      let filled = 0;
      for (let n = -1; n !== 0 && filled < buf.length; filled += n) {
        ({ bytesRead: n } = await file.read(buf, filled, buf.length - filled, null));
      }
      return filled > info.size ? undefined : buf.subarray(0, filled);
    } catch {
      return undefined;
    } finally {
      await file?.close();
    }
  });

// Runtime identity needs an unambiguous path before it can trust a fingerprint.
const unambiguous = (path: string) => isAbsolute(path) && !path.includes("\uFFFD");
export const bounded = (path: string) => (unambiguous(path) ? readBoundedFile(path) : Effect.undefined);

const hash = (path: string) =>
  Effect.map(bounded(path), (bytes) => (bytes ? createHash("sha256").update(bytes).digest("hex") : "UNKNOWN"));

const readJson = (path: string) =>
  Effect.flatMap(bounded(path), (bytes): Effect.Effect<Schema.Json, FileError | JsonError> =>
    bytes === undefined || !isUtf8(bytes)
      ? Effect.fail(new FileError({ message: `${path}: no regular file of at most 4 MiB` }))
      : parseJson(bytes.toString()),
  );

const field = Schema.optional(Schema.Unknown);
const Loaded = Schema.Struct({ pid: field, start_ticks: field, desk: field, session: field });
const DeskRecord = Schema.Struct({ pid: field, start_ticks: field, address: field, session: field, explore: field });

const ticks = (pid: unknown) =>
  typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0
    ? Effect.flatMap(Processes, (p) => p.startTicks(pid))
    : Effect.succeed(undefined);

// Its own process group, killed with it: a git that ignores TERM cannot outlast the second.
const PROBE = { timeout: 1000, maxBuffer: 1024 * 1024, killGroup: true };

// A checkout root is in a worktree (not a bare repo or .git directory) and
// has an empty prefix (not a subdirectory). Neither check needs path decoding.
const revisionOf = (source: string) =>
  Effect.gen(function* () {
    const vars = yield* (yield* Env).vars;
    if ((yield* Paths).herdrTemplates !== undefined) {
      const path = yield* variable("PATH");
      if (path?.includes("\uFFFD") || (path === undefined && vars.PATH !== "")) {
        return "UNKNOWN";
      }
    }
    const git = yield* (yield* Which).find("git");
    if (Option.isNone(git)) {
      return "UNKNOWN";
    }
    const env = Object.fromEntries(Object.entries(vars).filter(([key]) => !key.startsWith("GIT_")));
    const args = ["-C", source, "rev-parse", "--is-inside-work-tree", "--show-prefix", "HEAD"];
    const { exitCode, stdout } = yield* (yield* Proc).run(git.value, args, { env, ...PROBE });
    return (exitCode === 0 && /^true\n\n([0-9a-f]{40}|[0-9a-f]{64})\n$/.exec(stdout)?.[1]) || "UNKNOWN";
  }).pipe(Effect.orElseSucceed(() => "UNKNOWN"));

// Pass the same literal source to git and the kernel. An unrecorded source
// must not select the caller's working directory.
export const runtimeIdentity = (source: string, share: string, state: string, config: string) =>
  Effect.gen(function* () {
    const { home, join } = yield* Paths;
    const known = unambiguous(source) && (yield* exists(source));
    const revision = known ? yield* revisionOf(source) : "UNKNOWN";
    const files = yield* Effect.forEach(resources, ([src, dest]) =>
      Effect.gen(function* () {
        return {
          resource: src,
          source: known ? yield* hash(join(source, src)) : "UNKNOWN",
          installed: yield* hash(
            src.startsWith("config/worktrunk/")
              ? join(config, "worktrunk/herdr-layout.sh")
              : src.startsWith("skills/")
                ? join(home, ".agents", dest)
                : join(share, dest),
          ),
        };
      }),
    );
    const loaded: Array<{ readonly record: unknown; readonly view: typeof Loaded.Type }> = [];
    const runtime = join(state, "runtime");
    if (unambiguous(state) && (yield* exists(runtime))) {
      for (const file of yield* readDirectory(runtime)) {
        yield* Effect.gen(function* () {
          const record = yield* readJson(join(runtime, file));
          const view = yield* decodeFields(Loaded, "an unreadable startup record")(record);
          if (view.start_ticks && (yield* ticks(view.pid)) === view.start_ticks) {
            loaded.push({ record, view });
          }
        }).pipe(Effect.ignore);
      }
    }
    // Agents the person opened on a main checkout, which are not desks.
    const explore = new Set<unknown>();
    // Legacy desk records are shown explicitly, not retroactively fingerprinted.
    const desks = join(state, "desk-sessions");
    if (unambiguous(state) && (yield* exists(desks))) {
      for (const file of yield* readDirectory(desks)) {
        yield* Effect.gen(function* () {
          const r = yield* Effect.flatMap(
            readJson(join(desks, file)),
            decodeFields(DeskRecord, "an unreadable desk record"),
          );
          const started = yield* ticks(r.pid);
          if (started && r.explore === true) {
            explore.add(r.address);
          }
          if (
            started &&
            (r.start_ticks === undefined || r.start_ticks === started) &&
            !loaded.some((l) => l.view.pid === r.pid && l.view.desk === r.address && l.view.session === r.session)
          ) {
            const legacy = {
              desk: r.address,
              session: r.session,
              generation: "UNKNOWN",
              guard_generation: "UNKNOWN",
              reason: "legacy or uninstrumented process; today's filesystem is not loaded evidence",
            };
            loaded.push({ record: legacy, view: legacy });
          }
        }).pipe(Effect.ignore);
      }
    }
    return {
      source_revision: revision,
      installed_revision: "UNKNOWN (resource fingerprints below)",
      files,
      drift: files.filter((f) => f.source !== f.installed).map((f) => f.resource),
      loaded: loaded.length
        ? loaded.map(({ record, view }) =>
            isJsonObject(record) && explore.has(view.desk) ? Object.assign({}, record, { explore: true }) : record,
          )
        : "UNKNOWN (no live startup evidence)",
      coverage:
        "Surviving startup/desk records only. Unrecorded processes and uninstrumented guards are UNKNOWN, not a claim of global runtime parity.",
      authority: false,
    };
  });

// install.sh's record of the clone: its path and a line break. Only an
// absolute UTF-8 path, without NUL, counts; the bytes are kept as they are.
const recordedSource = (bytes: Buffer | undefined) => {
  const path = bytes?.toString().replace(/\n$/, "") ?? "";
  return bytes !== undefined && isUtf8(bytes) && !path.includes("\0") && isAbsolute(path) ? path : "";
};

// The tree bercail runs for (BERCAIL_ROOT), or, in an install, the clone it
// came from (<share>/source-path). A record that is there but unusable is
// UNKNOWN, never BERCAIL_ROOT instead.
export const runtimeOfInstall = Effect.gen(function* () {
  const paths = yield* Paths;
  const { join } = paths;
  const root = (yield* variable("BERCAIL_ROOT")) || "";
  const share = (yield* variable("BERCAIL_SHARE_DIR")) || paths.data;
  const sourcePath = join(share, "source-path");
  const source = root.includes("\uFFFD")
    ? ""
    : unambiguous(root) && (yield* exists(join(root, ".git")))
      ? root
      : (yield* entryAt(sourcePath).pipe(Effect.orElseSucceed(() => true)))
        ? recordedSource(yield* bounded(sourcePath))
        : root;
  return yield* runtimeIdentity(
    source,
    share,
    paths.state,
    (yield* variable("XDG_CONFIG_HOME")) || join(paths.home, ".config"),
  );
});

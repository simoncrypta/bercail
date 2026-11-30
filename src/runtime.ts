// Read-only source/install/loaded diagnostics. A current file hash never proves
// what an already-running process evaluated; only its own startup record can.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Effect, FileSystem, Schema } from "effect";
import { runner } from "./exec.ts";
import { exists, readDirectory, readJson, readText } from "./files.ts";
import { decodeFields } from "./json.ts";
import { Paths, Processes } from "./platform/capabilities.ts";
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

const hash = (path: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFile(path)).pipe(
    Effect.map((bytes) => createHash("sha256").update(bytes).digest("hex")),
    Effect.orElseSucceed(() => "UNKNOWN"),
  );

const field = Schema.optional(Schema.Unknown);
const Loaded = Schema.Struct({ pid: field, start_ticks: field, desk: field, session: field });
const DeskRecord = Schema.Struct({ pid: field, address: field, session: field });

const ticks = (pid: unknown) => Effect.flatMap(Processes, (p) => p.startTicks(Number(pid)));

// execFileSync's default output limit, 1 MiB.
const git = runner(/^GIT_/, {}, 1024 * 1024);

export const runtimeIdentity = (source: string, share: string, state: string, config: string) =>
  Effect.gen(function* () {
    const { home } = yield* Paths;
    const revision = yield* git("git", ["-C", source, "rev-parse", "HEAD"], undefined, 1000).pipe(
      Effect.orElseSucceed(() => "UNKNOWN"),
    );
    const files = yield* Effect.forEach(resources, ([src, dest]) =>
      Effect.gen(function* () {
        return {
          resource: src,
          source: yield* hash(join(source, src)),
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
    if (yield* exists(runtime)) {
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
    // Legacy desk records are shown explicitly, not retroactively fingerprinted.
    const desks = join(state, "desk-sessions");
    if (yield* exists(desks)) {
      for (const file of yield* readDirectory(desks)) {
        yield* Effect.gen(function* () {
          const r = yield* Effect.flatMap(
            readJson(join(desks, file)),
            decodeFields(DeskRecord, "an unreadable desk record"),
          );
          if (
            (yield* ticks(r.pid)) &&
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
      loaded: loaded.length ? loaded.map((l) => l.record) : "UNKNOWN (no live startup evidence)",
      coverage:
        "Surviving startup/desk records only. Unrecorded processes and uninstrumented guards are UNKNOWN, not a claim of global runtime parity.",
      authority: false,
    };
  });

// The tree bercail runs for (BERCAIL_ROOT), or, in an install, the clone it
// came from (<share>/source-path).
export const runtimeOfInstall = Effect.gen(function* () {
  const paths = yield* Paths;
  const root = (yield* variable("BERCAIL_ROOT")) || "";
  const share = (yield* variable("BERCAIL_SHARE_DIR")) || paths.data;
  const sourcePath = join(share, "source-path");
  const source =
    root && (yield* exists(join(root, ".git")))
      ? root
      : (yield* exists(sourcePath))
        ? (yield* readText(sourcePath)).trim()
        : root;
  return yield* runtimeIdentity(
    source,
    share,
    paths.state,
    (yield* variable("XDG_CONFIG_HOME")) || join(paths.home, ".config"),
  );
});

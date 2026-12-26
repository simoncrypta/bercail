// A daily command routine. The live server writes only a native filesystem
// snapshot: even git+file would let the server's Git config redirect a push.
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { DateTime, Effect, FileSystem, Option, Schema } from "effect";
import type { RunError } from "./exec.ts";
import { at, compact, jsonOf } from "./json.ts";
import { Env, Paths, Proc } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";
import { physical, tilde } from "./repo.ts";
import { out } from "./routineList.ts";
import { bd, run } from "./shep/context.ts";

class Behind extends Schema.TaggedError<Behind>()("Behind", { message: Schema.String }) {}
const behind = (message: string) => new Behind({ message });
const REF = "refs/dolt/data";
const READ_SECONDS = 15;
const text = (value: unknown) => (typeof value === "string" ? value : "");

// bd prints hints after the actual error.
const said = (error: RunError) => {
  const lines = (error.stderr ?? "").split("\n").filter((line) => line.trim() !== "");
  return (lines.find((line) => /^error/i.test(line)) ?? lines.at(-1) ?? error.message).trim().slice(0, 300);
};

// --sandbox suppresses bd's auto-push. The SELECT also needs --readonly:
// otherwise even a preview can start the server and run an overdue backup.
const rowOf = <S extends Schema.Decoder<unknown>>(
  schema: S,
  what: string,
  args: ReadonlyArray<string>,
  repo: string,
  seconds = READ_SECONDS,
) =>
  bd(["sql", ...args, "--json", "--sandbox"], repo, seconds).pipe(
    Effect.catch((error) =>
      Effect.flatMap(jsonOf(error.stdout ?? ""), (raw) =>
        Effect.fail(behind(`bd did not ${what}: ${text(at(raw, "error")).slice(0, 300) || said(error)}`)),
      ),
    ),
    Effect.flatMap(jsonOf),
    Effect.flatMap((rows) =>
      Schema.decodeUnknownEffect(schema)(Array.isArray(rows) && rows.length === 1 ? rows[0] : undefined),
    ),
    Effect.mapError((error) => (error._tag === "Behind" ? error : behind(`unexpected response from bd: ${what}`))),
  );

const checkPrivate = (repo: string, target: string) =>
  Effect.gen(function* () {
    const args = ["repo", "view", `github.com/${target}`, "--json", "nameWithOwner,visibility"];
    const seen = yield* run("gh", args, repo, READ_SECONDS * 1000).pipe(
      Effect.mapError((error) => behind(`gh did not say whether ${target} is private: ${said(error)}`)),
      Effect.flatMap(jsonOf),
    );
    if (
      text(at(seen, "nameWithOwner")).toLowerCase() !== target.toLowerCase() ||
      at(seen, "visibility") !== "PRIVATE"
    ) {
      return yield* behind(`GitHub does not say that ${target} is a private repo of that name`);
    }
  });

// Dolt's Git children can only use local files. Only our Git command gets
// HTTPS, with a fresh bare repo and no inherited config or redirects.
const transfer = (command: "git" | "dolt", cwd: string, what: string, args: ReadonlyArray<string>, seconds: number) =>
  Effect.gen(function* () {
    const vars = Object.entries(yield* (yield* Env).vars).filter(([key]) => !key.startsWith("GIT_"));
    const result = yield* (yield* Proc)
      .run(command, args, {
        env: {
          ...Object.fromEntries(vars),
          GIT_ALLOW_PROTOCOL: command === "git" ? "https" : "file",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
        },
        cwd,
        timeout: seconds * 1000,
        killGroup: true,
        boundChild: true,
      })
      .pipe(Effect.mapError((error) => behind(`${what}: ${command} did not finish (${error._tag})`)));
    if (result.exitCode !== 0) {
      const line = result.stderr.split("\n").find((one) => /^(fatal|error|remote| !)/i.test(one));
      return yield* behind(`${what}: ${(line ?? `${command} exited ${result.exitCode}`).trim().slice(0, 300)}`);
    }
    return result.stdout.trim();
  });

const query = <S extends Schema.Decoder<unknown>>(cwd: string, sql: string, schema: S, seconds: number) =>
  transfer("dolt", cwd, "cannot read Dolt history", ["sql", "-r", "json", "-q", sql], seconds).pipe(
    Effect.flatMap(jsonOf),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.mapError((error) => (error._tag === "Behind" ? error : behind("unexpected Dolt history response"))),
  );

const Heads = Schema.Struct({
  rows: Schema.NonEmptyArray(Schema.Struct({ hash: Schema.String.check(Schema.isPattern(/^[0-9a-v]{32}$/)) })),
});
// A Git fast-forward can still drop Dolt commits. Compare every published head
// to the exact snapshot being uploaded, not the store that is still changing.
const checkHistory = (dir: string, mirrorUrl: string, seconds: number) =>
  Effect.gen(function* () {
    yield* transfer("dolt", dir, "cannot clone GitHub's copy", ["clone", mirrorUrl, "published"], seconds);
    const { rows } = yield* query(`${dir}/published`, "select distinct hash from dolt_remote_branches", Heads, seconds);
    // A direct hash lookup finds even dangling commits after a reset. concat
    // makes Dolt walk the history reachable from local branches instead.
    const counts = yield* query(
      `${dir}/candidate`,
      `select count(distinct commit_hash) as n from dolt_commits where concat(commit_hash, '') in (${rows.map(({ hash }) => `'${hash}'`).join(", ")})`,
      Schema.Struct({ rows: Schema.Tuple([Schema.Struct({ n: Schema.Number })]) }),
      seconds,
    );
    if (counts.rows[0].n !== rows.length) {
      return yield* behind("GitHub's copy has commits missing from this snapshot, and the push would replace them");
    }
  });

const copyOut = (repo: string, target: string, dry: boolean, seconds: number) =>
  Effect.gen(function* () {
    yield* checkPrivate(repo, target);
    if (dry) {
      return;
    }
    // Never reuse a mirror: even the literal HTTPS URL could be a configured
    // remote name. Stage on disk, not in a possibly RAM-backed TMPDIR.
    const fs = yield* FileSystem.FileSystem;
    const directory = `${(yield* Paths).state}/beads-copy`;
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    const dir = yield* fs.makeTempDirectoryScoped({ directory, prefix: "run-" });
    const mirror = `${dir}/mirror.git`;
    const mirrorUrl = `git+${pathToFileURL(mirror).href}`;
    const url = `https://github.com/${target}.git`;
    const git = (what: string, ...args: ReadonlyArray<string>) =>
      transfer(
        "git",
        dir,
        what,
        [
          `--git-dir=${mirror}`,
          "-c",
          "http.followRedirects=false",
          "-c",
          "credential.helper=!gh auth git-credential",
          ...args,
        ],
        seconds,
      );
    yield* git("no mirror", "init", "-q", "--bare", "--template=");
    // Dolt writes only to a repo that has a branch. This one is never pushed.
    const tree = yield* git("no mirror", "hash-object", "-w", "-t", "tree", "/dev/null");
    const who = ["-c", "user.name=bercail", "-c", "user.email=bercail@localhost"];
    const commit = yield* git("no mirror", ...who, "commit-tree", tree, "-m", "beads-copy");
    yield* git("no mirror", "update-ref", "refs/heads/main", commit);
    const refs = yield* git("GitHub was not read", "ls-remote", url);
    if (!refs.includes("\trefs/heads/")) {
      return yield* behind(`${url} has no branch, and Dolt cannot restore from it: add a README there first`);
    }
    const snapshot = pathToFileURL(`${dir}/snapshot`).href;
    yield* rowOf(
      Schema.Struct({ status: Schema.Literal(0) }),
      "copy the database",
      [`call dolt_backup('sync-url', '${snapshot.replaceAll("'", "''")}')`],
      repo,
      seconds,
    );
    yield* transfer("dolt", dir, "cannot restore the snapshot", ["backup", "restore", snapshot, "candidate"], seconds);
    if (refs.split("\n").some((line) => line.endsWith(`\t${REF}`))) {
      yield* git("GitHub's copy was not fetched", "fetch", "-q", url, `${REF}:${REF}`);
      yield* checkHistory(dir, mirrorUrl, seconds);
    }
    yield* transfer(
      "dolt",
      `${dir}/candidate`,
      "cannot prepare the upload",
      ["backup", "sync-url", mirrorUrl],
      seconds,
    );
    // The snapshot and history check can take minutes.
    yield* checkPrivate(repo, target);
    yield* git("the push failed", "push", url, `${REF}:${REF}`);
  }).pipe(
    Effect.scoped,
    Effect.mapError((error) => (error._tag === "Behind" ? error : behind(`cannot stage the copy: ${error.message}`))),
    Effect.timeoutOrElse({
      duration: seconds * 1000,
      orElse: () => Effect.fail(behind(`copy stopped at the ${seconds}-second deadline`)),
    }),
  );

// bd backup status advances even on failure. An old manifest is current if
// there have been no commits since the last successful backup.
const localBackup = (repo: string) =>
  Effect.gen(function* () {
    const file = `${repo}/.beads/backup/manifest`;
    const saved = yield* (yield* FileSystem.FileSystem).stat(file).pipe(
      Effect.mapError((error) => behind(`cannot read ${file}: ${error.message}`)),
      Effect.flatMap((info) => Effect.fromOption(info.type === "File" ? info.mtime : Option.none())),
      Effect.catchTag("NoSuchElementError", () => Effect.fail(behind(`${file} is not a file with a time`))),
    );
    const { last } = yield* rowOf(
      Schema.Struct({ last: Schema.String }),
      "read the last commit",
      ["select date as last from dolt_log limit 1", "--readonly"],
      repo,
    );
    if (!(Date.parse(last) - saved.getTime() <= 3_600_000)) {
      return yield* behind(
        `the last backup that worked is from ${saved.toISOString()}, the last commit from ${last}; .beads/dolt-server.log has why (bd backup status does not)`,
      );
    }
  });

export const beadsCopy = (given: string, target: string) =>
  Effect.gen(function* () {
    const repo = yield* physical(tilde((yield* Paths).home, given));
    if (!(yield* (yield* FileSystem.FileSystem).exists(`${repo}/.beads/metadata.json`))) {
      return yield* behind(`${given} has no beads (.beads/metadata.json)`);
    }
    const dry = (yield* variable("BERCAIL_ROUTINE_DRY_RUN")) === "1";
    const name = basename(repo);
    // The day makes a copy that is still behind a changed finding, so an event, each day.
    const day = DateTime.formatIsoDateUtc(yield* DateTime.now);
    const report =
      (copy: string, title: string) =>
      <A, R>(copied: Effect.Effect<A, Behind, R>) =>
        Effect.catch(copied, (error) =>
          out(`${compact({ key: `beads-copy:${name}:${copy}`, title, detail: `${day}: ${error.message}`, repo })}\n`),
        );

    // A routine that runs out of time loses its findings, so stop before that.
    const limit = Number((yield* variable("BERCAIL_ROUTINE_TIMEOUT")) || 600);
    yield* copyOut(repo, target, dry, Math.max(1, limit - 60)).pipe(
      report("private", `${name}'s beads copy in ${target} is not current`),
    );
    yield* localBackup(repo).pipe(report("local", `${name}'s local beads backup is not known to be current`));
  });

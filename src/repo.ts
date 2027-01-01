// lib/git-backend.sh's reading of a checkout, for the compiled bercail: its main
// checkout, its trunk, whether Entire captures it, and config.toml's path, as
// bash's git_backend_* functions give them.
import { realpath } from "node:fs/promises";
import { posix } from "node:path";
import { Console, Effect, FileSystem, Option } from "effect";
import { Paths, Proc, Which } from "./platform/capabilities.ts";
import { boundMs, variable } from "./platform/env.ts";
import { records as tomlRecords } from "./platform/toml.ts";
import { childEnv, git, gitOut } from "./git.ts";
import { isJsonObject, jsonOf } from "./json.ts";
import { runner } from "./exec.ts";

// ~/ at the start of PATH is HOME, as bash expands it in config.toml's keys.
export const tilde = (home: string, path: string) => (path.startsWith("~/") ? `${home}/${path.slice(2)}` : path);

// _git_backend_realpath: a folder's physical path, anything else as written.
// Logical cd folds .. before following links unless that names no folder.
// Use native realpath after that choice: Node 26.13's callback API also
// folds .. inside symlink targets, where even logical cd follows links first.
export const physical = (path: string, cd: "logical" | "physical" = "logical") =>
  FileSystem.FileSystem.use((fs) => {
    const folder = (p: string) =>
      fs.stat(p).pipe(
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false),
      );
    return Effect.gen(function* () {
      if (!(yield* folder(path))) {
        return path;
      }
      const logical = posix.resolve(path);
      const target = cd === "logical" && (yield* folder(logical)) ? logical : path;
      return yield* Effect.tryPromise(() => realpath(target)).pipe(Effect.orElseSucceed(() => path));
    });
  });

// _git_backend_config_file: BERCAIL_CONFIG, else config.toml under XDG_CONFIG_HOME.
export const configFile = Effect.gen(function* () {
  const { home } = yield* Paths;
  const xdg = (yield* variable("XDG_CONFIG_HOME")) ?? `${home}/.config`;
  return (yield* variable("BERCAIL_CONFIG")) ?? `${xdg}/bercail/config.toml`;
});

// Show and trust check the whole name, even bytes after a newline. Keep Bash's first-line
// lookup for the trust key until the writers and readers can move together.
export const mainCheckoutPaths = (root: string, nul: boolean) =>
  Effect.gen(function* () {
    const args = ["-C", root, "worktree", "list", "--porcelain"];
    const listed = yield* git(nul ? [...args, "-z"] : args, { quiet: true });
    if (nul && (listed.exitCode !== 0 || !listed.stdout.includes("\0"))) {
      return { listed: "", main: undefined, worktrees: [] };
    }
    const worktrees = listed.stdout
      .split(nul ? "\0" : "\n")
      .filter((field) => field.startsWith("worktree "))
      .map((field) => field.slice("worktree ".length));
    const name = worktrees[0] ?? "";
    const path = name.split("\n", 1)[0] ?? "";
    const fs = yield* FileSystem.FileSystem;
    const folder =
      path !== "" &&
      (yield* fs.stat(path).pipe(
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false),
      ));
    const main = folder ? yield* fs.realPath(path).pipe(Effect.orElseSucceed(() => undefined)) : undefined;
    // Only the NUL-delimited list is safe to use as paths to other worktrees.
    return { listed: name, main, worktrees: nul ? worktrees : [] };
  });

// git_backend_main: the first worktree git lists, made physical, or none when
// it is no folder. Config keys use this path.
export const mainCheckout = (root: string) => mainCheckoutPaths(root, false).pipe(Effect.map(({ main }) => main));

// git_backend_trunk: origin/HEAD, else init.defaultBranch when it is a branch, master, main.
export const readTrunk = (root: string) =>
  Effect.gen(function* () {
    let readable = true;
    const ask = (key: string, ...args: Array<string>) =>
      Effect.gen(function* () {
        const { exitCode, stdout } = yield* git(["-C", root, ...args, key], { quiet: true });
        if (exitCode !== 0) {
          // --verify returns 1 for a corrupt ref too. Only --exists returning 2 proves absence.
          readable &&=
            exitCode === 1 &&
            (args[0] === "config" ||
              (yield* git(["-C", root, "show-ref", "--exists", key], { quiet: true })).exitCode === 2);
        }
        return { ok: exitCode === 0, out: stdout.replace(/\n+$/, "") };
      });
    const has = (name: string) => ask(`refs/heads/${name}`, "show-ref", "--verify", "--quiet");
    const head = yield* ask("refs/remotes/origin/HEAD", "symbolic-ref", "--quiet");
    if (head.out.startsWith("refs/remotes/origin/")) {
      return { name: head.out.slice("refs/remotes/origin/".length), readable };
    }
    const { out } = yield* ask("init.defaultBranch", "config", "--get");
    const name = out && (yield* has(out)).ok ? out : (yield* has("master")).ok ? "master" : "main";
    return { name, readable };
  });

export const trunk = (root: string) => Effect.map(readTrunk(root), ({ name }) => name);

// The JSON in FILE, or none when it is no file or no JSON.
const readJsonFile = (path: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(path)).pipe(
    Effect.flatMap((text) => jsonOf(text).pipe(Effect.map((value) => ({ ok: value !== undefined, value })))),
    Effect.orElseSucceed(() => ({ ok: false, value: undefined })),
  );

// Entire ignores a local file in this worktree's index, even before a commit.
const checkoutGit = runner(/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR)$/, {}, 4096);

export const entireSettings = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = (path: string) =>
      fs.stat(path).pipe(
        Effect.map((info) => info.type === "File"),
        Effect.orElseSucceed(() => false),
      );
    const [own, local] = [`${root}/.entire/settings.json`, `${root}/.entire/settings.local.json`];
    let useLocal = false;
    if (yield* file(local)) {
      const tracked = yield* checkoutGit("git", ["ls-files", "--", ".entire/settings.local.json"], root, 3000).pipe(
        Effect.orElseSucceed(() => undefined),
      );
      if (tracked === undefined) {
        return undefined;
      }
      useLocal = tracked === "";
    }
    if (useLocal) {
      const read = yield* readJsonFile(local);
      // jq's .enabled | select(type == "boolean").
      if (isJsonObject(read.value) && typeof read.value.enabled === "boolean") {
        return { on: read.value.enabled, useLocal };
      }
    }
    if (!(yield* file(own))) {
      return { on: false, useLocal };
    }
    const read = yield* readJsonFile(own);
    // jq's .enabled != false: null has none, any other kind of value is an error.
    const on = read.ok && (read.value === null || (isJsonObject(read.value) && read.value.enabled !== false));
    return { on, useLocal };
  });

// As in git_backend_entire_capture, an unreadable index cannot rule out capture.
export const entireCapture = (root: string) => Effect.map(entireSettings(root), (settings) => settings?.on ?? true);

// lib/git-backend.sh's git_backend, for the compiled bercail: gh, gt, origin or
// entire, and its warnings on stderr. tests/git_backend_parity.test.ts holds it
// to bash's while bash still has it.
const BACKENDS = ["gh", "gt", "origin", "entire"] as const;
export type Backend = (typeof BACKENDS)[number];
export const isBackend = (value: unknown): value is Backend => BACKENDS.some((name) => name === value);

const decodeUtf8 = (bytes: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);

// A regular file's bytes (links followed), or none.
const fileBytes = (path: string) =>
  FileSystem.FileSystem.use((fs) =>
    fs.stat(path).pipe(
      Effect.flatMap((info) => (info.type === "File" ? fs.readFile(path) : Effect.undefined)),
      Effect.orElseSucceed(() => undefined),
    ),
  );

// A regular file, links followed.
export const isFile = (path: string) =>
  FileSystem.FileSystem.use((fs) => fs.stat(path)).pipe(
    Effect.map((info) => info.type === "File"),
    Effect.orElseSucceed(() => false),
  );

export const isDirectory = (path: string) =>
  FileSystem.FileSystem.use((fs) => fs.stat(path)).pipe(
    Effect.map((info) => info.type === "Directory"),
    Effect.orElseSucceed(() => false),
  );

// git_backend_override: this repo's [git] entry, keyed by its main checkout. A
// value other than the four is ignored.
const backendOverride = (root: string) =>
  Effect.gen(function* () {
    const bytes = yield* fileBytes(yield* configFile);
    const main = bytes === undefined ? undefined : yield* mainCheckout(root);
    if (bytes === undefined || main === undefined) {
      return undefined;
    }
    const { home } = yield* Paths;
    for (const record of tomlRecords(decodeUtf8(bytes))) {
      if (!("key" in record) || record.section.length !== 1 || record.section[0] !== "git") {
        continue;
      }
      // jq's (.value // .raw), as a tab-separated line that read -r splits.
      const value = "value" in record && record.value !== false ? record.value : "raw" in record ? record.raw : null;
      if (isBackend(value)) {
        const key = record.key.replaceAll(/^\t+|\t+$/g, "");
        if ((yield* physical(tilde(home, key))) === main) {
          return value;
        }
      }
    }
    return undefined;
  });

// handoff-spawn's warnings, on stderr as bash printed them.
const warn = (text: string) => Console.error(`handoff-spawn: ${text}`);

// jq -r's text of one output: a string as it is, anything else as JSON, pretty.
const jqRaw = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value, null, 2));

// Linked worktrees share the main checkout's Graphite configuration.
export const graphiteConfigPath = (root: string) =>
  gitOut(["-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir"], { quiet: true }).pipe(
    Effect.map(({ ok, out }) => (ok && out !== "" ? `${out}/.graphite_repo_config` : undefined)),
  );

// git_backend_graphite_tracks: a non-trunk refs/branch-metadata ref, or a
// parented row in .graphite_metadata.db, is Graphite. No gt command.
const graphiteTracks = (root: string) =>
  Effect.gen(function* () {
    const cfg = yield* graphiteConfigPath(root);
    if (!cfg || !(yield* isFile(cfg))) {
      return false;
    }
    const main = (yield* mainCheckout(root)) ?? "";
    // jq -r '[.trunk, .trunks[]?.name] | map(select(. != null)) | .[]', or nothing where it failed.
    const config = yield* jsonOf(decodeUtf8((yield* fileBytes(cfg)) ?? new Uint8Array()));
    let trunks = "";
    if (isJsonObject(config) || config === null) {
      const listed = isJsonObject(config) ? config.trunks : null;
      const items = Array.isArray(listed) ? listed : isJsonObject(listed) ? Object.values(listed) : [];
      if (items.every((item) => item === null || isJsonObject(item))) {
        const names = [
          isJsonObject(config) ? config.trunk : null,
          ...items.map((item) => (isJsonObject(item) ? item.name : null)),
        ];
        trunks = names.flatMap((name) => (name === null || name === undefined ? [] : [jqRaw(name)])).join("\n");
      }
    }
    const refs = (yield* gitOut(["-C", root, "for-each-ref", "--format=%(refname:lstrip=2)", "refs/branch-metadata/"], {
      quiet: true,
    })).out;
    // grep -qvxF -e "$trunks": a ref that is none of the trunks' lines.
    const known = new Set(trunks.split("\n"));
    if (refs !== "" && refs.split("\n").some((ref) => !known.has(ref))) {
      return true;
    }
    const db = `${posix.dirname(cfg)}/.graphite_metadata.db`;
    if (yield* isFile(db)) {
      const sqlite = (yield* variable("HANDOFF_SQLITE3_BIN")) ?? "sqlite3";
      const ran = yield* (yield* Proc)
        .run(
          sqlite,
          ["-readonly", db, "select 1 from branch_metadata where coalesce(parent_branch_name, '') <> '' limit 1"],
          { env: yield* childEnv },
        )
        .pipe(Effect.orElseSucceed(() => ({ exitCode: 127, stdout: "", stderr: "" })));
      if (ran.exitCode !== 0) {
        yield* warn(
          `cannot read ${db} (sqlite3 missing, database busy, or unknown schema); skipping Graphite. Set "${main}" = "gt" or "gh" under [git] in bercail config.toml to override.`,
        );
        return false;
      }
      if (ran.stdout.replace(/\n+$/, "") !== "") {
        return true;
      }
    }
    yield* warn(
      `gt has a config here but tracks no branch, so not using Graphite. If this repo uses it, set "${main}" = "gt" under [git] in bercail config.toml.`,
    );
    return false;
  });

// $(git remote get-url origin), or none.
export const originUrl = (root: string) =>
  gitOut(["-C", root, "remote", "get-url", "origin"], { quiet: true }).pipe(
    Effect.map((read) => (read.ok ? read.out : undefined)),
  );

// git_backend_entire_remote: origin is a repo hosted on Entire (et/), not a mirror.
export const entireRemote = (url: string | undefined) =>
  url !== undefined && /^entire:\/\/[^/]+\/et\/[^/]+\/[^/]+$/s.test(url);

// bash's [[:space:]] in a UTF-8 locale: glibc's iswspace, whose class is ASCII's
// six and Unicode's Zl, Zp and Zs but the <noBreak> ones (U+00A0, U+2007, U+202F),
// as localedata/unicode-gen/unicode_utils.py's is_space builds it.
const SPACE = String.raw`[ \t\n\v\f\r\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]`;

// git_backend_origin_remote: origin's URL is an Origin git host,
// origin(-<alnum>).cursor.com, with /org/repo or /git/org/repo.
export const originRemote = (url: string) => {
  let u = url.replace(new RegExp(`${SPACE}+$`), "").replace(new RegExp(`^${SPACE}+`), "");
  u = u.replace(/\.git$/, "").replace(/\/$/, "");
  let host: string;
  let path: string;
  const scp = /^([^@:/]+@)?([^:/]+):(.+)$/s.exec(u);
  const full = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/@]+@)?([^/:]+)(:[0-9]+)?(\/.*)?$/s.exec(u);
  if (!u.includes("://") && scp) {
    host = scp[2] ?? "";
    path = scp[3] ?? "";
  } else if (full) {
    host = full[2] ?? "";
    path = full[4] ?? "";
  } else {
    return false;
  }
  if (!/^origin(-[a-z0-9]+)?\.cursor\.com$/s.test(host.toLowerCase())) {
    return false;
  }
  path = path
    .replace(/^\//, "")
    .replace(/\.git$/, "")
    .replace(/\/$/, "");
  if (path === "") {
    return false;
  }
  // IFS=/ read -r -a: the first line, its empty segments dropped.
  const kept = (path.split("\n")[0] ?? "").split("/").filter((seg) => seg !== "");
  return (
    (kept.length === 3 && kept[0]?.toLowerCase() === "git") || (kept.length === 2 && kept[0]?.toLowerCase() !== "git")
  );
};

// git_backend_origin_owns: 0 when Origin's mirrorStatus is no-mirror or
// outbound, 130 when the probe was interrupted, else 1 (with a warning that
// names the override when it could not tell).
const originOwns = (root: string) =>
  Effect.gen(function* () {
    const main = (yield* mainCheckout(root)) ?? root;
    const unknown = (why: string) =>
      warn(
        `could not tell whether Origin owns this repo (${why}); using gh. Set "${main}" = "origin" or "gh" under [git] in bercail config.toml.`,
      ).pipe(Effect.as(1));
    if (Option.isNone(yield* (yield* Which).find("origin"))) {
      return yield* unknown("origin is not on PATH");
    }
    // _git_backend_bounded 10: its group killed past ten seconds, 124.
    const ran = yield* (yield* Proc)
      .run("origin", ["repo", "view", "--json", "mirrorStatus"], {
        cwd: root,
        env: yield* childEnv,
        timeout: yield* boundMs,
        killGroup: true,
        boundChild: true,
        // A probe that SIGINT killed is 130, as Ctrl-C's.
        keepOutputOnSignal: true,
      })
      .pipe(
        Effect.catchTag("ProcTimeout", () => Effect.succeed({ exitCode: 124, stdout: "", stderr: "" })),
        Effect.orElseSucceed(() => ({ exitCode: 127, stdout: "", stderr: "" })),
      );
    if (ran.stderr !== "") {
      yield* Console.error(ran.stderr.replace(/\n$/, ""));
    }
    if (ran.exitCode === 130) {
      return 130;
    }
    if (ran.exitCode === 124) {
      return yield* unknown("origin repo view timed out");
    }
    if (ran.exitCode !== 0) {
      return yield* unknown("origin repo view failed");
    }
    // jq -r '.mirrorStatus // empty'
    const read = yield* jsonOf(ran.stdout);
    const status = isJsonObject(read) ? read.mirrorStatus : undefined;
    const text = status === undefined || status === null || status === false ? "" : jqRaw(status);
    if (text === "no-mirror" || text === "outbound") {
      return 0;
    }
    return text === "" ? yield* unknown("mirrorStatus missing") : 1;
  });

// git_backend: the repo's [git] entry, Graphite's tracking evidence, an origin
// hosted on Entire, an Origin remote that owns the repo, else gh. 130 when
// Ctrl-C stopped the Origin probe: no backend is guessed then.
export const gitBackend = (root: string) =>
  Effect.gen(function* () {
    const override = yield* backendOverride(root);
    if (override !== undefined) {
      return override;
    }
    if (yield* graphiteTracks(root)) {
      return "gt" as const;
    }
    if (entireRemote(yield* originUrl(root))) {
      return "entire" as const;
    }
    const url = yield* originUrl(root);
    if (url !== undefined && originRemote(url)) {
      const owns = yield* originOwns(root);
      if (owns === 0) {
        return "origin" as const;
      }
      if (owns === 130) {
        return 130 as const;
      }
    }
    return "gh" as const;
  });

// lib/desk-secret.sh's reading, for doctor and the policy: the file a repo's
// [desk_secrets."<repo>"] names, and why it cannot be a desk secret.
import { Effect, FileSystem, Option } from "effect";
import { Host, Proc, Which } from "./platform/capabilities.ts";
import type { TomlRecord } from "./platform/toml.ts";
import { childEnv } from "./git.ts";
import { physical, tilde } from "./repo.ts";

// A field as jq's @tsv writes it: \, tab and line breaks escaped.
const tsv = (field: string) => field.replaceAll(/[\\\t\n\r]/g, (c) => JSON.stringify(c).slice(1, -1));

// dirname(1) of an absolute path: the last name and the slashes around it go,
// where Node's keeps a doubled one.
const parent = (file: string) => file.replace(/\/+[^/]*\/*$/, "") || "/";

// stat -c %a: a file's permission bits in octal, private when they end in 00.
export const octal = (info: FileSystem.File.Info) => (info.mode & 0o7777).toString(8);
const closed = (info: FileSystem.File.Info) => octal(info).endsWith("00");

// Each op_service_account row, as desk_secret_file's `IFS=$'\t' read -r scope
// file` reads jq's @tsv: an empty field is no field. Neither ~ is expanded.
export const secretRows = (records: ReadonlyArray<TomlRecord>) =>
  records.flatMap((record) => {
    if (!("value" in record) || record.section.length !== 2 || record.section[0] !== "desk_secrets") {
      return [];
    }
    if (record.key !== "op_service_account" || typeof record.value !== "string") {
      return [];
    }
    const [scope = "", file = ""] = [tsv(record.section[1] ?? ""), tsv(record.value)].filter(Boolean);
    return [{ scope, file }];
  });

// desk_secret_file: the file of the first row whose repo is MAIN, ~ expanded.
export const deskSecretFile = (records: ReadonlyArray<TomlRecord>, home: string, main: string) =>
  Effect.gen(function* () {
    for (const row of secretRows(records)) {
      if ((yield* physical(tilde(home, row.scope))) === main) {
        return tilde(home, row.file);
      }
    }
    return undefined;
  });

// The guard needs this path even outside a checkout and even when unusable.
// Never echo a token pasted in place of a path.
export const searchAccount = Effect.fn(function* (home: string, path: string | undefined) {
  if (path === undefined) {
    return undefined;
  }
  const file = tilde(home, path);
  if (!file.startsWith("/")) {
    return { problem: "expected an absolute path or ~/path, not a token" };
  }
  return { file, problem: yield* secretProblem(file) };
});

// desk_secret_problem: why FILE cannot be a desk secret, the first reason
// that holds, or none. test -O is the effective user's, and a folder's mode
// its own, not the mode of what a link there names.
export const secretProblem = Effect.fn(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const host = yield* Host;
  const mine = (info: FileSystem.File.Info) => Option.getOrUndefined(info.uid) === host.uid;
  const dir = parent(file);
  if (!file.startsWith("/")) {
    return `${file} is not an absolute path`;
  }
  const info = yield* Effect.option(fs.lstat(file));
  if (Option.isNone(info)) {
    return `${file} does not exist`;
  }
  if (info.value.type !== "File") {
    return `${file} is not a regular file`;
  }
  if (!mine(info.value)) {
    return `${file} is not owned by you`;
  }
  if (!closed(info.value)) {
    return `${file} is readable by others; chmod 600 it`;
  }
  const owner = yield* Effect.option(fs.stat(dir));
  if (!Option.exists(owner, mine) || !Option.exists(yield* Effect.option(fs.lstat(dir)), closed)) {
    return `${dir} is open to others; chmod 700 it`;
  }
  const which = yield* Which;
  const git = Option.getOrUndefined(yield* which.find("git"));
  const checkout =
    git !== undefined &&
    (yield* (yield* Proc).run(git, ["-C", dir, "rev-parse"], { env: yield* childEnv }).pipe(
      Effect.map((result) => result.exitCode === 0),
      Effect.orElseSucceed(() => false),
    ));
  if (checkout) {
    return `${file} is inside a git checkout; move it outside every repo and worktree`;
  }
  if (!(info.value.size > 0)) {
    return `${file} is empty`;
  }
  if (file.endsWith(".cred") && Option.isNone(yield* which.find("systemd-creds"))) {
    return `${file} is a systemd credential and systemd-creds is not installed`;
  }
  return undefined;
});

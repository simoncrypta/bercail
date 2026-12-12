// lib/git-backend.sh's reading of a checkout, for the compiled bercail: its main
// checkout, its trunk, whether Entire captures it, and config.toml's path, as
// bash's git_backend_* functions give them.
import { posix } from "node:path";
import { Effect, FileSystem } from "effect";
import { Paths } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";
import { gitOk, gitOut } from "./git.ts";
import { isJsonObject, jsonOf } from "./json.ts";

// ~/ at the start of PATH is HOME, as bash expands it in config.toml's keys.
export const tilde = (home: string, path: string) => (path.startsWith("~/") ? `${home}/${path.slice(2)}` : path);

// _git_backend_realpath: a folder's physical path, anything else as written.
// bash's (cd PATH && pwd -P): cd drops a .. with the name before it, before any
// link is followed, and takes PATH as the kernel reads it only when that names
// no folder; pwd -P then follows the links.
export const physical = (path: string) =>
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
      return yield* fs.realPath((yield* folder(logical)) ? logical : path).pipe(Effect.orElseSucceed(() => path));
    });
  });

// _git_backend_config_file: BERCAIL_CONFIG, else config.toml under XDG_CONFIG_HOME.
export const configFile = Effect.gen(function* () {
  const { home } = yield* Paths;
  const xdg = (yield* variable("XDG_CONFIG_HOME")) ?? `${home}/.config`;
  return (yield* variable("BERCAIL_CONFIG")) ?? `${xdg}/bercail/config.toml`;
});

// git_backend_main: the first worktree git lists, made physical, or none when
// it is no folder. Config keys use this path.
export const mainCheckout = (root: string) =>
  Effect.gen(function* () {
    const listed = yield* gitOut(["-C", root, "worktree", "list", "--porcelain"], { quiet: true });
    const line = listed.out.split("\n").find((l) => l.startsWith("worktree "));
    const path = line?.slice("worktree ".length) ?? "";
    const fs = yield* FileSystem.FileSystem;
    const folder =
      path !== "" &&
      (yield* fs.stat(path).pipe(
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false),
      ));
    return folder ? yield* fs.realPath(path).pipe(Effect.orElseSucceed(() => undefined)) : undefined;
  });

// git_backend_trunk: origin/HEAD, else init.defaultBranch when it is a branch, master, main.
export const trunk = (root: string) =>
  Effect.gen(function* () {
    const head = yield* gitOut(["-C", root, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], { quiet: true });
    if (head.out.startsWith("refs/remotes/origin/")) {
      return head.out.slice("refs/remotes/origin/".length);
    }
    const name = (yield* gitOut(["-C", root, "config", "--get", "init.defaultBranch"], { quiet: true })).out;
    if (name !== "" && (yield* gitOk(["-C", root, "show-ref", "--verify", "--quiet", `refs/heads/${name}`]))) {
      return name;
    }
    return (yield* gitOk(["-C", root, "show-ref", "--verify", "--quiet", "refs/heads/master"])) ? "master" : "main";
  });

// The JSON in FILE, or none when it is no file or no JSON.
const readJsonFile = (path: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(path)).pipe(
    Effect.flatMap((text) => jsonOf(text).pipe(Effect.map((value) => ({ ok: value !== undefined, value })))),
    Effect.orElseSucceed(() => ({ ok: false, value: undefined })),
  );

// git_backend_entire_capture: Entire's settings.json is there, and enabled is
// not false. settings.local.json's enabled, when it says either, has the last
// word. Settings it cannot read are off.
export const entireCapture = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = (path: string) =>
      fs.stat(path).pipe(
        Effect.map((info) => info.type === "File"),
        Effect.orElseSucceed(() => false),
      );
    const [own, local] = [`${root}/.entire/settings.json`, `${root}/.entire/settings.local.json`];
    if (!(yield* file(own))) {
      return false;
    }
    if (yield* file(local)) {
      const read = yield* readJsonFile(local);
      // jq's .enabled | select(type == "boolean").
      if (isJsonObject(read.value) && typeof read.value.enabled === "boolean") {
        return read.value.enabled;
      }
    }
    const read = yield* readJsonFile(own);
    // jq's .enabled != false: null has none, any other kind of value is an error.
    return read.ok && (read.value === null || (isJsonObject(read.value) && read.value.enabled !== false));
  });

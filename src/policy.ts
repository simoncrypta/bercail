// The effective git and release policy of a checkout: the repo's
// .bercail/policy.toml, the person's [policy."<main checkout>"] in config.toml,
// and trust by sha256, without the brief and prompt texts. A value that lets
// agents do more than the default (looser) counts from the repo's file only
// once the person trusts that exact file: the guard relies on it.
import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { Effect, FileSystem } from "effect";
import { entryAt, readJson } from "./files.ts";
import { deskSecretFile, secretProblem } from "./deskSecret.ts";
import { git, gitOut } from "./git.ts";
import { Paths } from "./platform/capabilities.ts";
import { isJsonObject, jsonOf } from "./json.ts";
import { json } from "./platform/config.ts";
import { variable } from "./platform/env.ts";
import type { TomlRecord, TomlValue } from "./platform/toml.ts";
import { records as tomlRecords } from "./platform/toml.ts";
import { configFile, entireCapture, isFile, mainCheckoutPaths, physical, readTrunk, tilde } from "./repo.ts";

export const POLICY_FILE = ".bercail/policy.toml";

export type PolicyValue = TomlValue;

// By default the guard asks before a push and agents cannot release. Local commits
// warn without asking, so there is no commit key. Repos name their high-stakes paths.
// diff_budget: lines added and removed before /validate warns (200 to 400 in a sitting).
// review_budget: lines awaiting review before Shep warns at a new desk (about two hours).
// merge_reversible lets Shep default a merge or land question after timeout (docs/shep.md).
// rebase_keeps_pick preserves a commit, merge or land choice after a clean rebase
// onto a new trunk with the patch unchanged (docs/config.md).
// required_ci names workflows whose push runs gate a landing from one pick.
// shep_may_run allows cleanup, land ref delete, trail link or trail merge without
// a guard card. Links and merges still require a private repo (docs/shep.md).
// production_scripts lists checkout-relative scripts that change production or read
// its secrets. The guard asks before running them even without policy trust.
export const POLICY_DEFAULTS = {
  push: "ask",
  integrate: "",
  pr_draft: false,
  release: "",
  agent_may_release: false,
  merge_reversible: false,
  rebase_keeps_pick: false,
  rules: "",
  pr_template: "",
  provenance: "line",
  review: "by-stakes",
  high_stakes: [],
  diff_budget: 400,
  review_budget: 1000,
  required_ci: [],
  shep_may_run: [],
  production_scripts: [],
} satisfies Readonly<Record<string, PolicyValue>>;

// Each key's default, by name.
export const DEFAULTS: ReadonlyMap<string, PolicyValue> = new Map(Object.entries(POLICY_DEFAULTS));

// jq's test(): ^ is the start of the text, and $ its end or the line break that ends it.
const OUTSIDE = /^\/|(^|\/)\.\.(\/|\n?$)/;
const OUTSIDE_OR_PATHSPEC = /^[/:]|(^|\/)\.\.(\/|\n?$)/;
const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml\n?$/;

const isString = (v: PolicyValue): v is string => typeof v === "string";
const unique = (v: ReadonlyArray<TomlValue>) => new Set(v.map(json)).size === v.length;

// Oniguruma's \s, which jq's regexes use: not JavaScript's, which takes U+FEFF and leaves U+0085.
export const WS = String.raw`\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000`;
// jq's sub("^\\s+"; "") | sub("\\s+$"; "").
export const trim = (s: string) => s.replace(new RegExp(`^[${WS}]+`), "").replace(new RegExp(`[${WS}]+$`), "");

// high_stakes as a string: one glob a line, without blanks or comments.
const globs = (v: PolicyValue): PolicyValue =>
  isString(v)
    ? v
        .split("\n")
        .map(trim)
        .filter((line) => line !== "" && !line.startsWith("#"))
    : v;

// Whether V is allowed for K, or undefined for a key it does not know.
const allowed = (k: string, v: PolicyValue): boolean | undefined => {
  switch (k) {
    case "push":
      return v === "ask" || v === "branch" || v === "main";
    case "integrate":
      return v === "pr" || v === "direct";
    case "pr_draft":
    case "agent_may_release":
    case "merge_reversible":
    case "rebase_keeps_pick":
      return typeof v === "boolean";
    case "release":
    case "rules":
      return isString(v);
    case "provenance":
      return v === "line" || v === "trailer" || v === "none";
    case "pr_template":
      return isString(v) && !OUTSIDE.test(v);
    case "review":
      return v === "always" || v === "by-stakes" || v === "none";
    case "high_stakes":
      return typeof v === "object" && v.every((g) => isString(g) && g.length > 0 && !OUTSIDE_OR_PATHSPEC.test(g));
    case "diff_budget":
    case "review_budget":
      return typeof v === "bigint" ? v >= 1n : typeof v === "number" && v >= 1 && Number.isInteger(v);
    case "required_ci":
      return typeof v === "object" && unique(v) && v.every((f) => isString(f) && WORKFLOW.test(f));
    case "shep_may_run":
      return (
        typeof v === "object" &&
        unique(v) &&
        v.every((w) => w === "cleanup" || w === "land ref delete" || w === "trail link" || w === "trail merge")
      );
    case "production_scripts":
      return typeof v === "object" && v.every((s) => isString(s) && s.length > 0 && !OUTSIDE.test(s));
    default:
      return undefined;
  }
};

// The known keys among RECORDS as one object, a later line
// winning, and a warning naming WHERE for each unknown key, bad value, and
// line the reader could not take: unreadable lines, then raw values, then the rest.
export const policyObject = (records: ReadonlyArray<TomlRecord>, where: string) => {
  const object: Record<string, PolicyValue> = {};
  const rows: Array<{ key: string; value: PolicyValue; ok: boolean | undefined }> = [];
  for (const record of records) {
    if ("value" in record) {
      const value = record.key === "high_stakes" ? globs(record.value) : record.value;
      rows.push({ key: record.key, value, ok: allowed(record.key, value) });
    }
  }
  for (const row of rows) {
    if (row.ok === true) {
      object[row.key] = row.value;
    }
  }
  const warnings = [
    ...records.flatMap((r) => ("error" in r ? [`bercail policy: ${where} line ${r.line}: ${r.error}`] : [])),
    ...records.flatMap((r) =>
      "raw" in r
        ? [`bercail policy: ${where} line ${r.line}: ${r.key} = ${r.raw}: use a quoted string, true, or false`]
        : [],
    ),
    ...rows.flatMap((row) =>
      row.ok === true
        ? []
        : [
            `bercail policy: ${where}: ${row.ok === undefined ? `unknown key ${row.key}` : `${row.key} = ${json(row.value)} is not allowed`}, ignored`,
          ],
    ),
  ];
  return { object, warnings };
};

// looser(): whether V, from the repo's file, lets agents do more than the
// default. Untrusted, such a value falls back to the default.
export const looser = (k: string, v: PolicyValue): boolean => {
  switch (k) {
    case "push":
      return v !== "ask";
    case "agent_may_release":
    case "merge_reversible":
    case "rebase_keeps_pick":
      return v === true;
    case "review":
      return v === "none";
    case "diff_budget":
    case "review_budget": {
      const d = DEFAULTS.get(k);
      return (
        (typeof v === "number" || typeof v === "bigint") && (typeof d === "number" || typeof d === "bigint") && v > d
      );
    }
    case "required_ci":
    case "shep_may_run":
      return !Array.isArray(v) || v.length > 0;
    default:
      return false;
  }
};

// A regular file (links followed), including a failed read so show can name it.
export const regularText = (path: string) =>
  Effect.gen(function* () {
    if (!(yield* isFile(path))) {
      return undefined;
    }
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.readFile(path).pipe(
      Effect.match({
        onSuccess: (bytes) => ({ bytes }),
        onFailure: (error) => ({
          error: error.reason._tag === "PermissionDenied" ? "Permission denied" : error.message,
        }),
      }),
    );
  });

const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);

const inPolicy = (r: TomlRecord) => r.section?.length === 2 && r.section[0] === "policy";

// The keys the person set for MAIN under [policy."<path>"], a
// path whose ~ expanded and folder made physical is MAIN.
const policyLocal = (main: string, config: string, records: ReadonlyArray<TomlRecord> | undefined) =>
  Effect.gen(function* () {
    if (records === undefined) {
      return { object: {}, warnings: [] };
    }
    const { home } = yield* Paths;
    // The lines of each name, as written, once each, as jq -r gave them.
    const names = new Set(records.filter(inPolicy).flatMap((r) => (r.section?.[1] ?? "").split("\n")));
    const scopes: Array<string> = [];
    for (const name of names) {
      if ((yield* physical(tilde(home, name))) === main) {
        scopes.push(name);
      }
    }
    if (scopes.length === 0) {
      return { object: {}, warnings: [] };
    }
    const mine = records.filter((r) => inPolicy(r) && scopes.includes(r.section?.[1] ?? ""));
    return policyObject(mine, `${config} [policy."${main}"]`);
  });

// Entire's user settings are in ENTIRE_CONFIG_DIR, else under HOME even with
// XDG_CONFIG_HOME set. Either file counts: a push may run without this variable.
// Any repo's own entry there counts too, as it outlasts global enable. The guard
// assumes capture rather than guessing which repos, folders and orgs they cover.
const set = (value: unknown) => value !== undefined && value !== false;
const globalEntireCapture = Effect.gen(function* () {
  const moved = yield* variable("ENTIRE_CONFIG_DIR");
  if (moved && !isAbsolute(moved)) {
    return true;
  }
  for (const dir of [`${(yield* Paths).home}/.config/entire`, ...(moved ? [moved] : [])]) {
    const path = `${dir}/settings.json`;
    if (!(yield* entryAt(path))) {
      continue;
    }
    if (!(yield* isFile(path))) {
      return true;
    }
    const settings = yield* readJson(path);
    if (!isJsonObject(settings) || set(settings.global_enable)) {
      return true;
    }
    const repos = settings.repos ?? {};
    if (!isJsonObject(repos) || Object.values(repos).some((repo) => !isJsonObject(repo) || set(repo.enabled))) {
      return true;
    }
  }
  return false;
}).pipe(Effect.orElseSucceed(() => true));

export interface PolicyJson {
  readonly repo: string;
  readonly root: string;
  readonly file: string;
  readonly sha256: string;
  readonly trusted: boolean;
  readonly entire: boolean;
  readonly desk_secret: { readonly file: string; readonly problem: string } | null;
  readonly policy: Readonly<Record<string, PolicyValue>>;
  readonly sources: Readonly<Record<string, string>>;
  readonly untrusted: ReadonlyArray<string>;
}

export type PolicyRead =
  | { readonly error: string }
  | { readonly json: PolicyJson; readonly warnings: ReadonlyArray<string> };

export const policyHash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export const policyTrustFile = Effect.gen(function* () {
  const state = (yield* variable("XDG_STATE_HOME")) ?? `${(yield* Paths).home}/.local/state`;
  return `${state}/bercail/policy-trust.json`;
});

// Preview stops with jq's status on a bad trust file. Other readers grant no trust.
export const policyTrust = (main: string) =>
  Effect.gen(function* () {
    const trust = yield* regularText(yield* policyTrustFile);
    if (!trust) {
      return { entry: undefined };
    }
    if ("error" in trust) {
      return { code: 2 };
    }
    const text = decode(trust.bytes);
    const all = yield* jsonOf(text);
    if (all === null || (all === undefined && /^\uFEFF?[ \n\r\t]*$/.test(text))) {
      return { entry: undefined };
    }
    if (!isJsonObject(all)) {
      return { code: 5 };
    }
    const entry = all[main] ?? undefined;
    return entry === undefined || isJsonObject(entry) ? { entry } : { code: 5 };
  });

export const policyCheckout = (dir: string, mode?: "show" | "preview" | "untrust" | "trust" | "init") =>
  Effect.gen(function* () {
    // Node replaces invalid bytes in argv and Git output with U+FFFD, possibly naming another checkout.
    const ambiguous = (path: string) => mode !== undefined && path.includes("\uFFFD");
    const badPath = { error: "bercail policy: ambiguous checkout path; use a UTF-8 name without U+FFFD" };
    if (ambiguous(dir)) {
      return badPath;
    }
    const top = yield* git(["-C", dir, "rev-parse", "--show-toplevel"], { quiet: true });
    const named = top.stdout.replaceAll("\0", "").replace(/\n+$/, "");
    if (ambiguous(named)) {
      return badPath;
    }
    if (top.exitCode !== 0) {
      return { error: `bercail policy: ${dir} is not a git checkout` };
    }
    // Where a line break was cut from a name, what is left can be another repo: grant it nothing.
    const brokenName = { error: "bercail policy: ambiguous checkout path; use a name without line breaks" };
    if (mode === "trust" && top.stdout.endsWith("\n\n")) {
      return brokenName;
    }
    const root = yield* physical(named);
    if (mode === "init") {
      if (ambiguous(root)) {
        return badPath;
      }
      // Reject a trailing newline in the checkout name, not Git's final newline.
      if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(top.stdout.replace(/\n$/, "") + root)) {
        return { error: "bercail policy: repo path must not contain control characters" };
      }
    }
    const unknownMain = { error: `bercail policy: cannot determine the main checkout for ${root}` };
    const checkout = yield* mainCheckoutPaths(root, mode === "show" || mode === "init");
    if (mode === "init") {
      if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(checkout.listed + (checkout.main ?? ""))) {
        return { error: "bercail policy: main checkout path must not contain control characters" };
      }
      if (!checkout.main) {
        return { error: `bercail policy: cannot resolve main checkout for ${root}` };
      }
    }
    if (mode === "show" && !checkout.listed) {
      return unknownMain;
    }
    const main = checkout.main ?? root;
    if (ambiguous(checkout.listed) || ambiguous(main)) {
      return badPath;
    }
    if (mode === "trust") {
      // The key is the one untrust finds. The whole name only says whether to use it.
      const whole = yield* mainCheckoutPaths(root, true);
      if (/\n/.test(whole.listed + main)) {
        return brokenName;
      }
      if (!whole.listed || whole.main !== checkout.main) {
        return unknownMain;
      }
    }
    return { root, main, worktrees: checkout.worktrees };
  });

// An unchanged older desk uses the current grant's bytes, never a grant for the old file.
const trunkPolicy = (root: string, main: string, desk: Uint8Array, grant: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = `${main}/${POLICY_FILE}`;
    const path = `${root}/${POLICY_FILE}`;
    if ((yield* fs.realPath(file)) !== resolve(file) || (yield* fs.realPath(path)) !== resolve(path)) {
      return undefined;
    }
    const current = yield* regularText(file);
    if (!current || !("bytes" in current) || policyHash(current.bytes) !== grant) {
      return undefined;
    }
    const { name, readable } = yield* readTrunk(main);
    if (!readable) {
      return undefined;
    }
    const out = (args: Array<string>, stdin?: Uint8Array) =>
      gitOut(args, { cwd: root, quiet: true, stdin }).pipe(Effect.map((r) => (r.ok ? r.out : undefined)));
    const tip = yield* out(["show-ref", "--verify", "--hash", `refs/heads/${name}`]);
    const head = yield* out(["rev-parse", "--verify", "HEAD"]);
    if (!tip || !head) {
      return undefined;
    }
    const base = yield* out(["merge-base", "--all", head, tip]);
    if (!base || base.includes("\n")) {
      return undefined;
    }
    // Compare raw bytes and modes: a clean filter or an index flag could hide a desk edit from diff.
    const blob = (bytes: Uint8Array) => out(["hash-object", "--no-filters", "--stdin"], bytes);
    const tree = (rev: string) => out(["ls-tree", rev, "--", POLICY_FILE]);
    const trunkBlob = yield* blob(current.bytes);
    const deskBlob = yield* blob(desk);
    if (!trunkBlob || !deskBlob) {
      return undefined;
    }
    const mode = (yield* fs.stat(path)).mode & 0o100 ? "100755" : "100644";
    const expected = `${mode} blob ${deskBlob}\t${POLICY_FILE}`;
    if (
      (yield* tree(base)) !== expected ||
      (yield* tree(head)) !== expected ||
      (yield* out(["ls-files", "--stage", "--", POLICY_FILE])) !== `${mode} ${deskBlob} 0\t${POLICY_FILE}`
    ) {
      return undefined;
    }
    const committed = yield* tree(tip);
    const entry = `blob ${trunkBlob}\t${POLICY_FILE}`;
    return committed === `100644 ${entry}` || committed === `100755 ${entry}`
      ? { file, bytes: current.bytes }
      : undefined;
  }).pipe(Effect.orElseSucceed(() => undefined));

// Only show reports unreadable files: Land and Shep use warnings and file presence as decisions.
export const policyJson = (dir: string, mode?: "show") =>
  Effect.gen(function* () {
    const checkout = yield* policyCheckout(dir, mode);
    if ("error" in checkout) {
      return checkout;
    }
    const { root, main } = checkout;
    const warnings: Array<string> = [];
    const path = `${root}/${POLICY_FILE}`;
    const policyFile = yield* regularText(path);
    let file = "";
    let hash = "";
    let trusted = false;
    let repo: Record<string, PolicyValue> = {};
    if (mode === "show" && policyFile && "error" in policyFile) {
      file = path;
      warnings.push(`bercail policy: ${path}: ${policyFile.error}`);
    } else if (policyFile && "bytes" in policyFile) {
      file = path;
      let { bytes } = policyFile;
      hash = policyHash(bytes);
      const { entry } = yield* policyTrust(main);
      const grant = entry?.sha256;
      if (root !== main && typeof grant === "string" && grant !== hash) {
        const current = yield* trunkPolicy(root, main, bytes, grant);
        if (current) {
          file = current.file;
          bytes = current.bytes;
          hash = grant;
        }
      }
      trusted = grant === hash;
      const read = policyObject(
        tomlRecords(decode(bytes)).filter((r) => r.section === null || r.section.length === 0),
        file,
      );
      repo = read.object;
      warnings.push(...read.warnings);
    }
    const config = yield* configFile;
    const localFile = yield* regularText(config);
    if (mode === "show" && localFile && "error" in localFile) {
      warnings.push(`bercail policy: ${config}: ${localFile.error}`);
    }
    const configRecords = localFile && "bytes" in localFile ? tomlRecords(decode(localFile.bytes)) : undefined;
    const local = yield* policyLocal(main, config, configRecords);
    warnings.push(...local.warnings);
    // A push from any worktree can publish the others' shadow branches.
    let entire = (yield* entireCapture(root)) || (yield* globalEntireCapture);
    for (const path of checkout.worktrees) {
      if (entire) {
        break;
      }
      // Assume capture if Node could not decode another worktree's name.
      entire = path.includes("\uFFFD") || (path !== root && (yield* entireCapture(path)));
    }
    const secretFile =
      configRecords === undefined ? undefined : yield* deskSecretFile(configRecords, (yield* Paths).home, main);
    const secret =
      secretFile === undefined || (mode === "show" && secretFile === "")
        ? null
        : { file: secretFile, problem: (yield* secretProblem(secretFile)) ?? "" };
    const policy: Record<string, PolicyValue> = {};
    const sources: Record<string, string> = {};
    const untrusted: Array<string> = [];
    for (const [k, fallback] of Object.entries(POLICY_DEFAULTS)) {
      const own = local.object[k];
      const theirs = repo[k];
      if (own !== undefined) {
        policy[k] = own;
        sources[k] = "local";
      } else if (theirs !== undefined && looser(k, theirs) && !trusted) {
        policy[k] = fallback;
        sources[k] = `default: the repo says ${typeof theirs === "string" ? theirs : json(theirs)}, not trusted`;
        untrusted.push(k);
      } else if (theirs !== undefined) {
        policy[k] = theirs;
        sources[k] = "repo";
      } else {
        policy[k] = fallback;
        sources[k] = "default";
      }
    }
    const result: PolicyJson = {
      repo: main,
      root,
      file,
      sha256: hash,
      trusted,
      entire,
      desk_secret: secret,
      policy,
      sources,
      untrusted,
    };
    const read: PolicyRead = { json: result, warnings };
    return read;
  });

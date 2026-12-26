// bercail doctor, section by section: whole on Linux and macOS, a client install
// too, and through config.toml on Windows.
import { isUtf8 } from "node:buffer";
import { Cause, Console, Effect, FileSystem, Option, Runtime, Schema, Stdio, Stream } from "effect";
import { Command } from "effect/cli";
import deps from "../../lib/deps.json" with { type: "json" };
import manifest from "../../manifest.json" with { type: "json" };
import type { ProcOptions } from "../platform/capabilities.ts";
import { Env, Host, Hyprland, Paths, Proc, Processes, ShellProfile, Which } from "../platform/capabilities.ts";
import { configValue, json, problems, text, UserConfig } from "../platform/config.ts";
import { variable } from "../platform/env.ts";
import { records as tomlRecords } from "../platform/toml.ts";
import {
  exists,
  firstLineSha,
  installedState,
  installSource,
  readsAs,
  shippedBytes,
  sourceTree,
} from "../platform/posix/installSource.ts";
import type { Catalog, Provider } from "../bstack.ts";
import { BRIDGE, catalog, known, newest as newestOf, providers, releases, shepModel, variant } from "../bstack.ts";
import { octal, searchAccount, secretProblem, secretRows } from "../deskSecret.ts";
import { HERDR_RESUME_MIN } from "../herdr.ts";
import { at, compact } from "../json.ts";
import { entireCapture, physical, tilde } from "../repo.ts";
import { routineLoopStatus } from "../routineList.ts";
import { routineEntries } from "../routines.ts";
import { bounded, runtimeOfInstall } from "../runtime.ts";
import { skillIds, skillLink } from "../skills.ts";
import { todoState } from "../todo.ts";
import { atLeast, versionIn, XYZ } from "../versions.ts";

// Exit 1 with what doctor printed and nothing more.
class DoctorFailed extends Schema.TaggedError<DoctorFailed>()("DoctorFailed", {}) {
  readonly [Runtime.errorReported] = false;
}

const MARKER = "# >>> bercail";

// lib/config.sh's HERDR_APP_MOD_FILES, in its order, under the Herdr app's
// home. tests/doctor_compiled.test.ts fails when the two lists differ.
const HERDR_APP_MOD_FILES = [
  "mods/bercail-desk/main.js",
  "mods/bercail-desk/mod.json",
  "mods/bercail-shep/main.js",
  "mods/bercail-shep/mod.json",
  "mods/bercail-spaces/main.js",
  "mods/bercail-spaces/mod.json",
  "mods/bercail-spaces/LICENSE-APACHE",
  "mods/bercail-agents/main.js",
  "mods/bercail-agents/mod.json",
  "mods/bercail-agents/LICENSE-APACHE",
  "mods/bercail-review/main.js",
  "mods/bercail-review/mod.json",
  "mods/bercail-pane/main.js",
  "mods/bercail-pane/mod.json",
  "mods/bercail-pane/follow.js",
  "mods/bercail-pane/LICENSE",
  "mods/bercail-pane/LICENSE-APACHE",
];

// lib/config.sh's _herdr_app_keys_conflicts, with bercail's keys.json on
// stdin and the person's slurped: each of their JSON values on its own, an
// error ending only that value's lines, as when jq reads it as its input.
const KEY_CONFLICTS = `.[0] as $ours | $live[] | try (
  ($ours[$s] // {}) as $new | (.[$s] // {}) as $mine | (.terminal // {}) as $term
  | $new | to_entries[] | .key as $k | .value as $v
  | if ($term | has($k)) then "key \\($k): the terminal section binds it to \\($term[$k]) (bercail: \\($v))"
    elif ($mine | has($k) | not) then "key \\($k): not in \\($s) (bercail: \\($v))"
    elif $mine[$k] != $v then "key \\($k): yours is \\($mine[$k]) (bercail: \\($v))"
    else empty end) catch empty`;

// Pi's app.* keys by default on Linux and macOS (Pi 1.6.0, docs/keybindings.md).
export const PI_APP_KEYS = `{"app.interrupt":"escape","app.clear":"ctrl+c","app.exit":"ctrl+d","app.suspend":"ctrl+z",
"app.editor.external":"ctrl+g","app.clipboard.pasteImage":"ctrl+v","app.session.togglePath":"ctrl+p",
"app.session.toggleSort":"ctrl+s","app.session.toggleNamedFilter":"ctrl+n","app.session.rename":"ctrl+r",
"app.session.delete":"ctrl+d","app.session.deleteNoninvasive":"ctrl+backspace","app.model.select":"ctrl+l",
"app.model.cycleForward":"ctrl+p","app.model.cycleBackward":"shift+ctrl+p","app.models.save":"ctrl+s",
"app.thinking.cycle":"shift+tab","app.thinking.save":"ctrl+s","app.thinking.toggle":"ctrl+t",
"app.tools.expand":"ctrl+o","app.message.copy":"ctrl+x","app.message.followUp":"alt+enter",
"app.message.dequeue":"alt+up","app.tree.foldOrUp":["ctrl+left","alt+left"],
"app.tree.unfoldOrDown":["ctrl+right","alt+right"],"app.tree.editLabel":"shift+l",
"app.tree.toggleLabelTimestamp":"shift+t","app.tree.filter.default":"ctrl+d","app.tree.filter.noTools":"ctrl+t",
"app.tree.filter.userOnly":"ctrl+u","app.tree.filter.labeledOnly":"ctrl+l","app.tree.filter.all":"ctrl+a",
"app.tree.filter.cycleForward":"ctrl+o","app.tree.filter.cycleBackward":"shift+ctrl+o","app.models.enableAll":"ctrl+a",
"app.models.clearAll":"ctrl+x","app.models.toggleProvider":"ctrl+p","app.models.reorderUp":"alt+up",
"app.models.reorderDown":"alt+down"}`;

// Each Pi app.* key the bercail layout takes before Pi sees it. Herdr writes
// ctrl-shift-p, Pi shift+ctrl+p; a key the terminal section hands to the program
// reaches Pi. The person's Pi keys are the first
// input and each JSON value of Herdr's keys.json after it on its own, an error
// ending only that value's lines, as when jq reads it as its input.
const PI_KEYS_SHADOWED = String.raw`
  def norm(sep): ascii_downcase | split(sep)
    | (.[:-1] | map(select(. != "")) | sort)
      + [if .[-1] == "" then sep else .[-1] end | {esc: "escape", return: "enter"}[.] // .]
    | join("+");
  def bound: if type == "object" then to_entries | map(.key |= norm("-")) | from_entries else {} end;
  input as $mine | inputs | try (
  (.terminal | bound | with_entries(select(.value == "terminal"))) as $pass
  | (.[$s] | bound | with_entries(.key as $k | select(.value != "terminal" and ($pass | has($k) | not)))) as $layout
  | (.[$s] // {} | if type == "object" then with_entries(.value = .key) | to_entries | map({key: (.key | norm("-")), value: .value}) | from_entries else {} end) as $herdr
  | ($def + $mine) | to_entries[] | select(.key | startswith("app."))
  | .key as $a | .value | (if type == "string" then [.] elif type == "array" then map(strings) else [] end)[]
  | norm("+") as $k | select($layout | has($k))
  | "Pi \($a) (\($k)): the bercail layout takes \($herdr[$k]) for \($layout[$k] | tostring); bind it to another key in \($file)") catch empty`;

// dep_min: the minimum lib/deps.json sets for a tool.
export const minimum = (name: string) => deps.find((dep) => dep.name === name)?.min ?? "";

const EMPHASIS = "extensions/pi-emphasis/index.ts";
// bstack's rendered and generated files, in report order.
// tests/doctor_compiled.test.ts fails when a deploy installs others.
export const bstackProfileFiles = [
  "instructions.md",
  "agents/bstack-builder.md",
  "agents/bstack-judge.md",
  "agents/bstack-autopilot.md",
  "agents/bstack-headless.md",
  "agents/bstack-pr-review.md",
  "agents/bstack-web-reader.md",
  "prompts/validate.md",
  "prompts/handoff.md",
  "prompts/autopilot.md",
  "prompts/how.md",
  "prompts/why.md",
  "prompts/unslop.md",
  "prompts/pr-review.md",
  "prompts/bstack-setup.md",
  "prompts/statechart.md",
  "extensions/fallback.ts",
  "extensions/model-pin.ts",
  "extensions/provider-error.ts",
  "extensions/exa.ts",
  "extensions/web-search.ts",
  "extensions/guard.ts",
  "guard-ask.ts",
  "web-holder.ts",
  "extensions/siblings.ts",
  "extensions/actor.ts",
  "extensions/review.ts",
  EMPHASIS,
  "extensions/web-fetch.ts",
  "extensions/web-reader.ts",
  "extensions/mdream/dist/index.mjs",
  "extensions/mdream/dist/plugins.mjs",
  "extensions/mdream/dist/_chunks/const.mjs",
  "extensions/mdream/dist/_chunks/markdown-processor.mjs",
  "extensions/mdream/dist/_chunks/parse.mjs",
  "extensions/mdream/dist/_chunks/plugin.mjs",
  "extensions/mdream/dist/_chunks/src.mjs",
  "extensions/mdream/dist/_chunks/tag-overrides.mjs",
  "extensions/mdream/dist/_chunks/tailwind.mjs",
  "extensions/mdream/dist/_chunks/url.mjs",
  "models",
  "lead.json",
  "review.json",
  "web-reader.json",
  "roles.json",
] as const;

// The providers the fallback found dead (fallback.ts writes the log): the last record per provider of the last day.
const DEAD = String.raw`[inputs | fromjson? | objects | select(((.at // "") | sub("\\.[0-9]+Z$"; "Z") | try fromdateiso8601 catch 0) > now - 86400)]
    | group_by(.provider) | map(last) | .[] | [.provider, .at, .model, .reason] | @tsv`;
// The guard's log: the last week's warnings, refusals and most frequent reason.
const GUARD_WEEK = String.raw`[inputs | fromjson? | objects | select(((.at // "") | sub("\\.[0-9]+Z$"; "Z") | try fromdateiso8601 catch 0) > now - 604800)]
    | ([.[] | .reasons // [] | .[] | strings] | group_by(.) | max_by(length) // []) as $top
    | [([.[] | select(.kind == "warning")] | length), ([.[] | select(.kind == "refusal")] | length),
       ($top | length), ($top[0] // "" | .[0:120])] | @tsv`;
// What counts for no log or a failed jq.
const GUARD_ZERO = "0\t0\t0\t\n";
// _bstack_resolved_text's families, in its order.
const FAMILIES = ["claude", "fable", "gpt"] as const;
type Family = (typeof FAMILIES)[number];
const isFamily = (spec: string): spec is Family => FAMILIES.some((family) => family === spec);
const LOGIN = { claude: "claude auth login", gpt: "/login openai (inside pi)" };
// _bstack_pi_connected_ids's verdict on pi auth check --json.
const PI_READY = '.status == "ready"';

// The vendored pi-emphasis commit lib/deps.json knows, as jq's .known[0:12].
const EMPHASIS_REV = (deps.find((dep) => dep.name === "pi-emphasis")?.known ?? "").slice(0, 12);

// _bstack_pi_bridge_present's jq -e on Pi's user settings: settings that are
// not an object are left to Pi.
const BRIDGE_SETTINGS = 'type != "object" or any(.packages[]?; (.source? // .) == $pin)';

// API-key auth and the bridge's dummy key do not count as a subscription.
const CLAUDE_READY = '.loggedIn == true and (.authMethod == "claude.ai" or .authMethod == "oauth_token")';
// A lossy profile path could select someone else's login; the spawner also drops an own __proto__.
const ambiguousEnv = (env: Readonly<Record<string, string>>) =>
  Object.entries(env).some(([key, value]) => key === "__proto__" || key.includes("\uFFFD") || value.includes("\uFFFD"));

// parse_version: the first x.y.z word, a leading v dropped.
const parseVersion = (output: string) =>
  output
    .split(/\s+/)
    .map((word) => word.replace(/^v/, ""))
    .find((word) => /^\d+\.\d+\.\d+$/.test(word));

// lib/todo/*.sh, the backends `bercail todo` has, as _todo_backends lists
// them. tests/doctor_compiled.test.ts fails when the two lists differ.
const TODO_BACKENDS = ["basecamp", "fizzy"];
// _todo_basecamp's envelope, its error, and the line for a list that answers.
const TODO_ENVELOPE = 'type == "object" and .ok != false and has("data")';
const TODO_ERROR = ".error.message? // .error? // .message? // .summary? // empty | strings";
const TODO_LIST = String.raw`.data | "ok\tlogged in; to-do list \"\(.title // .name // $l)\" in \(.bucket.name // "its project")"`;
// _todo_fizzy's error, and the line for a board that answers.
const TODO_FIZZY_ERROR = '[.error.message? // .error?, .hint?] | map(strings | select(. != "")) | join(". ")';
const TODO_BOARD = String.raw`.data | "ok\tlogged in; board \"\(.name // $b)\""`;
// Seconds one target's check gets, all its calls together.
const TODO_WAIT = 15;

// The git hooks `entire configure` writes, in report order.
const ENTIRE_HOOKS = ["prepare-commit-msg", "commit-msg", "post-commit", "post-rewrite", "pre-push"];
// pi_project_trust's closest saved decision for the folder $d.
const PI_TRUST = `[to_entries[] | select(.value | type == "boolean")
  | .key |= sub("/+$"; "") | select(.key as $k | ($d + "/") | startswith($k + "/"))]
  | max_by(.key | length) // empty | .value`;
// _git_backend_bounded 10: past it the program's group is killed, and it failed.
const BOUNDED = { timeout: 10_000, killGroup: true };
// grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1 on a version banner.
const firstVersion = (banner: string) => /[0-9]+\.[0-9]+\.[0-9]+/.exec(banner)?.[0] ?? "";
// A URL on github.com itself, its owner/repo with
// .git dropped; none for any other URL, a path with github.com in it too.
const githubSlug = (url: string) =>
  /^([a-z+]+:\/\/([^@/]+@)?|[^@/:]+@)?github\.com[:/]([^/]+\/[^/]+)$/.exec(url)?.[3]?.replace(/\.git$/, "") ?? "";

// lib/scratch.sh's SCRATCH_TMP_DAYS: how old an entry of yours a sweep of the temp dir takes.
const SCRATCH_TMP_DAYS = 2;
// A df number, decimal and wrapped to 64 bits as Bash's $((10#N)) takes it.
const decimal = (n = "0") => BigInt.asIntN(64, BigInt(n));

// A program's bytes as Proc reads them, and as UTF-8 text with a leading BOM kept.
const BYTES = { stdoutEncoding: "latin1", stderrEncoding: "latin1", keepOutputOnSignal: true } as const;
const utf8 = (bytes: string) => Buffer.from(bytes, "latin1").toString();
// $(...) on a program's bytes: NULs and the last line breaks dropped.
const captured = (stdout: string) => stdout.replaceAll("\0", "").replace(/\n+$/, "");
// A todo CLI's latin1 stdout as $(...) keeps it, a newline after, for jq's stdin.
const heard = (stdout: string) => Buffer.from(`${captured(stdout)}\n`, "latin1");

// _desk_pi_version_unfit: why a Pi whose --version exited OK or not and
// printed OUT cannot run a desk's lead, or nothing.
export const piVersionUnfit = (ok: boolean, out: string) => {
  const min = minimum("pi");
  const version = versionIn(out);
  return !ok
    ? "fails on --version"
    : version === undefined
      ? "gives no version for --version"
      : atLeast(version, min)
        ? undefined
        : `is Pi ${version}, older than the ${min} bercail needs`;
};

// What /bin/bash runs in the folder and
// environment an interactive shell's startup leaves: the file on PATH a desk
// records, made absolute, and its --version's status and output, NULs dropped
// as $(...) drops them, written once startup is over to the file
// DESK_PI_PROBE_TO names. At most 64 KiB of that output is kept, its NULs not
// counted; status long: it printed more. A lone NUL: no pi. No answer from a
// bash older than 4.2 (macOS's /bin/bash).
const DESK_PI_VERSION_LIMIT = 64 * 1024;
const DESK_PI_PROBE = String.raw`((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 402)) && shopt -s lastpipe || exit 0
_desk_pi_read() { local LC_ALL=C; IFS= read -r -N ${DESK_PI_VERSION_LIMIT} v; ! IFS= read -r -N 1 rest || long=1; }
p="$(type -P pi)" || { printf "\0" >"$DESK_PI_PROBE_TO"; exit 0; }
[[ "$p" == /* ]] || p="$PWD/$p"
v="" long=""
"$p" --version </dev/null 2>&1 | _desk_pi_read; s="$PIPESTATUS"
[[ -z "$long" ]] || s=long
printf "%s\0%s\0%s" "$p" "$s" "$v" >"$DESK_PI_PROBE_TO"`;
// What $SHELL -ic runs once its startup is done. Proc starts the shell itself,
// no wrapper, setsid or timeout between: its group is the session, and its
// timeout and scope end what is left in it. The probe's -p takes no function
// or BASH_ENV from the environment, and passes them on.
const DESK_PI_ASK = 'exec /bin/bash -p -c "$DESK_PI_PROBE"';
const DESK_SHELL_WAIT = 10;
const cleanDir = (dir: string) => dir === "/" || /^(\/(?!\.\.?(\/|$))[^/]+)+$/.test(dir);

// A line number in RC's BYTES: the last line that names DIR,
// written out or under $HOME, ${HOME} or ~, and PATH, and is no comment.
// None when grep could read it otherwise: a NUL or a byte that is not UTF-8
// (a binary file), or a non-ASCII character where a comment may start.
const pathHint = (bytes: Buffer, dir: string, home: string) => {
  if (bytes.includes(0) || !isUtf8(bytes)) {
    return undefined;
  }
  const rel = dir.slice(home.length);
  const forms = dir.startsWith(`${home}/`) ? [dir, `$HOME${rel}`, `\${HOME}${rel}`, `~${rel}`] : [dir];
  let hint: number | undefined;
  for (const [i, line] of bytes.toString().split("\n").entries()) {
    if (forms.some((form) => line.includes(form)) && line.includes("PATH")) {
      const start = line.replace(/^[ \t\v\f\r]+/, "");
      if (start.charCodeAt(0) > 0x7f) {
        return undefined;
      }
      hint = start.startsWith("#") ? hint : i + 1;
    }
  }
  return hint;
};

// The backend's query: the PATH the mods give bercail on the backend, then
// its help, whose first line is the version and, since builds were recorded,
// the next one its build.
const HELP =
  'command -v bercail >/dev/null || PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"; bercail help';
const SHA = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
// What doctor reads of hc's two streams together; a login banner is far less.
const BACKEND_BUFFER = 2 ** 20;

// version_at_least: both x.y.z, and the first no older. Anything else is not.
const versionAtLeast = (found: string, min: string) => {
  const [have, need] = [XYZ.exec(found), XYZ.exec(min)];
  if (!have || !need) {
    return false;
  }
  for (const i of [1, 2, 3]) {
    if (Number(have[i]) !== Number(need[i])) {
      return Number(have[i]) > Number(need[i]);
    }
  }
  return true;
};

const log = (line: string) => Console.log(line);

// The two OpenCode Console capabilities that broke bercail's launch pins. This
// is a source-pattern hint: roles run with --no-extensions, so only a Pi the
// person starts loads the extension.
export const piExtensionWarnings = (file: string, source: string): Array<string> => [
  ...(/\.(?:registerProvider|unregisterProvider|setModel)\s*\(/.test(source)
    ? [
        `  hint  Pi extension ${file} can replace providers or select another model in a pi you start; bercail's roles do not load it`,
      ]
    : []),
  ...(/\.on\s*\(\s*["'`]tool_call["'`]/.test(source)
    ? [
        `  hint  Pi extension ${file} intercepts tool_call and can block tools in a pi you start; bercail's roles do not load it`,
      ]
    : []),
];

// A loaded record's field as doctor prints it: UNKNOWN unless it is
// text with no control, format or line-breaking character.
const scalar = (value: unknown) =>
  typeof value === "string" && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) ? value : "UNKNOWN";

// IFS=$'\t' read -r into four names: a run of tabs one separator, the last
// name taking the rest of the row, its inner tabs kept.
const readRow = (row: string) => {
  const fields = row.matchAll(/[^\t]+/g);
  const next = () => fields.next().value?.[0] ?? "";
  return [next(), next(), next(), row.slice(fields.next().value?.index ?? row.length).replace(/\t+$/, "")] as const;
};

// dirname(1) of an absolute path: the last name and the slashes around it go,
// where Node's keeps a doubled one.
const parent = (file: string) => file.replace(/\/+[^/]*\/*$/, "") || "/";

// What a while read -r loop reads: the lines a break ends, NULs dropped.
const readLines = (stdout: string) =>
  stdout
    .split("\n")
    .slice(0, -1)
    .map((line) => line.replaceAll("\0", ""));

// A file's lines, whatever ends them.
const lines = (file: string) => file.split(/\r?\n/);

const sections = Effect.gen(function* () {
  const which = yield* Which;
  const proc = yield* Proc;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Paths;
  const user = yield* UserConfig;
  const host = yield* Host;
  // [layout] review and [bstack] statechart as bash reads them: as text, so a
  // value of another type still counts, less the line breaks $(...) drops.
  const setting = (section: string, key: string) =>
    Option.isSome(user.records) ? text(user.records.value, [section], key)?.replace(/\n+$/, "") : undefined;
  // A count, so the bstack section can tell its own failures from earlier ones.
  let failures = 0;
  const fail = (line: string) => {
    failures++;
    return log(line);
  };
  const readable = (file: string) =>
    file === ""
      ? Effect.succeed(false)
      : fs.access(file, { readable: true }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
  // test -f: links followed.
  const regular = (file: string) =>
    fs.stat(file).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );
  const found = (cmd: string) => which.find(cmd).pipe(Effect.map(Option.getOrUndefined));

  const present = Effect.fn(function* (cmd: string, missing = `missing  ${cmd}`) {
    const path = yield* found(cmd);
    yield* path === undefined ? fail(`  ${missing}`) : log(`  ok  ${cmd} (${path})`);
  });

  // ROLE is what config.toml names it for.
  const versioned = Effect.fn(function* (cmd: string, min: string, role?: string) {
    const path = yield* found(cmd);
    if (path === undefined) {
      return yield* fail(`  missing  ${cmd}${role ? ` (configured ${role} command)` : ""}`);
    }
    const output = yield* proc.run(path, ["--version"]).pipe(
      Effect.map((result) => result.stdout),
      Effect.orElseSucceed(() => ""),
    );
    const version = parseVersion(output);
    const as = role ? ` (configured ${role})` : "";
    if (version === undefined) {
      return yield* log(`  ok  ${cmd} (${path})${as}`);
    }
    const line = `${cmd} (${path}; found ${version}, required >=${min})${as}`;
    yield* versionAtLeast(version, min) ? log(`  ok  ${line}`) : fail(`  outdated  ${line}`);
  });

  // A review command of the person's own.
  const configured = Effect.fn(function* (cmd: string, role: string) {
    const path = yield* found(cmd);
    yield* path === undefined
      ? fail(`  missing  ${cmd} (configured ${role} command)`)
      : log(`  ok  ${cmd} (${path}) (configured ${role})`);
  });

  // Only with [bstack] statechart = true.
  const statechart = Effect.gen(function* () {
    if (setting("bstack", "statechart") !== "true") {
      return;
    }
    const env = yield* fs.readFileString(paths.join(paths.data, "statechart.env")).pipe(Effect.orElseSucceed(() => ""));
    // $(sed -n 's/^NAME=//p'): every such line's value, less the line breaks
    // at the end.
    const value = (name: string) =>
      lines(env)
        .filter((line) => line.startsWith(`${name}=`))
        .map((line) => line.slice(name.length + 1))
        .join("\n")
        .replace(/\n+$/, "");
    const [cli, lean] = [value("TLA_TS"), value("LEAN_SYSROOT")];
    if (!(yield* readable(cli))) {
      return yield* fail("  missing  statechart's tla-ts ([bstack] statechart = true; run bercail reconfigure)");
    }
    if ((yield* found("node")) === undefined) {
      return yield* fail("  missing  node, which runs statechart's tla-ts (install Node.js 22.18 or later)");
    }
    const runs = (tool: string) =>
      found(paths.join(lean, "bin", host.program(tool))).pipe(Effect.map((path) => path !== undefined));
    if (lean === "" || !(yield* runs("lean")) || !(yield* runs("lake"))) {
      return yield* fail(
        "  missing  statechart's Lean 4, for proofs; the TLA+ check works without it (install mise, then run bercail reconfigure)",
      );
    }
    yield* log(`  ok  statechart (tla-ts ${cli}; Lean ${lean})`);
  });

  // A line naming a pathname or holding a program's words, its original bytes kept.
  const logBytes = Effect.fn(function* (...parts: ReadonlyArray<string | Buffer>) {
    const line = Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part) : part)));
    if (isUtf8(line)) {
      // toString keeps a leading BOM, as bash does.
      return yield* log(line.toString());
    }
    const stdio = yield* Stdio.Stdio;
    // endOnDone false: the line ends doctor's stdout no more than a log does.
    yield* Stream.make(line, "\n").pipe(Stream.run(stdio.stdout({ endOnDone: false })), Effect.orDie);
  });
  const failBytes = (...parts: ReadonlyArray<string | Buffer>) => {
    failures++;
    return logBytes(...parts);
  };
  const stale = (what: string, src: Buffer) => failBytes(`  stale  ${what} (run ./install.sh from `, src, ")");

  // worktrunk's hook helper, against the source's copy when there is one.
  const helper = Effect.fn(function* (installed: string) {
    const src = yield* installSource(paths.data);
    const state = yield* installedState(installed, src, "config/worktrunk/herdr-layout.sh");
    if (state === "missing") {
      return yield* fail("  missing  herdr-layout.sh");
    }
    if (src === undefined || state !== "stale") {
      return yield* log(`  ok  herdr-layout.sh${src === undefined ? " (not compared: installed from a release)" : ""}`);
    }
    yield* stale("herdr-layout.sh", src);
  });

  // Each of _skill_ids, the canonical
  // SKILL.md under DIR, then Pi's link to each under PI. A link is ours when
  // realpath gives it and the canonical folder the same nonempty answer;
  // anything else there is a warning, and nothing there a failure.
  const skills = Effect.fn(function* (dir: string, pi: string) {
    const src = yield* installSource(paths.data);
    const ids = skillIds(setting("bstack", "statechart") === "true");
    for (const id of ids) {
      const dest = `${dir}/${id}`;
      const state = yield* installedState(`${dest}/SKILL.md`, src, `skills/${id}/SKILL.md`);
      if (state === "missing") {
        yield* fail(`  missing  skill ${id} at ${dest}`);
      } else if (src === undefined) {
        yield* log(`  ok  skill ${id} (not compared: installed from a release)`);
      } else if (state === "stale") {
        yield* stale(`skill ${id}`, src);
      } else {
        yield* log(`  ok  skill ${id} [${dest}]`);
      }
    }
    const checkLink = yield* skillLink("doctor");
    for (const id of ids) {
      const link = `${pi}/${id}`;
      if ((yield* checkLink(link, `${dir}/${id}`)) === "ours") {
        yield* log(`  ok  skill link for pi [${link}]`);
        continue;
      }
      const exists = yield* fs.stat(link).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      yield* exists
        ? log(`  warning  skill path exists but is not our symlink [${link}]`)
        : fail(`  missing  skill link for pi [${link}]`);
    }
  });

  // Looks for text in a regular file, not a live chord.
  const hypr = Effect.fn(function* ({ hasOmarchy }: Hyprland["Service"]) {
    const dir = `${paths.home}/.config/hypr`;
    const file = yield* Effect.findFirst([`${dir}/bindings.lua`, `${dir}/bindings.conf`], regular);
    if (
      Option.isNone(file) &&
      !(yield* regular(`${dir}/hyprland.lua`)) &&
      !(yield* regular(`${dir}/hyprland.conf`)) &&
      !(yield* hasOmarchy(paths.home))
    ) {
      return;
    }
    const grep = Option.isSome(file) ? yield* found("grep") : undefined;
    const bound =
      Option.isSome(file) &&
      grep !== undefined &&
      (yield* proc.run(grep, ["-q", "herdr-app", file.value]).pipe(
        Effect.map((result) => result.exitCode === 0),
        Effect.orElseSucceed(() => false),
      ));
    yield* log(
      bound
        ? "  ok  hypr SUPER+ALT+RETURN launches the Herdr app"
        : "  optional  hypr SUPER+ALT+RETURN Herdr app binding (not configured)",
    );
  });

  // _bstack_pi_bridge_present checks the declaration before asking Pi for models.
  const piBridge = Effect.fn(function* (listing: Effect.Effect<Catalog>, dir: string) {
    const jq = yield* found("jq");
    const declared =
      jq !== undefined &&
      (yield* proc.run(jq, ["-e", "--arg", "pin", BRIDGE, BRIDGE_SETTINGS, `${dir}/settings.json`]).pipe(
        Effect.map((result) => result.exitCode === 0),
        Effect.orElseSucceed(() => false),
      ));
    const listed = declared && (yield* listing).bridge;
    yield* listed ? log(`  ok  bridge ${BRIDGE}`) : fail(`  missing  bridge ${BRIDGE} (bercail bstack setup)`);
  });

  // _bstack_pi_claude_ready, asked once for its line and the automatic picks:
  // only the status process loses the overrides. Its private response goes to
  // jq on stdin, never into argv or doctor's output.
  const claudeReady = yield* Effect.gen(function* () {
    const claude = yield* found("claude");
    const jq = yield* found("jq");
    if (claude === undefined || jq === undefined) {
      return false;
    }
    const env = { ...(yield* (yield* Env).vars) };
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_BASE_URL;
    delete env.ANTHROPIC_AUTH_TOKEN;
    if (ambiguousEnv(env)) {
      return false;
    }
    const status = yield* proc.run(claude, ["auth", "status", "--json"], { env, stdoutEncoding: "latin1" });
    if (status.exitCode !== 0) {
      return false;
    }
    const verdict = yield* proc.run(jq, ["-e", CLAUDE_READY], { stdin: Buffer.from(status.stdout, "latin1") });
    return verdict.exitCode === 0;
  }).pipe(
    Effect.orElseSucceed(() => false),
    Effect.cached,
  );

  // _bstack_pi_connected_ids under pipefail: pi exits 0 and jq -e, reading
  // its private status on stdin, says ready. --no-refresh keeps it offline.
  const piReady = (pi: string, provider: string) =>
    Effect.gen(function* () {
      const jq = yield* found("jq");
      if (jq === undefined) {
        return false;
      }
      const args = ["auth", "check", "--provider", provider, "--no-refresh", "--json"];
      const status = yield* proc.run(pi, args, { stdoutEncoding: "latin1" });
      const stdin = Buffer.from(status.stdout, "latin1");
      return status.exitCode === 0 && (yield* proc.run(jq, ["-e", PI_READY], { stdin })).exitCode === 0;
    }).pipe(Effect.orElseSucceed(() => false));

  // grep -E RELEASE | sort -V | tail -1 over the catalog's ids.
  const newest = Effect.fn(function* (rows: Catalog["rows"], release: RegExp) {
    const matched = rows.map((row) => row.id).filter((id) => release.test(id));
    const sort = matched.length === 0 ? undefined : yield* found("sort");
    if (sort === undefined) {
      return { last: "", ok: false };
    }
    const stdin = Buffer.from(`${matched.join("\n")}\n`);
    const { stdout, exitCode } = yield* proc
      .run(sort, ["-V"], { stdin, keepOutputOnSignal: true })
      .pipe(Effect.orElseSucceed(() => ({ stdout: "", exitCode: 1 })));
    return { last: stdout.replace(/\n$/, "").split("\n").at(-1) ?? "", ok: exitCode === 0 };
  });

  // bstack_resolve_model's automatic pick: the newest plain release of a
  // family whose login is ready, GPT's from each ready provider in turn, with
  // its variant. Only verdicts and the catalog's rows are kept.
  const automatic = Effect.fn(function* (
    family: string,
    ready: (provider: Provider) => Effect.Effect<boolean, never, Env>,
    listing: Effect.Effect<Catalog>,
    effort: string,
  ) {
    for (const provider of providers(family)) {
      if (!(yield* ready(provider))) {
        continue;
      }
      const { rows } = yield* listing;
      // Bash keeps stdout from a failed sort. For GPT its `||` also tries the
      // next flavor, so a deployed value may contain more than one line.
      const picks: Array<string> = [];
      for (const release of releases(family, provider)) {
        const { last, ok } = yield* newest(rows, release);
        if (last !== "") {
          picks.push(last);
          if (ok) {
            break;
          }
        }
      }
      if (picks.length > 0) {
        const model = picks.join("\n");
        const level = variant(rows, model, effort);
        return level === "" ? model : `${model}#${level}`;
      }
    }
    return "";
  });

  // Both Bash reports check -s, keep jq's stdout even on a signal, and append
  // their own fallback on error. Decode without dropping a leading BOM.
  const readStateLog = Effect.fn(function* (file: string, filter: string, fallback: string) {
    const sized = yield* fs.stat(file).pipe(
      Effect.map((info) => Number(info.size) > 0),
      Effect.orElseSucceed(() => false),
    );
    const jq = sized ? yield* found("jq") : undefined;
    if (jq === undefined) {
      return fallback;
    }
    return yield* proc.run(jq, ["-rRn", filter, file], { stdoutEncoding: "latin1", keepOutputOnSignal: true }).pipe(
      Effect.map(({ stdout, exitCode }) => Buffer.from(stdout, "latin1").toString() + (exitCode === 0 ? "" : fallback)),
      Effect.orElseSucceed(() => fallback),
    );
  });

  const deadProviders = Effect.fn(function* (state: string) {
    const stdout = yield* readStateLog(`${state}/fallback-dead.jsonl`, DEAD, "");
    for (const line of readLines(stdout)) {
      const [provider, at, model, why] = readRow(line);
      yield* log(`  dead  bstack ${provider} (${model}) at ${at}: ${why} (add credits or a subscription)`);
    }
  });

  // The guard's week, as one IFS=$'\t' read -r reads it: the first
  // row, ended or not, of jq's output and the zeros bash appends when jq
  // fails or is missing. Counts must be plain decimal digits, never evaluated
  // as bash's (( )) would; any other row is the ok line. A report, never a failure.
  const guardWeek = Effect.fn(function* (state: string) {
    const file = `${state}/guard-warnings.jsonl`;
    const stdout = yield* readStateLog(file, GUARD_WEEK, GUARD_ZERO);
    const [row = ""] = stdout.split("\n", 1);
    const [warnings, refusals, times, top] = readRow(row.replaceAll("\0", ""));
    const counts = [warnings, refusals, times].every((count) => /^[0-9]+$/.test(count));
    if (!counts || [warnings, refusals].every((count) => /^0+$/.test(count))) {
      return yield* log("  ok  guard: no warnings or refusals in the last 7 days");
    }
    yield* log(
      `  guard  ${warnings} warning(s) and ${refusals} refusal(s) in the last 7 days; most often (${times}): ${top}`,
    );
    yield* log(`        (jq . ${file})`);
  });

  // A replacement character from lossy TOML decoding has no known bytes to compare or print.
  const records = Option.getOrElse(user.records, () => []);
  const value = (key: string) => configValue(records, ["bstack"], key) ?? "";
  const lossy = (text: string) => !user.utf8 && text.includes("\uFFFD");

  // tree_build_id of the deployed share, when it is a commit: never the
  // working directory, the package running this, or an inherited GIT_DIR's.
  const deployedBuild = Effect.gen(function* () {
    if (!(yield* exists(Buffer.from(paths.data), ".git"))) {
      return yield* firstLineSha(`${paths.data}/build-id`);
    }
    const git = yield* found("git");
    // Let Git discover the deployed worktree and its common directory from -C.
    const env = Object.fromEntries(Object.entries(yield* (yield* Env).vars).filter(([key]) => !key.startsWith("GIT_")));
    // More output than BACKEND_BUFFER is a dirty tree's, and no commit either.
    const ask = (...args: Array<string>) =>
      git === undefined
        ? Effect.undefined
        : proc.run(git, ["--no-optional-locks", "-C", paths.data, ...args], { env, maxBuffer: BACKEND_BUFFER }).pipe(
            Effect.map((result) => (result.exitCode === 0 ? result.stdout.replace(/\n+$/, "") : undefined)),
            Effect.orElseSucceed(() => undefined),
          );
    const head = yield* ask("rev-parse", "--verify", "--quiet", "HEAD");
    const clean = head !== undefined && (yield* ask("status", "--porcelain", "--untracked-files=normal")) === "";
    return clean && SHA.test(head) ? head : undefined;
  });

  // hc asks the [herdr] backend's bercail for its version and
  // build, stdin closed and the name one argv value. Of hc's streams only the
  // version, the build and jq's reading of hc's structured error are shown.
  const backend = Effect.gen(function* () {
    const name = text(records, ["herdr"], "backend");
    if (name !== configValue(records, ["herdr"], "backend")) {
      return yield* fail("  unchecked  backend: its configured name cannot be passed unchanged");
    }
    if (!name) {
      return yield* fail(`  missing  [herdr] backend in ${user.file} (run: bercail install --client <machine>)`);
    }
    if (lossy(name)) {
      return yield* fail("  unchecked  backend: config.toml's bytes are not UTF-8");
    }
    const hc = yield* found("hc");
    if (hc === undefined) {
      return yield* fail(`  unchecked  backend ${name}: no hc here to reach it`);
    }
    const jq = yield* found("jq");
    if (jq === undefined) {
      return yield* fail(`  unchecked  backend ${name}: no jq here to read hc's response`);
    }
    if (ambiguousEnv(yield* (yield* Env).vars)) {
      return yield* fail(`  unchecked  backend ${name}: this environment cannot reach hc unchanged`);
    }
    const args = ["exec", "--on", name, "--timeout", "30", "bash", "-lc", HELP];
    const latin1 = { stdoutEncoding: "latin1", stderrEncoding: "latin1" } as const;
    const ran = yield* Effect.option(proc.run(hc, args, { ...latin1, maxBuffer: BACKEND_BUFFER }));
    if (Option.isNone(ran)) {
      return yield* fail(`  unchecked  backend ${name}: hc did not finish, or printed more than doctor reads`);
    }
    const { exitCode, stdout, stderr } = ran.value;
    // jq -r '.error.message // empty' on hc's stderr bytes; $(...) drops NULs
    // and the line breaks at the end, and toString keeps a BOM.
    const parsed = yield* proc
      .run(jq, ["-r", ".error.message // empty"], {
        ...latin1,
        stdin: Buffer.from(stderr, "latin1"),
        keepOutputOnSignal: true,
      })
      .pipe(Effect.orElseSucceed(() => undefined));
    const message = Buffer.from(parsed?.stdout ?? "", "latin1")
      .toString()
      .replaceAll("\0", "")
      .replace(/\n+$/, "");
    if (message !== "") {
      return yield* fail(`  unreachable  backend ${name}: ${message} (hc machine ls shows the machines added here)`);
    }
    // Ordinary stderr need not be JSON (jq parse/type errors). A parser that
    // could not run to completion, however, cannot rule out a transport error.
    if (!parsed || ![0, 4, 5].includes(parsed.exitCode)) {
      return yield* fail(`  unchecked  backend ${name}: jq could not read hc's response`);
    }
    if (exitCode !== 0) {
      return yield* fail(`  missing  bercail on ${name} (exit ${exitCode}; install bercail there)`);
    }
    // A login shell there may print first: the first version line counts, and
    // the build only on the line after it.
    const lines = stdout.replaceAll("\0", "").split("\n");
    const at = lines.findIndex((line) => /^bercail v[0-9A-Za-z.+-]*$/.test(line));
    const version = lines[at]?.slice("bercail v".length) ?? "";
    const ours = manifest.version;
    if (version !== ours) {
      // Which side is older only when both are dotted numbers sort -V orders; no sort names neither.
      let advice: Array<string | Buffer> = ["run bercail update on the older one"];
      const sort = /^[0-9]+(\.[0-9]+)*$/.test(`${version}.${ours}`) ? yield* found("sort") : undefined;
      const newer =
        sort === undefined
          ? undefined
          : yield* proc.run(sort, ["-V"], { stdin: Buffer.from(`${version}\n${ours}\n`) }).pipe(
              Effect.map((result) => (result.exitCode === 0 ? result.stdout.split("\n")[1] : undefined)),
              Effect.orElseSucceed(() => undefined),
            );
      if (newer === ours) {
        advice = [`run bercail update on ${name}`];
      } else if (newer !== undefined) {
        // install_src_dir: INSTALL_SRC, the tree bercail runs for (run_compiled's
        // BERCAIL_ROOT) when it is a source tree, the recorded one, else the release.
        const { INSTALL_SRC: given, BERCAIL_ROOT: root = "" } = yield* (yield* Env).vars;
        const src = given
          ? Buffer.from(given)
          : (yield* sourceTree(Buffer.from(root)))
            ? Buffer.from(root)
            : ((yield* installSource(paths.data)) ?? Buffer.from(`${paths.data}/release`));
        advice = (yield* exists(src, ".git"))
          ? ["run bercail update here: it checks ", src, " against the latest release and names the checkout"]
          : ["run bercail update here"];
      }
      const line = `  outdated  bercail on ${name} is v${version || "unknown"}, this computer's is v${ours} (`;
      return yield* failBytes(line, ...advice, ")");
    }
    const next = lines[at + 1] ?? "";
    const build = next.startsWith("Build: ") ? next.slice("Build: ".length) : "";
    const deployed = SHA.test(build) ? yield* deployedBuild : undefined;
    if (deployed !== undefined && build !== deployed) {
      return yield* fail(
        `  mismatch  bercail on ${name} is v${version} at ${build}, this client was deployed from ${deployed} (install the same release or commit on both)`,
      );
    }
    yield* log(`  ok  backend ${name} runs bercail v${version}`);
  });

  // False when the file comparison is inconclusive. Never prints either side.
  const staleModels = Effect.fn(function* (
    file: string,
    model: (family: Family) => Effect.Effect<string, never, Env>,
    listing: Effect.Effect<Catalog>,
    ambiguous: boolean,
  ) {
    const pins = FAMILIES.map(value);
    if (!(yield* regular(file)) || (pins.includes("") && ambiguous)) {
      return true;
    }
    const opencode = value("opencode");
    if (pins.some(lossy) || lossy(opencode)) {
      yield* log("  unchecked  bstack models: config.toml's bytes are not UTF-8");
      return false;
    }
    const expected: Array<string> = [];
    for (const family of FAMILIES) {
      expected.push(`${family}=${yield* model(family)}`);
    }
    const { rows } = yield* listing;
    expected.push(
      `opencode=${opencode || newestOf(rows, "kimi")}`,
      `sonnet=${newestOf(rows, "sonnet")}`,
      `glm=${newestOf(rows, "glm")}`,
    );
    if (!(yield* readsAs(file, Buffer.from(expected.join("\n"))))) {
      yield* fail("  stale  bstack models (a login or model changed since the last deploy; bercail update)");
    }
    return true;
  });

  // The global extensions a Pi the person starts loads.
  // Packages are not scanned here: doctor already checks bercail's own bridge,
  // and a settings extension is the OpenCode Console installation pattern.
  const piExtensions = Effect.fn(function* (dir: string) {
    const settings = yield* fs.readFileString(`${dir}/settings.json`).pipe(Effect.orElseSucceed(() => ""));
    let configured: unknown = [];
    try {
      configured = at(JSON.parse(settings), "extensions");
    } catch {
      // Missing or malformed settings leave Pi's automatic extensions to check.
    }
    const entries = Array.isArray(configured)
      ? configured.filter((entry): entry is string => typeof entry === "string" && !entry.startsWith("builtin:"))
      : [];
    const automatic = yield* fs.readDirectory(`${dir}/extensions`).pipe(Effect.orElseSucceed((): Array<string> => []));
    const candidates = [
      ...entries
        .map((entry) => entry.replace(/^~\//, `${paths.home}/`))
        .map((entry) => (entry.startsWith("/") ? entry : `${dir}/${entry}`)),
      ...automatic.map((entry) => `${dir}/extensions/${entry}`),
    ];
    const files = new Set<string>();
    for (const candidate of candidates) {
      if (yield* regular(candidate)) {
        files.add(candidate);
      }
      for (const name of ["index.ts", "index.js"]) {
        const file = `${candidate}/${name}`;
        if (yield* regular(file)) {
          files.add(file);
        }
      }
    }
    for (const file of [...files].sort()) {
      const source = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
      for (const warning of piExtensionWarnings(file, source)) {
        yield* log(warning);
      }
    }
  });

  // One banner for both the verdict and the report. Preserve its BOM when
  // decoding; only take a version from UTF-8 text without a NUL. Then the
  // bridge, the Claude login and bstack's deployed profile, old Pi or not,
  // then, where hc runs (not Windows yet), its models and logins.
  const bstackPi = Effect.fn(function* (dir: string) {
    const before = failures;
    const pi = yield* found("pi");
    if (pi === undefined) {
      return yield* fail("  missing  pi (bercail bstack setup)");
    }
    const stdout = yield* proc.run(pi, ["--version"], { stdoutEncoding: "latin1" }).pipe(
      Effect.map((result) => Buffer.from(result.stdout, "latin1")),
      Effect.orElseSucceed(() => Buffer.alloc(0)),
    );
    const text = stdout.toString();
    const banner = text.replaceAll("\0", "").replace(/\n+$/, "");
    const binary = stdout.includes(0) || !isUtf8(stdout);
    const version = binary ? undefined : /[0-9]+(?:\.[0-9]+)+/.exec(text)?.[0];
    const min = minimum("pi");
    const sort = version === undefined || min === "" ? undefined : yield* found("sort");
    const first =
      sort === undefined
        ? undefined
        : yield* proc.run(sort, ["-V"], { stdin: Buffer.from(`${min}\n${version}\n`) }).pipe(
            Effect.map((result) => result.stdout.split("\n")[0]),
            Effect.orElseSucceed(() => undefined),
          );
    yield* first === min ? log(`  ok  pi ${banner}`) : fail(`  old  pi ${banner} (bstack needs >=${min})`);
    yield* piExtensions(dir);
    // Pi's offline catalog, listed once at most, for the bridge and the
    // automatic picks; a signal keeps its rows, as $(...) does.
    const gptOnly = setting("bstack", "gpt_only") === "true";
    const args = gptOnly ? ["--offline", "-ne", "--list-models"] : ["--offline", "-ne", "-e", BRIDGE, "--list-models"];
    const listing = yield* proc.run(pi, args, { stdoutEncoding: "latin1", keepOutputOnSignal: true }).pipe(
      Effect.map(({ exitCode, stdout }) =>
        catalog(exitCode, gptOnly && exitCode !== 0 ? "" : stdout.replaceAll("\0", "")),
      ),
      Effect.orElseSucceed(() => catalog(1, "")),
      Effect.cached,
    );
    if (!gptOnly) {
      yield* piBridge(listing, dir);
      yield* log(
        (yield* claudeReady)
          ? "  ok  Claude auth (claude auth status --json)"
          : "  --  Claude auth: no subscription login (claude auth login)",
      );
    }
    // lib/bstack.sh's BSTACK_PI_DIR, under the share root, not Pi's own folder.
    const profile = paths.join(paths.data, "pi");
    for (const rel of bstackProfileFiles) {
      const file = paths.join(profile, rel);
      if (!(yield* regular(file))) {
        yield* fail(`  missing  bstack ${file} (bercail update)`);
      }
    }
    if (yield* regular(paths.join(profile, EMPHASIS))) {
      yield* log(`  ok  pi-emphasis ${EMPHASIS_REV} (reply pills and icons)`);
    }
    // herdr-core's folder: an OS whose hc this doctor asks, as below.
    if (paths.herdrTemplates === undefined) {
      return;
    }
    if (paths.bstackState !== undefined) {
      yield* deadProviders(paths.bstackState);
      yield* guardWeek(paths.bstackState);
    }
    // One answer per login and per family's model, for the stale file and
    // the verdicts after it, as bstack_load_state keeps them.
    const answers = {
      "claude-bridge": claudeReady,
      openai: yield* Effect.cached(piReady(pi, "openai")),
      "openai-codex": yield* Effect.cached(piReady(pi, "openai-codex")),
    };
    const ready = (provider: Provider) => answers[provider];
    const effort = value("effort") || "high";
    if (gptOnly) {
      const { rows } = yield* listing;
      const pin = (id: string) => {
        const level = variant(rows, id, effort);
        return level ? `${id}#${level}` : id;
      };
      for (const provider of providers("gpt")) {
        // One provider's rows, so newestOf cannot take the other login's release.
        const [lead, judge] = ["astra", "sol"].map((family) => {
          const plain = rows.filter((row) => releases(family, provider).some((re) => re.test(row.id)));
          return plain.length > 0 ? newestOf(plain, family) : undefined;
        });
        if (lead === undefined || judge === undefined || !(yield* ready(provider))) {
          continue;
        }
        const expected = `gpt_only=true\ngpt=${pin(lead)}\njudge=${pin(judge)}`;
        const file = paths.join(profile, "models");
        if ((yield* regular(file)) && !(yield* readsAs(file, Buffer.from(expected)))) {
          return yield* fail("  stale  bstack models (a login or model changed since the last deploy; bercail update)");
        }
        if (before === failures) {
          const astra = pin(lead).replace("#", ":");
          yield* log(`  ok  bstack (lead=${astra}, shep=${astra})`);
        }
        return;
      }
      return yield* fail(
        "  missing  GPT-only needs a GPT Astra and a GPT Sol on one logged-in OpenAI provider; check /login and pi --offline --list-models, then run bercail reconfigure",
      );
    }
    const pick = (family: Family) =>
      Effect.cached(value(family) === "" ? automatic(family, ready, listing, effort) : Effect.succeed(value(family)));
    const picks = { claude: yield* pick("claude"), fable: yield* pick("fable"), gpt: yield* pick("gpt") };
    const model = (family: Family) => picks[family];
    const ambiguous = ambiguousEnv(yield* (yield* Env).vars);
    let unsure = !(yield* staleModels(paths.join(profile, "models"), model, listing, ambiguous));
    if (ambiguous) {
      return yield* log("  unchecked  bstack logins and models: this environment cannot reach Pi unchanged");
    }
    let any = false;
    for (const family of ["claude", "gpt"] as const) {
      if (Option.isNone(yield* Effect.findFirst(providers(family), ready))) {
        yield* log(`  --  bstack ${family}: not logged in (${LOGIN[family]})`);
        continue;
      }
      any = true;
      const id = yield* model(family);
      const listed = id === "" || known((yield* listing).rows, id, lossy(id));
      if (listed === false) {
        yield* fail(`  unknown  bstack ${family} model ${id} is not in pi --list-models`);
      } else if (listed === undefined) {
        unsure = true;
        yield* log(`  unchecked  bstack ${family} model: doctor cannot compare it with pi --list-models`);
      }
    }
    if (!any) {
      yield* fail("  missing  bstack login: none of Claude Code, openai is ready in Pi");
    }
    const shep = shepModel(setting("shep", "model") ?? "", (yield* listing).rows);
    if (/-free([:#]|$)/i.test(shep)) {
      return yield* fail("  refused  [shep] model cannot be a -free model; choose a private model in config.toml");
    }
    if (failures > before || unsure) {
      return;
    }
    // As in bstack_role_model, an old grok setting means the default.
    const configured = value("lead");
    const spec = !configured || configured === "grok" ? "gpt" : configured;
    const [, name = "", level] =
      /^(claude|fable|gpt|opus|sonnet|astra|sol)(?:[:#](off|minimal|low|medium|high|xhigh|max))?$/.exec(spec) ?? [];
    let lead = spec;
    if (name !== "") {
      lead = isFamily(name) ? yield* model(name) : yield* automatic(name, ready, listing, effort);
      if (level !== undefined && lead !== "" && !(isFamily(name) && value(name) !== "")) {
        lead = `${lead.replace(/#.*$/, "")}#${level}`;
      }
    }
    yield* lossy(lead) || lossy(shep)
      ? log(`  unchecked  bstack ${lossy(lead) ? "lead" : "Shep"} model: config.toml's bytes are not UTF-8`)
      : log(`  ok  bstack (lead=${lead.replace("#", ":")}, shep=${shep.replace("#", ":")})`);
  });

  // shep runtime's snapshot, a report that
  // fails nothing. Any failure or defect of the snapshot, as Bash's failed
  // `shep runtime`, is unavailable; of a loaded record only its desk and
  // generations print.
  const runtime = Effect.gen(function* () {
    const snapshot = yield* runtimeOfInstall.pipe(
      Effect.asSome,
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterrupts(cause),
        () => Effect.succeedNone,
      ),
    );
    yield* log("");
    yield* log("Runtime identity (read-only):");
    if (Option.isNone(snapshot)) {
      return yield* log("  UNKNOWN  runtime evidence unavailable (Node and the compiled bercail are required)");
    }
    const { source_revision, installed_revision, files, loaded } = snapshot.value;
    yield* log(`  source revision  ${source_revision}`);
    yield* log(`  installed revision  ${installed_revision}`);
    for (const file of files) {
      yield* log(`  sha256  ${file.resource} source=${file.source} installed=${file.installed}`);
    }
    if (typeof loaded === "string") {
      return yield* log(`  loaded  ${loaded}`);
    }
    for (const record of loaded) {
      // jq's .desk // "Shep": no desk, null or false is Shep.
      const desk = at(record, "desk");
      const who = desk === undefined || desk === null || desk === false ? "Shep" : scalar(desk);
      yield* log(
        `  loaded  ${who} generation=${scalar(at(record, "generation"))} guard=${scalar(at(record, "guard_generation"))}`,
      );
    }
  });

  // The first pi an interactive $SHELL finds, the one a new
  // desk records, asked only for --version where the shell's startup leaves it.
  // Never a failure. Unchecked, not guessed, when the shell could get another
  // SHELL, HOME or PATH than doctor reads, or other bytes in its environment,
  // or start elsewhere than Bash's cd "$HOME": HOME is absolute, each part a name.
  const deskPi = Effect.gen(function* () {
    const environment = yield* Env;
    const vars = yield* environment.vars;
    const read = { SHELL: yield* variable("SHELL"), HOME: yield* variable("HOME"), PATH: yield* variable("PATH") };
    const { SHELL: shell = "/bin/bash", HOME: home, PATH: path } = read;
    if (
      !(yield* environment.namesIntact) ||
      ambiguousEnv(vars) ||
      home === undefined ||
      path === undefined ||
      !cleanDir(home) ||
      scalar(shell) !== shell ||
      scalar(home) !== home ||
      path.split(":").some((dir) => dir.startsWith("~")) ||
      Object.entries(read).some(([key, value]) => (vars[key] || undefined) !== value)
    ) {
      return yield* log("  unchecked  an interactive shell's pi: this environment cannot reach it unchanged");
    }
    const name = shell.slice(shell.lastIndexOf("/") + 1);
    const unchecked = (why: string) => log(`  unchecked  an interactive ${name}'s pi: ${why}`);
    // A Mac has neither, and its /bin/bash is too old for the probe.
    if ((yield* found("setsid")) === undefined || (yield* found("timeout")) === undefined) {
      return yield* unchecked("starting one off the terminal needs setsid and timeout");
    }
    if ((yield* found("/bin/bash")) === undefined) {
      return yield* unchecked("asking it needs /bin/bash");
    }
    const unread = unchecked(`${shell} -ic gave no answer within ${DESK_SHELL_WAIT} s`);
    // cd also sets OLDPWD: an rc can use cd - before looking up pi. Bash
    // keeps an inherited logical PWD when it still names the current folder.
    const cwd = yield* Effect.option(fs.realPath("."));
    if (Option.isNone(cwd) || cwd.value.includes("\uFFFD")) {
      return yield* unread;
    }
    let oldpwd = cwd.value;
    if (vars.PWD && Option.getOrUndefined(yield* Effect.option(fs.realPath(vars.PWD))) === oldpwd) {
      if (!cleanDir(vars.PWD)) {
        return yield* unchecked("cannot establish the starting directory");
      }
      oldpwd = vars.PWD;
    }
    // Remove this private answer directory even on interruption.
    const dir = yield* Effect.option(
      Effect.acquireRelease(fs.makeTempDirectory(), (made) =>
        Effect.ignore(fs.remove(made, { recursive: true, force: true })),
      ),
    );
    if (Option.isNone(dir)) {
      return yield* unread;
    }
    const answer = `${dir.value}/answer`;
    const env = { ...vars, PWD: home, OLDPWD: oldpwd, DESK_PI_PROBE, DESK_PI_PROBE_TO: answer };
    const options = { cwd: home, env, timeout: DESK_SHELL_WAIT * 1000, killGroup: true, silent: true };
    const ran = yield* Effect.option(proc.run(shell, ["-ic", DESK_PI_ASK], options));
    const bytes = Option.isSome(ran) && ran.value.exitCode === 0 ? yield* bounded(answer) : undefined;
    if (bytes?.length === 1 && bytes[0] === 0) {
      return yield* log(`  warning  an interactive ${name} finds no pi: a desk started from it has none`);
    }
    const end = bytes?.indexOf(0) ?? -1;
    const stop = bytes?.indexOf(0, end + 1) ?? -1;
    if (bytes === undefined || end < 1 || stop < 0) {
      return yield* unread;
    }
    const status = bytes.subarray(end + 1, stop).toString("latin1");
    const first = bytes.subarray(0, end).toString();
    if (!/^([0-9]+|long)$/.test(status)) {
      return yield* unread;
    }
    const versionBytes = bytes.subarray(stop + 1);
    if (
      status === "long" ||
      versionBytes.length > DESK_PI_VERSION_LIMIT ||
      versionBytes.includes(0) ||
      !first.startsWith("/") ||
      !isUtf8(bytes.subarray(0, end)) ||
      scalar(first) !== first
    ) {
      return yield* unchecked(`${shell} -ic gave an answer doctor cannot read`);
    }
    const min = minimum("pi");
    const why = piVersionUnfit(status === "0", versionBytes.toString("latin1"));
    if (why === undefined) {
      return yield* log(`  ok  ${name}'s first pi ${first} (desks record it)`);
    }
    const folder = first.slice(0, first.lastIndexOf("/"));
    const rc = name === "bash" || name === "zsh" ? `${home}/.${name}rc` : undefined;
    const rcBytes = rc === undefined ? undefined : yield* bounded(rc);
    const line = rcBytes === undefined ? undefined : pathHint(rcBytes, folder, home);
    yield* log(
      `  warning  ${name}'s first pi ${first} ${why}; ${folder} is on its PATH${line === undefined ? "" : ` (see ${rc}:${line})`}, and desks record that pi (put Pi ${min} or newer ahead of it)`,
    );
  }).pipe(Effect.scoped);

  // test -O: the effective user's.
  const mine = (info: FileSystem.File.Info) => Option.getOrUndefined(info.uid) === host.uid;

  // Each [desk_secrets."<repo>"] of the config file bash
  // reads for it, BERCAIL_CONFIG's or XDG_CONFIG_HOME's. The repo's file must
  // pass secretProblem, and op through bstack's shim sign in on it as a
  // service account. The file is never read here, and the shim's answer goes
  // to jq on stdin, never into argv or a line.
  const deskSecrets = Effect.gen(function* () {
    const xdg = (yield* variable("XDG_CONFIG_HOME")) ?? `${paths.home}/.config`;
    const config = (yield* variable("BERCAIL_CONFIG")) ?? `${xdg}/bercail/config.toml`;
    // Bash reads the tables through jq: without it there are none.
    const jq = yield* found("jq");
    if (jq === undefined || !(yield* regular(config))) {
      return;
    }
    const bytes = yield* fs.readFile(config).pipe(Effect.orElseSucceed(() => new Uint8Array()));
    const tables = tomlRecords(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)).filter(
      (record) => record.section?.length === 2 && record.section[0] === "desk_secrets",
    );
    const main = (path: string) => physical(tilde(paths.home, path));
    const files: Array<{ readonly main: string; readonly file: string }> = [];
    for (const row of secretRows(tables)) {
      files.push({ main: yield* main(row.scope), file: tilde(paths.home, row.file) });
    }
    const shim = `${paths.data}/pi/op-shim/op`;
    // jq -r's lines, each once: a line break in a name ends a scope.
    for (const scope of new Set(tables.flatMap((record) => (record.section?.[1] ?? "").split("\n")))) {
      const repo = yield* main(scope);
      const file = files.find((row) => row.main === repo)?.file;
      if (!file) {
        continue;
      }
      const problem = yield* secretProblem(file);
      if (problem !== undefined) {
        yield* fail(`  unusable  desk secret for ${scope}: ${problem}. Its desks ask the 1Password app instead`);
        continue;
      }
      if ((yield* found(shim)) === undefined) {
        yield* fail(`  missing  op shim ${shim}, which the desk secret for ${scope} needs (run: bercail update)`);
        continue;
      }
      const env = { ...(yield* (yield* Env).vars), BERCAIL_OP_SERVICE_ACCOUNT: file };
      const ran = yield* Effect.option(
        proc.run(shim, ["whoami", "--format", "json"], { env, stdoutEncoding: "latin1", keepOutputOnSignal: true }),
      );
      if (Option.isSome(ran) && ran.value.exitCode === 127) {
        yield* fail(
          `  missing  op (the 1Password CLI) in /usr/bin, /usr/local/bin or /opt/homebrew/bin, where you cannot write it, which the desk secret for ${scope} needs`,
        );
        continue;
      }
      // jq <<<"$out": $(...) dropped the NULs and the last line breaks.
      const out = Option.isSome(ran) ? ran.value.stdout.replaceAll("\0", "").replace(/\n+$/, "") : "";
      const type = yield* proc
        .run(jq, ["-r", ".user_type // empty"], { stdin: Buffer.from(`${out}\n`, "latin1"), keepOutputOnSignal: true })
        .pipe(
          Effect.map((result) => result.stdout.replace(/\n+$/, "")),
          Effect.orElseSucceed(() => ""),
        );
      const mode = yield* fs.lstat(file).pipe(
        Effect.map(octal),
        Effect.orElseSucceed(() => ""),
      );
      yield* type === "SERVICE_ACCOUNT"
        ? log(`  ok  desk secret for ${scope}: present, 0${mode}, service account`)
        : fail(
            `  failing  desk secret for ${scope}: op whoami through the shim is not a service account (an expired or revoked token?)`,
          );
    }
  });

  // The installed hc's --version, not the running core's,
  // which asking would start. Older than the minimum is a warning, never a
  // failure; no version within 5s or 1 MiB of output makes no claim.
  const deskRestore = Effect.gen(function* () {
    const name = (yield* variable("HC_BIN")) ?? "hc";
    // A name with a slash is run as it is. A bare one goes through PATH, unless
    // a U+FFFD or an entry Bash would tilde-expand could select another file.
    if (!name.includes("/")) {
      const path = yield* variable("PATH");
      // Config treats empty as unset. Only explicit PATH='' searches cwd;
      // Bash supplies a default path when PATH is missing from its environment.
      if (path === undefined && (yield* (yield* Env).vars).PATH !== "") {
        return;
      }
      if (path?.includes("\uFFFD") || path?.split(":").some((dir) => dir.startsWith("~"))) {
        return;
      }
    }
    const hc = name.includes("\uFFFD") ? undefined : yield* found(name);
    if (hc === undefined) {
      return;
    }
    const options = { timeout: 5000, maxBuffer: 2 ** 20, killGroup: true, keepOutputOnSignal: true };
    const ran = yield* Effect.option(proc.run(hc, ["--version"], { ...options, stdoutEncoding: "latin1" }));
    const version = Option.isSome(ran) ? versionIn(ran.value.stdout) : undefined;
    if (version !== undefined && !atLeast(version, HERDR_RESUME_MIN)) {
      yield* log(
        `  warning  installed hc ${version} predates Herdr's own resume: desks come back after a reboot by themselves only on herdr-core ${HERDR_RESUME_MIN} or newer (else bercail desk restore)`,
      );
    }
  });

  // $(jq ARGS <<<"$text"): what it printed, as $(...) keeps it, a leading BOM
  // too, and whether it passed. Its group goes when the run ends.
  const jqOn = (jq: string, args: ReadonlyArray<string>, text: string | Buffer = "") =>
    proc
      .run(jq, args, { ...BYTES, stdin: Buffer.from(typeof text === "string" ? `${text}\n` : text), killGroup: true })
      .pipe(
        Effect.orElseSucceed(() => ({ exitCode: 1, stdout: "", stderr: "" })),
        Effect.map(({ exitCode, stdout, stderr }) => ({
          stdout: utf8(stdout),
          stderr: utf8(stderr),
          ok: exitCode === 0,
          out: captured(utf8(stdout)),
        })),
      );

  // A todo backend's CLI at BIN. Its stdin is empty. One that cannot start
  // answers nothing, as under Bash.
  const todoCli = (bin: string) =>
    Effect.fn(function* (...args: ReadonlyArray<string>) {
      return yield* proc
        .run(bin, args, {
          killGroup: true,
          stdoutEncoding: "latin1",
          stderrEncoding: "latin1",
          keepOutputOnSignal: true,
        })
        .pipe(Effect.catchTag("ProcError", () => Effect.succeed({ exitCode: 126, stdout: "", stderr: "" })));
    });
  // A Basecamp target's check on TARGET's fields, kept in FROM: its "STATUS<TAB>TEXT"
  // line. The CLI there, the three numbers, a login (local), then a read of
  // the list. Each program's group is killed when its run ends; basecamp's
  // answers go to jq on stdin, and only what jq picks is shown.
  const basecampCheck = Effect.fn(function* (jq: string, target: string, from: string) {
    const bin = yield* found((yield* variable("BASECAMP_BIN")) ?? "basecamp");
    if (bin === undefined) {
      return "missing\tthe basecamp CLI is not installed (https://github.com/basecamp/basecamp-cli)";
    }
    // _todo_basecamp_conf's three reads in one: none of the numbers holds a slash.
    const numbers = yield* jqOn(jq, ["-r", '[.account, .project, .todolist | . // "" | tostring] | join("/")'], target);
    const [account = "", project = "", list = "", ...more] = numbers.out.split("/").map(captured);
    if (more.length > 0 || [account, project, list].some((number) => !/^[0-9]+$/.test(number))) {
      return `incomplete\taccount, project and todolist are not all numbers (${from}; docs/config.md#todos)`;
    }
    const basecamp = todoCli(bin);
    const auth = yield* basecamp("auth", "status", "--json");
    const login = heard(auth.exitCode === 0 ? auth.stdout : "");
    if (!(yield* jqOn(jq, ["-e", ".data.authenticated == true"], login)).ok) {
      return "--\tnot logged in (you run: basecamp auth login --device-code)";
    }
    // _todo_basecamp: the envelope's data, else its error, what stderr said, or its status.
    const show = yield* basecamp("todolists", "show", list, "--in", project, "--account", account, "--json");
    const answer = heard(show.stdout);
    if (show.exitCode === 0 && (yield* jqOn(jq, ["-e", TODO_ENVELOPE], answer)).ok) {
      return (yield* jqOn(jq, ["-r", "--arg", "l", list, TODO_LIST], answer)).out;
    }
    const said = yield* jqOn(jq, ["-r", TODO_ERROR], answer);
    const why =
      (said.ok ? Buffer.from(said.out).toString("latin1") : "") || captured(show.stderr) || `exit ${show.exitCode}`;
    // head -c 300 | tr '\n' ' ', then the line's last spaces dropped.
    const failed = `basecamp todolists show failed: ${why.slice(0, 300).replaceAll("\n", " ")}`.replace(/ *$/, "");
    return Buffer.from(`unreachable\tlogged in, but to-do list ${list} does not answer: ${failed}`, "latin1");
  });

  // A Fizzy target's check on TARGET's fields, kept in FROM: the CLI there, the
  // account and board, a token for the account (local), then a read of the board.
  const fizzyCheck = Effect.fn(function* (jq: string, target: string, from: string) {
    const bin = yield* found((yield* variable("FIZZY_BIN")) ?? "fizzy");
    if (bin === undefined) {
      return "missing\tthe fizzy CLI is not installed (https://github.com/basecamp/fizzy-cli)";
    }
    // _todo_fizzy_conf's two reads.
    const account = (yield* jqOn(jq, ["-r", '.account // "" | tostring'], target)).out;
    const board = (yield* jqOn(jq, ["-r", '.board // "" | tostring'], target)).out;
    if (!/^[A-Za-z0-9][A-Za-z0-9._~-]*$/.test(account) || !/^[A-Za-z0-9]+$/.test(board)) {
      return `incomplete\taccount and board are not the ids in a board URL (${from}; docs/config.md#todos)`;
    }
    const fizzy = todoCli(bin);
    const auth = yield* fizzy("auth", "status", "--profile", account, "--json");
    const login = heard(auth.exitCode === 0 ? auth.stdout : "");
    if (!(yield* jqOn(jq, ["-e", ".data.authenticated == true"], login)).ok) {
      return `--\tnot logged in to account ${account} (you run: fizzy setup)`;
    }
    // _todo_fizzy: the envelope's data, else its error and hint, what stderr said, or its status.
    const show = yield* fizzy("board", "show", board, "--profile", account, "--json");
    const answer = heard(show.stdout);
    if (show.exitCode === 0 && (yield* jqOn(jq, ["-e", TODO_ENVELOPE], answer)).ok) {
      return (yield* jqOn(jq, ["-r", "--arg", "b", board, TODO_BOARD], answer)).out;
    }
    const said = yield* jqOn(jq, ["-r", TODO_FIZZY_ERROR], answer);
    const why =
      (said.ok ? Buffer.from(said.out).toString("latin1") : "") || captured(show.stderr) || `exit ${show.exitCode}`;
    const failed = `fizzy board show failed: ${why.slice(0, 300).replaceAll("\n", " ")}`.replace(/ *$/, "");
    return Buffer.from(`unreachable\tlogged in, but board ${board} does not answer: ${failed}`, "latin1");
  });

  // One line per target of todo.json, beside config.toml, and of
  // an old [todo] in config.toml, the target "config": whether its list
  // answers. Then a hint to move the old one. Never a failure: todos are optional.
  const todos = Effect.gen(function* () {
    // Only the checks need jq. Without one there is nothing to say of a target.
    const jq = yield* found("jq");
    const file = `${parent(user.file)}/todo.json`;
    const state = yield* Effect.option(todoState);
    if (Option.isNone(state) || (jq === undefined && (yield* regular(file)))) {
      return yield* log(
        `  broken  todos: ${file} is not the JSON bercail todo writes; fix it, or move it away and add the targets again`,
      );
    }
    if (jq === undefined) {
      return yield* log("  broken  todos: jq: command not found");
    }
    const ask = (...args: ReadonlyArray<string>) => jqOn(jq, args, compact(state.value));
    const count = yield* ask(".targets | length");
    if (!count.ok) {
      return yield* log(`  broken  todos: ${captured(count.stderr) || `${jq}: cannot execute`}`);
    }
    if (count.out === "0") {
      return yield* log(
        "  --  todos: no target (bercail todo target add <name> <to-do list URL>; docs/config.md#todos)",
      );
    }
    const has = TODO_BACKENDS.join(" ");
    for (const name of readLines((yield* ask("-r", ".targets | keys[]")).stdout)) {
      // _todo_use: the target, its backend, and where its fields are kept. What jq says of a target it cannot read prints too.
      const target = yield* ask("-c", "--arg", "n", name, ".targets[$n] // empty");
      if (target.out === "") {
        const names = yield* ask("-r", '.targets | keys | if length == 0 then "none" else join(", ") end');
        yield* log(
          `  unknown  todos ${name}: ${target.stderr}${names.stderr}no todo target "${name}"; the targets are: ${names.out} (bercail todo target list)`,
        );
        continue;
      }
      const backend = yield* jqOn(jq, ["-r", '.backend // ""'], target.out);
      const from = yield* jqOn(jq, ["-r", '.from // ""'], target.out);
      const old = from.out === "config.toml";
      if (!TODO_BACKENDS.includes(backend.out)) {
        const why = old
          ? `unknown [todo] backend "${backend.out}" in ${user.file}; bercail has: ${has}`
          : `todo target "${name}" names backend "${backend.out}", which bercail does not have (it has: ${has})`;
        yield* log(`  unknown  todos ${name}: ${backend.stderr}${from.stderr}${why}`);
        continue;
      }
      // The whole check, jq's runs too, gets TODO_WAIT.
      // Past it, or failing, it did not answer.
      const check = backend.out === "fizzy" ? fizzyCheck : basecampCheck;
      const said = yield* check(jq, target.out, old ? `[todo.${backend.out}] in ${user.file}` : file).pipe(
        Effect.timeoutOrElse({ duration: TODO_WAIT * 1000, orElse: () => Effect.fail("timeout") }),
        Effect.orElseSucceed(() => `--\tdid not answer within ${TODO_WAIT}s`),
      );
      // ${line%%TAB*} and ${line#*TAB}: a line with no tab is both.
      const line = typeof said === "string" ? Buffer.from(said) : said;
      const tab = line.indexOf("\t");
      const status = line.subarray(0, tab < 0 ? line.length : tab);
      yield* logBytes("  ", status, `  todos ${name}: ${backend.out}, `, line.subarray(tab + 1));
    }
    const moved = yield* ask("-r", '.targets.config | select(.from == "config.toml") | .backend');
    // Bash's || legacy="": what a failing jq printed is no hint.
    if (moved.ok && moved.out !== "") {
      yield* log(
        `  hint  todos: "config" is [todo] in config.toml; move it: bercail todo target add <name> <its URL>, bercail todo route --default <name>, then delete [todo] and [todo.${moved.out}] from config.toml`,
      );
    }
  });

  // $(CMD ARGS 2>/dev/null), its stdin empty: what it printed, whole and as $(...) keeps it, and whether it passed.
  const said = (cmd: string, args: ReadonlyArray<string>, options: ProcOptions = {}) =>
    proc.run(cmd, args, { ...BYTES, ...options }).pipe(
      Effect.map((ran) => ({ ok: ran.exitCode === 0, out: captured(utf8(ran.stdout)), stdout: utf8(ran.stdout) })),
      Effect.orElseSucceed(() => ({ ok: false, out: "", stdout: "" })),
    );
  const exaKey = Effect.gen(function* () {
    const ref = setting("bstack", "exa_key_ref");
    const account = yield* searchAccount(paths.home, setting("bstack", "op_service_account"));
    if (account?.problem) {
      return yield* fail(`  unusable  [bstack] op_service_account: ${account.problem}`);
    }
    if (!ref && !account) {
      return;
    }
    if (!ref?.startsWith("op://")) {
      return yield* log("  warning  [bstack] exa_key_ref must be an op:// reference, not an API key");
    }
    const op = account ? `${paths.data}/pi/op-shim/op` : yield* found("op");
    if (op === undefined) {
      return yield* log("  warning  no op for the Exa key (install the 1Password CLI)");
    }
    const env = { ...(yield* (yield* Env).vars) };
    delete env.BERCAIL_OP_SERVICE_ACCOUNT;
    if (account?.file) {
      env.BERCAIL_OP_SERVICE_ACCOUNT = account.file;
    }
    const read = yield* said(op, ["read", ref], { ...BOUNDED, env });
    if (read.ok && read.stdout.trim()) {
      return yield* log(`  ok  Exa key in 1Password${account ? " (service account)" : ""}`);
    }
    yield* account
      ? fail("  failing  no Exa key (check [bstack] op_service_account and exa_key_ref)")
      : log("  warning  no Exa key (unlock 1Password or check [bstack] exa_key_ref)");
  });
  // A tool's first x.y.z no older than MIN, and how its line names it.
  const versionOf = Effect.fn(function* (cmd: string, min: string) {
    const version = firstVersion((yield* said(cmd, ["version"])).out);
    return { ok: version !== "" && atLeast(version, min), version, shown: version || "(unknown version)" };
  });
  // PUBLIC, PRIVATE, INTERNAL, or nothing when gh cannot tell within 10 seconds.
  const visibility = Effect.fn(function* (slug: string) {
    const gh = yield* found("gh");
    const args = ["repo", "view", slug, "--json", "visibility", "--jq", ".visibility"];
    return gh === undefined ? "" : (yield* said(gh, args, BOUNDED)).out;
  });

  // Entire's Brain plugin, when installed: its version and
  // Graph's, whether setup's files reach every worktree, and what runs or leaves
  // the machine unasked. It only runs version and status.
  const brain = Effect.fn(function* (git: string, jq: string, top: string) {
    const share = (yield* variable("XDG_DATA_HOME")) ?? `${paths.home}/.local/share`;
    const bin = `${(yield* variable("ENTIRE_PLUGIN_DIR")) ?? `${share}/entire/plugins`}/bin`;
    const cli = (yield* found(`${bin}/entire-brain`)) ?? (yield* found("entire-brain"));
    if (cli === undefined) {
      return;
    }
    const graph = (yield* found(`${bin}/entire-graph`)) ?? (yield* found("entire-graph"));
    const [min, graphMin] = [minimum("entire-brain"), minimum("entire-graph")];
    const mine = yield* versionOf(cli, min);
    yield* log(
      mine.ok
        ? `  ok  Brain ${mine.version}`
        : `  old  Brain ${mine.shown}; bercail is tested with ${min} (you run: entire plugin upgrade brain)`,
    );
    if (graph === undefined) {
      yield* log("  missing  entire-graph, which Brain's code answers need (you run: entire plugin install graph)");
    } else {
      const its = yield* versionOf(graph, graphMin);
      if (!its.ok) {
        yield* log(`  old  Graph ${its.shown}; Brain needs ${graphMin} (you run: entire plugin upgrade graph)`);
      }
    }
    const guide = ".entire/agent-guide.md";
    const head = (...args: ReadonlyArray<string>) => said(git, ["-C", top, ...args]);
    const agents = (yield* head("cat-file", "-e", `HEAD:${guide}`)).ok
      ? yield* head("show", "HEAD:AGENTS.md")
      : undefined;
    if (agents?.ok && agents.out.includes("<!-- entire-agent:begin -->")) {
      yield* log("  ok  Brain's agent guide and AGENTS.md block are committed, so every worktree's desk has them");
    } else if (yield* regular(`${top}/${guide}`)) {
      yield* log(
        `  warning  Brain's ${guide} or AGENTS.md block is not committed: desks in other worktrees miss it. Commit them on main, on their own`,
      );
    } else {
      // Setup can offer hosted sync from 0.6.0 on.
      const only = mine.version !== "" && atLeast(mine.version, "0.6.0") ? " --local-only" : "";
      yield* log(
        `  hint  Brain is not set up here (you run, in a clean main checkout: entire brain setup --no-backfill --no-daemon --no-agent-hooks${only})`,
      );
    }
    // No status, or none in 10 s, is {}: no watcher, no sync.
    const status = yield* said(cli, ["status", "--json"], { ...BOUNDED, cwd: top });
    if (!status.ok) {
      return;
    }
    const is = (filter: string) => jqOn(jq, ["-e", filter], status.out).pipe(Effect.map((ran) => ran.ok));
    if (yield* is(".onboarding.daemon.installed == true")) {
      yield* log(
        "  hint  Brain's watcher is installed: it refreshes in the background and, unless its agent is none, distills sessions daily on your tokens (you run: entire brain setup --uninstall-daemon)",
      );
    }
    if (!(yield* is('(.hosted.repo_state // "disconnected") != "disconnected"'))) {
      return;
    }
    const slug = githubSlug((yield* head("remote", "get-url", "origin")).out);
    if (slug !== "" && (yield* visibility(slug)) === "PUBLIC") {
      yield* log(
        `  warning  Brain syncs this repo's memories to Entire, and ${slug} is public: memories distilled from private checkpoints may be readable there (you run: entire brain disconnect)`,
      );
    }
  });

  // Entire in the repo doctor runs from: what desks need for
  // their sessions to be captured, and where the transcripts go. Silent
  // outside an Entire repo. Never a failure: whoever clones may not use it.
  const entire = Effect.fn(function* (agent: string) {
    const git = yield* found("git");
    const toplevel = git === undefined ? undefined : yield* said(git, ["rev-parse", "--show-toplevel"]);
    if (git === undefined || !toplevel?.ok || !(yield* regular(`${toplevel.out}/.entire/settings.json`))) {
      return;
    }
    const top = toplevel.out;
    yield* log("");
    yield* log(`Entire (${top}):`);
    // git_backend_entire_capture; with no jq, bash's reads nothing, so off too.
    const jq = yield* found("jq");
    if (jq === undefined || !(yield* entireCapture(top))) {
      return yield* log("  ok  off here (enabled: false)");
    }
    const read = (...args: ReadonlyArray<string>) => jqOn(jq, args);
    const [own, local] = [`${top}/.entire/settings.json`, `${top}/.entire/settings.local.json`] as const;
    const files = (yield* regular(local)) ? [own, local] : [own];
    const cli = yield* found("entire");
    if (cli === undefined) {
      return yield* log(
        "  missing  entire, so its git hooks skip and nothing is captured (https://docs.entire.com/installation)",
      );
    }
    const min = minimum("entire");
    const mine = yield* versionOf(cli, min);
    yield* log(
      mine.ok
        ? `  ok  entire ${mine.version}`
        : `  old  entire ${mine.shown}; bercail needs ${min}: older ones refuse the --no-auto-merge that keeps a repository default from switching auto-merge on for a trail create or link (update it: bercail tool update entire --path <its path>)`,
    );
    const where = yield* said(git, ["rev-parse", "--path-format=absolute", "--git-path", "hooks"]);
    const hooks = where.ok ? where.out : "";
    // grep -qs: a hook that cannot be read is gone too. No folder, no reads.
    const gone: Array<string> = [];
    for (const hook of hooks === "" ? [] : ENTIRE_HOOKS) {
      const bytes = yield* fs.readFile(`${hooks}/${hook}`).pipe(Effect.orElseSucceed(() => new Uint8Array()));
      if (!Buffer.from(bytes).includes("# Entire CLI hooks")) {
        gone.push(hook);
      }
    }
    yield* log(
      hooks === ""
        ? "  unknown  Entire's git hooks: git rev-parse --git-path hooks failed (git 2.31 or newer names the folder)"
        : gone.length === 0
          ? `  ok  git hooks in ${hooks}`
          : `  missing  Entire's ${gone.join(" ")} hook in ${hooks}, so commits are not linked to sessions (you run: entire configure --force)`,
    );
    const extension = ".pi/extensions/entire/index.ts";
    yield* log(
      (yield* said(git, ["-C", top, "ls-files", "--error-unmatch", extension])).ok
        ? "  ok  Pi extension committed, so every worktree's desk has it"
        : (yield* regular(`${top}/${extension}`))
          ? `  warning  ${extension} is not committed: desks in new worktrees go uncaptured`
          : "  missing  Entire's Pi extension: desks go uncaptured (you run: entire agent add pi, then commit it)",
    );
    // pi_project_trust: the closest saved decision, unknown when trust.json
    // cannot be read, else Pi's default, then Bash's "ask" after whatever a
    // failing jq printed.
    const saved = yield* read("-r", "--arg", "d", top, PI_TRUST, `${agent}/trust.json`);
    let trust = saved.ok ? saved.out : (yield* fs.exists(`${agent}/trust.json`)) ? "unknown" : "";
    if (trust === "") {
      const fallback = yield* read("-r", '.defaultProjectTrust // "ask"', `${agent}/settings.json`);
      trust = captured(`${fallback.stdout}${fallback.ok ? "" : "ask"}`);
    }
    yield* log(
      ["true", "always"].includes(trust)
        ? `  ok  Pi trusts ${top}, so desks load the extension`
        : `  warning  Pi does not trust ${top} (${trust}): desks skip Entire's extension. Trust it with /trust in a Pi there`,
    );
    yield* log(
      (yield* said(cli, ["auth", "status"], { ...BOUNDED, silent: true })).ok
        ? "  ok  logged in to Entire"
        : "  hint  not logged in to Entire; only trails need it (you run: entire login)",
    );
    yield* brain(git, jq, top);

    const merged = yield* read("-s", "reduce .[] as $s ({}; . * $s)", ...files);
    const settings = merged.ok ? merged.out : "{}";
    const ask = (flag: string, filter: string) => jqOn(jq, [flag, filter], settings);
    const is = (filter: string) => ask("-e", filter).pipe(Effect.map((ran) => ran.ok));
    if (!(yield* is('.commit_linking == "always"'))) {
      yield* log(
        `  hint  commit_linking is ${(yield* ask("-r", '.commit_linking // "prompt"')).out}: a person's commit waits 15 s on Entire's prompt. Set "commit_linking": "always" in .entire/settings.json`,
      );
    }
    if (!(yield* is(".telemetry != true"))) {
      yield* log('  hint  telemetry is on, for everyone who clones. Set "telemetry": false in .entire/settings.json');
    }
    if (!(yield* is(".redaction.pii.enabled == true"))) {
      yield* log(
        "  hint  PII redaction is off: emails and phone numbers stay in transcripts. Set redaction.pii.enabled in .entire/settings.json",
      );
    }
    if (yield* is(".strategy_options.push_sessions == false")) {
      return yield* log("  ok  checkpoints stay in this clone (push_sessions: false)");
    }
    // Where checkpoints go, and its GitHub repo when it has one.
    const [dest, slug] = (yield* is(".strategy_options.checkpoint_remote"))
      ? yield* ask("-r", String.raw`.strategy_options.checkpoint_remote | "\(.provider):\(.repo)"`).pipe(
          Effect.map((ran) => (ran.ok ? ran.out : "an unreadable checkpoint_remote")),
          Effect.map((to) => [to, to.startsWith("github:") ? to.slice("github:".length) : ""] as const),
        )
      : yield* said(git, ["-C", top, "remote", "get-url", "origin"]).pipe(
          Effect.map(({ out }) => [`origin (${out})`, githubSlug(out)] as const),
        );
    const seen = slug === "" ? "" : yield* visibility(slug);
    yield* log(
      seen === "PUBLIC"
        ? `  warning  checkpoints (full agent transcripts) go to ${dest}, which is public. Set strategy_options.checkpoint_remote to a private repo, or push_sessions: false`
        : seen === "PRIVATE" || seen === "INTERNAL"
          ? `  ok  checkpoints go to ${dest}, which is ${seen.toLowerCase()}`
          : `  unknown  checkpoints go to ${dest}; check that it is private before you push (they are full agent transcripts)`,
    );
  });

  // A failed auto-start can replace even the generated config. Trust the actual
  // listener, not the port in that file, and never dial a guessed endpoint.
  const lostPointers = Effect.fn(function* (store: string, jq: string) {
    const lsof = yield* found("lsof");
    const ps = yield* found("ps");
    if (!lsof || !ps) {
      return;
    }
    const local = `((.dolt_server_host // "") | IN("", "localhost", "127.0.0.1")) and
      (.dolt_server_port // 0) == 0 and (.dolt_server_socket // "") == "" and (.dolt_data_dir // "") == ""`;
    if (!(yield* jqOn(jq, ["-e", local, `${store}/metadata.json`])).ok) {
      return;
    }
    const dirs = yield* said(lsof, ["-w", "-a", "-c", "/^dolt$/", "-d", "cwd", "-Fpcn"], BOUNDED);
    const matches = Array.from(dirs.out.matchAll(/^p([1-9]\d*)\ncdolt\nn(.+)$/gm)).filter(
      (m) => m[2] === `${store}/dolt`,
    );
    const pid = matches[0]?.[1];
    if (!dirs.ok || !pid || matches.length !== 1) {
      return;
    }
    const args = yield* said(ps, ["-ww", "-p", pid, "-o", "args="], BOUNDED);
    if (!args.ok || !args.out.endsWith(`dolt sql-server --config ${store}/dolt-server-config.yaml`)) {
      return;
    }
    const tcp = yield* said(lsof, ["-w", "-nP", "-a", "-p", pid, "-iTCP", "-sTCP:LISTEN", "-Fpcn"], BOUNDED);
    const listener = /^p(\d+)\ncdolt\nn127\.0\.0\.1:([1-9]\d{0,4})$/.exec(tcp.out);
    const port = listener?.[2];
    if (!tcp.ok || listener?.[1] !== pid || !port || Number(port) > 65_535) {
      return;
    }
    const pointer = (ext: string) => {
      const file = `${store}/dolt-server.${ext}`;
      return fs.lstat(file).pipe(
        Effect.flatMap((info) =>
          info.type === "File" && info.size < 32n ? fs.readFileString(file) : Effect.succeed(""),
        ),
        Effect.map((s) => s.trim()),
        Effect.orElseSucceed(() => ""),
      );
    };
    if ((yield* pointer("pid")) !== pid || (yield* pointer("port")) !== port) {
      return `  broken  Dolt PID ${pid} listens on 127.0.0.1:${port} in ${store}/dolt, but dolt-server.pid or dolt-server.port is missing or stale.
  Pause bd clients. Verify PID, cwd and listener again, then run BEADS_DOLT_SERVER_PORT=${port} BEADS_DOLT_AUTO_START=false bd dolt status --json.
  Confirm the database and a known issue. Keep matching files. Set a wrong PID aside only if gone, a wrong port only if unused. If unsure, use the overrides instead.
  Restore only absent files (port ${port} first, PID ${pid}, mode 600). Never overwrite. See docs/install.md.`;
    }
  });

  // Probe the main checkout as Shep sees it. An ordinary bd read would start a stopped server.
  const beads = Effect.gen(function* () {
    const env = Object.fromEntries(
      Object.entries(yield* (yield* Env).vars).filter(([key]) => !/^(BD_|BEADS_(?!ACTOR$)|GIT_)/.test(key)),
    );
    const git = yield* found("git");
    // git_backend_main: the first worktree git lists, as pwd -P names it.
    const list = git === undefined ? undefined : yield* said(git, ["worktree", "list", "--porcelain"], { env });
    const first = /^worktree (.*)$/m.exec(list?.out ?? "")?.[1] ?? "";
    if (!first) {
      return;
    }
    const main = yield* fs.realPath(first).pipe(Effect.orElseSucceed(() => ""));
    const metadata = `${main}/.beads/metadata.json`;
    if (main === "" || !(yield* regular(metadata))) {
      return;
    }
    yield* log("");
    yield* log(`Beads (${main}):`);
    const jq = yield* found("jq");
    const filter = 'select(length == 1) | .[0] | objects | .dolt_mode | if . == null then "" else ascii_downcase end';
    const read = jq === undefined ? undefined : yield* jqOn(jq, ["-er", "-s", filter, metadata]);
    if (!read?.ok) {
      return yield* log("  unknown  Beads' mode: .beads/metadata.json is not a JSON object with a text dolt_mode");
    }
    const mode = read.out;
    if (mode !== "server") {
      return yield* log(`  ok  dolt_mode ${mode || "embedded"}; doctor checks a Dolt server only in server mode`);
    }
    const bd = yield* found("bd");
    if (bd === undefined) {
      return yield* fail("  missing  bd, so the Dolt server is not checked");
    }
    const lost = jq === undefined ? undefined : yield* lostPointers(`${main}/.beads`, jq);
    if (lost) {
      return yield* fail(lost);
    }
    // With auto-start off, bd 1.4 status pings SQL. bd dolt test only checks the port.
    const status = yield* said(bd, ["dolt", "status", "--json"], {
      ...BOUNDED,
      cwd: main,
      env: { ...env, BEADS_DOLT_AUTO_START: "false" },
    });
    const up = status.ok && jq !== undefined && (yield* jqOn(jq, ["-e", ".running == true"], status.out)).ok;
    yield* up
      ? log("  ok  the Dolt server answers SQL (bd dolt status)")
      : (yield* found("dolt")) === undefined
        ? fail("  missing  dolt, and the Dolt server is not answering (for local data, install Dolt 2.6.0 or newer)")
        : fail(
            "  unreachable  the Dolt server is not answering (check the endpoint and existing data before bd dolt start)",
          );
  });

  // Each folder a run left behind, with its size. A lease
  // .<pid> in the root, a folder of yours alone, is a leftover's once ps finds
  // no such process and no other process of yours has the folder as TMPDIR.
  // Doctor removes nothing.
  const scratch = Effect.gen(function* () {
    const root = (yield* variable("BERCAIL_SCRATCH_ROOT")) ?? `/var/tmp/bercail-${host.uid}`;
    yield* log("");
    yield* log("Scratch (each agent's TMPDIR):");
    const is = (file: string, type: FileSystem.File.Type) =>
      fs.lstat(file).pipe(
        Effect.map((info) => info.type === type),
        Effect.orElseSucceed(() => false),
      );
    // _scratch_root_ok: not a link, and no group or other write.
    const info = yield* Effect.option(fs.lstat(root));
    const ok = Option.exists(info, (at) => at.type === "Directory" && mine(at) && (at.mode & 0o022) === 0);
    if (Option.isSome(info) && !ok) {
      return yield* log(
        `  invalid  ${root} is a link or not yours alone, so agents run without scratch (remove it; the next agent makes it)`,
      );
    }
    const names = ok ? yield* fs.readDirectory(root).pipe(Effect.orElseSucceed(() => [])) : [];
    // Without grep, never held, as before the port.
    const [ps, grep, du] = [yield* found("ps"), yield* found("grep"), yield* found("du")];
    const processes = yield* Processes;
    let leftover = false;
    // The glob .[0-9]* in its order, the leases among them.
    for (const pid of names.flatMap((name) => /^\.([0-9]+)$/.exec(name)?.[1] ?? []).sort()) {
      const dir = `${root}/${pid}`;
      if (
        !(yield* is(`${root}/.${pid}`, "File")) ||
        !(yield* is(dir, "Directory")) ||
        (ps !== undefined && (yield* said(ps, ["-p", pid])).ok) ||
        (grep !== undefined &&
          (yield* processes.inEnvironment(`TMPDIR=${dir}`).pipe(Effect.orElseSucceed(() => false))))
      ) {
        continue;
      }
      // $(du -sh DIR | cut -f1): each line's first field.
      const sized = du === undefined ? "" : (yield* said(du, ["-sh", dir])).out;
      const size = sized.split("\n").map((line) => line.split("\t")[0]);
      yield* log(`  leftover  ${dir} (${size.join("\n") || "?"}; bercail scratch sweep removes it)`);
      leftover = true;
    }
    if (!leftover) {
      yield* log(`  ok  no leftover scratch in ${root}`);
    }
  });

  // ${XDG_STATE_HOME:-$HOME/.local/state}, where the sweep's record and the test slots are.
  const stateHome = Effect.map(variable("XDG_STATE_HOME"), (dir) => dir ?? `${paths.home}/.local/state`);

  // The temp dir's use against its size, as df and numfmt
  // give them, and the last sweep of it, as jq reads its record.
  const scratchTmp = Effect.gen(function* () {
    const root = (yield* variable("BERCAIL_TMP_ROOT")) ?? "/tmp";
    yield* log("");
    yield* log(
      `Temp dir (${root}; each recorded desk's start and end sweeps your entries older than ${SCRATCH_TMP_DAYS} days):`,
    );
    const df = yield* found("df");
    const table = df === undefined ? "" : (yield* said(df, ["-k", "--output=used,size", root])).stdout;
    // read -r used size on df's last line, when a line break ends it. No line
    // for a df with no number: macOS's has no --output.
    const row = /(?:^|\n)[ \t]*([0-9]+)[ \t]+([0-9]+)[ \t]*\n$/.exec(table.replaceAll("\0", ""));
    const [used, size] = [decimal(row?.[1]), decimal(row?.[2])];
    if (size > 0n) {
      const numfmt = yield* found("numfmt");
      const iec = (kb: bigint) =>
        numfmt === undefined
          ? Effect.succeed("")
          : Effect.map(said(numfmt, ["--to=iec", "--from-unit=1024", `${kb}`]), (ran) => ran.out);
      const percent = BigInt.asIntN(64, used * 100n) / size;
      const use = `${yield* iec(used)} used of ${yield* iec(size)} (${percent}%)`;
      yield* log(
        percent >= 80n
          ? `  high  ${use}; bercail scratch sweep --dry-run --days 1 lists what a sweep would take`
          : `  ok  ${use}`,
      );
    }
    const jq = yield* found("jq");
    const record =
      jq === undefined
        ? ""
        : (yield* jqOn(jq, ["-r", "[.at, .removed, .days] | @tsv", `${yield* stateHome}/bercail/tmp-sweep.json`]))
            .stdout;
    // IFS=$'\t' read -r at removed days on its first line, when a line break
    // ends it: a run of tabs one separator, days taking the rest.
    const last = /^\t*([^\t\n]*)\t*([^\t\n]*)\t*([^\n]*?)\t*\n/.exec(record.replaceAll("\0", ""));
    yield* log(
      last
        ? `  ok  last sweep ${last[1]}: removed ${last[2]} entries older than ${last[3]} days`
        : "  none  no sweep yet (each desk's start runs one; so does bercail scratch sweep)",
    );
  });

  // Who holds a slot for heavy work and who waits for one, once a job here made
  // the folder. A waiter is one whose pid kill -0 finds, as Bash's builtin finds
  // it. Doctor removes nothing.
  const testSlots = Effect.gen(function* () {
    const dir = `${yield* stateHome}/bercail/test-slots`;
    const made = yield* fs.stat(dir).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );
    if (!made) {
      return;
    }
    yield* log("");
    const count = Option.isSome(user.records) ? (configValue(user.records.value, ["tests"], "slots") ?? "2") : "2";
    if (!/^[1-9][0-9]*$/.test(count)) {
      yield* log("Heavy work:");
      return yield* log(`  invalid  [tests] slots = ${count} (a whole number above 0)`);
    }
    yield* log(
      `Heavy work (each bercail heavy job, test runs and lint included, takes a slot; [tests] slots = ${count}):`,
    );
    const flock = yield* found("flock");
    const processes = yield* Processes;
    if (flock === undefined) {
      return yield* log("  off  no flock here, so heavy jobs do not wait for one another");
    }
    // flock -n -s -E 75 FILE true: 75 when another holds it.
    const held = (file: string) =>
      proc.run(flock, ["-n", "-s", "-E", "75", file, "true"]).pipe(
        Effect.map((ran) => ran.exitCode === 75),
        Effect.orElseSucceed(() => false),
      );
    // The held and the waiting: each file's bytes, in the glob's order.
    const shown = { held: "", waiting: "" };
    for (const name of (yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed((): Array<string> => []))).sort()) {
      const file = `${dir}/${name}`;
      const pid = name.slice(name.lastIndexOf(".") + 1);
      const word = name.startsWith("slot.") ? "held" : name.startsWith("wait.") ? "waiting" : undefined;
      if (word === undefined || !(yield* regular(file))) {
        continue;
      }
      const live =
        word === "held"
          ? yield* held(file)
          : /^[0-9]+$/.test(pid) && (yield* processes.alive(Number(pid)).pipe(Effect.orElseSucceed(() => false)));
      if (live) {
        shown[word] += yield* fs.readFile(file).pipe(
          Effect.map((bytes) => Buffer.from(bytes).toString("latin1")),
          Effect.orElseSucceed(() => ""),
        );
      }
    }
    if (captured(shown.held + shown.waiting) === "") {
      return yield* log("  ok  all free");
    }
    for (const word of ["held", "waiting"] as const) {
      const text = captured(shown[word]);
      for (const line of text === "" ? [] : text.split("\n")) {
        yield* logBytes(`  ${word}  `, Buffer.from(line, "latin1"));
      }
    }
  });

  // Each [routine.<name>] of config.toml, and what is wrong
  // with a bad one. No flock, or the loop not running, fails; a bad entry is
  // named, not a failure.
  const routines = Effect.gen(function* () {
    const entries = routineEntries(Option.getOrElse(user.records, () => []));
    if (entries.length === 0) {
      return;
    }
    yield* log("");
    yield* log(`Routines ([routine.<name>] in ${user.file}):`);
    const { dir, flock, running, line } = yield* routineLoopStatus("doctor");
    if (flock === undefined) {
      yield* fail(
        "  missing  flock: no routine runs without it; install it (util-linux on Linux, brew install flock on macOS)",
      );
    }
    yield* running ? log(`  ok  ${line}`) : fail(`  missing  ${line}`);
    for (const entry of entries) {
      // $(jq -r .name) on its entry, and _routine_label: the name as config.toml writes it.
      const bare = captured(entry.name);
      const label = /^[A-Za-z0-9_-]+$/.test(bare) ? bare : json(bare);
      if (entry.errors.length === 0) {
        const schedule =
          typeof entry.at === "string"
            ? `at ${entry.at}`
            : `every ${typeof entry.every === "string" ? entry.every : ""}`;
        yield* log(`  ok  routine ${label}: ${captured(schedule)}`);
        // What an entire-dispatch run could not fit in its dispatch: $(cat <dir>/<name>/left-out).
        const left =
          entry.run === "entire-dispatch"
            ? captured(
                yield* fs.readFile(`${dir}/${bare}/left-out`).pipe(
                  Effect.map((bytes) => Buffer.from(bytes).toString("latin1")),
                  Effect.orElseSucceed(() => ""),
                ),
              )
            : "";
        if (left !== "") {
          yield* logBytes(
            `  warning  routine ${bare}: its last dispatch left out `,
            Buffer.from(left, "latin1"),
            "; a dispatch takes at most 5 repos, in one jurisdiction",
          );
        }
      } else {
        yield* log(`  invalid  routine ${label}: ${captured(entry.errors.join("; "))}`);
      }
    }
  });

  // The person's choices: reported, not a failure.
  const conflicts = Effect.fn(function* (jq: string, keys: string, section: string, src: Buffer | undefined) {
    if (!(yield* regular(keys))) {
      return;
    }
    const ours = yield* shippedBytes(src, "bercail/keys.json", `${paths.data}/herdr-app/keys.json`);
    if (ours === undefined) {
      return;
    }
    const { stdout } = yield* proc
      .run(jq, ["-r", "-s", "--arg", "s", section, "--slurpfile", "live", keys, KEY_CONFLICTS], { stdin: ours })
      .pipe(Effect.orElseSucceed(() => ({ stdout: "" })));
    for (const line of readLines(stdout)) {
      yield* log(`  conflict  Herdr ${line}`);
    }
  });

  // Pi's keybindings.json counts when it is not empty and
  // jq reads one object in it. Its keys go to jq on stdin, ahead of Herdr's
  // keys.json, whose values before one that is no JSON still have their lines.
  const shadowed = Effect.fn(function* (jq: string, file: string, keys: string, section: string) {
    let mine = "{}";
    const info = yield* fs.stat(file).pipe(Effect.option);
    if (Option.isSome(info) && info.value.size > 0) {
      const read = yield* proc
        .run(jq, ["-e", "-c", "-s", 'select(length == 1 and (.[0] | type) == "object") | .[0]', file])
        .pipe(Effect.option);
      if (Option.isSome(read) && read.value.exitCode === 0) {
        mine = read.value.stdout.replace(/\n+$/, "");
      }
    }
    const args = ["-n", "-r", "--arg", "s", section, "--arg", "file", file, "--argjson", "def", PI_APP_KEYS];
    const { stdout } = yield* proc
      .run(jq, [...args, PI_KEYS_SHADOWED, "-", keys], { stdin: Buffer.from(mine) })
      .pipe(Effect.orElseSucceed(() => ({ stdout: "" })));
    for (const line of readLines(stdout)) {
      yield* log(`  shadowed  ${line}`);
    }
  });

  // Keep Bash's path spelling. The mod summary covers the layout and mod
  // files only; the required agent binding has its own result.
  const herdr = Effect.fn(function* (dir: string) {
    const layout = `${dir}/layouts/bercail.json`;
    let healthy = yield* regular(layout);
    yield* healthy ? log("  ok  Herdr layout bercail") : fail(`  missing  Herdr layout ${layout}`);
    const src = yield* installSource(paths.data);
    for (const rel of HERDR_APP_MOD_FILES) {
      const dest = `${dir}/${rel}`;
      const state = yield* installedState(dest, src, `bercail/${rel}`);
      if (state !== "ok") {
        healthy = false;
        yield* fail(`  ${state}  Herdr mod file ${dest}${state === "stale" ? " (run: bercail update)" : ""}`);
      }
    }
    if (healthy) {
      yield* log("  ok  Herdr mod bercail-desk");
    }
    const keys = `${dir}/keys.json`;
    const section = "layout:bercail";
    const jq = yield* found("jq");
    const bound =
      jq !== undefined &&
      (yield* proc.run(jq, ["-e", "--arg", "s", section, '.[$s]["ctrl-shift-a"] == "bercail-desk.agent"', keys]).pipe(
        Effect.map((result) => result.exitCode === 0),
        Effect.orElseSucceed(() => false),
      ));
    if (bound) {
      yield* log(`  ok  Herdr keys ${section}`);
      yield* conflicts(jq, keys, section, src);
    } else {
      yield* fail(`  missing  Herdr keys ${section} in ${keys} (run: bercail update)`);
    }
    if (jq !== undefined && paths.piAgent !== undefined && (yield* found("pi")) !== undefined) {
      yield* shadowed(jq, `${paths.piAgent}/keybindings.json`, keys, section);
    }
  });

  // herdr-app --version's first dotted number, as grep -oE finds it, run once
  // for both Herdr hints. A version banner is text; do not infer a version
  // from binary output.
  const appVersion = yield* Effect.cached(
    Effect.gen(function* () {
      const app = yield* found("herdr-app");
      const banner =
        app === undefined
          ? ""
          : yield* proc.run(app, ["--version"]).pipe(
              Effect.map((result) => result.stdout),
              Effect.orElseSucceed(() => ""),
            );
      return banner.includes("\0") ? "" : (banner.match(/[0-9]+(?:\.[0-9]+)*/g)?.find((v) => v.includes(".")) ?? "");
    }),
  );

  // The newest heading in Herdr's cached changelog,
  // and the older of herdr-app --version and the version Herdr last ran, as
  // sort -V orders them. A hint, never a failure.
  const update = Effect.fn(function* (dir: string) {
    const notes = yield* fs.readFile(`${dir}/update-notes-cache.md`).pipe(Effect.orElseSucceed(() => new Uint8Array()));
    // Only LF starts another line. A leading BOM is not part of a heading.
    const headings = new Set(
      Buffer.from(notes)
        .toString()
        .split("\n")
        .flatMap((line) => /^## \[([0-9][0-9.]*)\]/.exec(line)?.[1] ?? []),
    );
    const sort = yield* found("sort");
    if (headings.size === 0 || sort === undefined) {
      return;
    }
    const binary = yield* appVersion;
    const jq = yield* found("jq");
    // A blank line before each value keeps a BOM the decoder would drop at the
    // start; bash drops the blank lines.
    const last =
      jq === undefined
        ? ""
        : yield* proc.run(jq, ["-r", '(.last_run // empty) | "", .', `${dir}/update-notes.json`]).pipe(
            Effect.map((result) => result.stdout.replaceAll("\0", "")),
            Effect.orElseSucceed(() => ""),
          );
    const known = new Set(`${binary}\n${last}`.split("\n").filter(Boolean));
    if (known.size === 0) {
      return;
    }
    // One ordering gives both extrema. The empty line sorts first, preserving
    // a BOM belonging to a candidate when Proc decodes stdout.
    const stdin = Buffer.from(["", ...new Set([...headings, ...known]), ""].join("\n"));
    const { stdout } = yield* proc.run(sort, ["-V"], { stdin }).pipe(Effect.orElseSucceed(() => ({ stdout: "" })));
    const ordered = stdout.split("\n");
    const oldest = ordered.findIndex((v) => known.has(v));
    const newest = ordered.findLastIndex((v) => headings.has(v));
    if (oldest >= 0 && oldest < newest) {
      yield* log(
        `  hint  Herdr ${ordered[newest]} is downloaded (running ${ordered[oldest]}); restart the Herdr window to apply it`,
      );
    }
  });

  // Each copy's cloned_from in its mod.json, against the
  // main.js Herdr's installed.json names for that mod now. A hint, never a
  // failure.
  const copies = Effect.fn(function* (dir: string) {
    const installed = `${dir}/installed.json`;
    const jq = yield* found("jq");
    if (jq === undefined || !(yield* readable(installed))) {
      return;
    }
    // jq -r's stdout, each JSON value in FILE on its own, as jq reads it. A
    // blank line first keeps a BOM the decoder would drop at the start.
    const read = (filter: string, file: string, args: ReadonlyArray<string> = []) =>
      proc.run(jq, ["-r", "-n", ...args, `"", (inputs | try (${filter}) catch empty)`, file]).pipe(
        Effect.map((result) => result.stdout.replace(/^\n/, "").replaceAll("\0", "")),
        Effect.orElseSucceed(() => ""),
      );
    for (const mod of ["bercail-spaces", "bercail-agents", "bercail-pane"]) {
      const tsv = yield* read(".cloned_from | [.name, .version, .main_js] | @tsv", `${dir}/mods/${mod}/mod.json`);
      // IFS=$'\t' read -r: the first whole line, a run of tabs one separator.
      const [line = ""] = readLines(tsv);
      const [name = "", version = "", base] = line.split(/\t+/).filter(Boolean);
      if (base === undefined) {
        continue;
      }
      const now = (yield* read('.[$name]["main.js"] // empty', installed, ["--arg", "name", name])).replace(/\n+$/, "");
      if (now === "" || now === base) {
        continue;
      }
      const running = yield* appVersion;
      const sort = running === "" || running === version ? undefined : yield* found("sort");
      // The first of the two as sort -V orders them, after the blank line.
      const first =
        sort === undefined
          ? undefined
          : yield* proc.run(sort, ["-V"], { stdin: Buffer.from(`\n${running}\n${version}\n`) }).pipe(
              Effect.map((result) => result.stdout.split("\n")[1]),
              Effect.orElseSucceed(() => undefined),
            );
      yield* log(
        first === running
          ? `  hint  ${mod} is bercail's copy of Herdr ${version}'s ${name} mod and this Herdr is ${running}; update Herdr`
          : `  hint  Herdr's ${name} mod changed after ${version}; ${mod} is bercail's copy of that one and lacks the change until bercail updates it`,
      );
    }
  });

  // read_layout_review: hunk is hunk diff.
  const configuredReview = setting("layout", "review") ?? "tuicr";
  const review = configuredReview === "hunk" ? "hunk diff" : configuredReview;

  const mode = yield* fs.readFileString(paths.join(paths.data, "install-mode")).pipe(Effect.orElseSucceed(() => ""));
  if (mode.replace(/(\r?\n)+$/, "") === "client") {
    yield* log(`bercail doctor (v${manifest.version}, client install)`);
    yield* log("");
    yield* log("Dependencies:");
    for (const cmd of ["herdr-app", "hc", "jq"]) {
      yield* present(cmd);
    }
    yield* log("");
    if (paths.herdrApp === undefined) {
      yield* log("  unchecked  the Herdr app and the backend: not in this build yet");
      return failures > 0;
    }
    yield* log("Herdr app:");
    yield* herdr(paths.herdrApp);
    yield* log("");
    yield* log("Backend:");
    yield* backend;
    return failures > 0;
  }

  yield* log(`bercail doctor (v${manifest.version})`);
  yield* log("");
  yield* log(`Platform: ${yield* host.name}`);
  yield* log("");
  yield* log("Dependencies:");
  for (const cmd of ["herdr-app", "hc", "git", host.worktrunk, "bd", "fzf", "jq", "bgrep"]) {
    yield* cmd === host.worktrunk ? versioned(cmd, minimum("worktrunk")) : present(cmd);
  }
  if ((yield* found("herdr-app")) === undefined && (yield* found("herdr")) !== undefined) {
    yield* log("  wrong  herdr is the Herdr terminal; bercail needs the Herdr app (herdr-app) from https://herdr.dev");
  }
  const [reviewBin = ""] = review.split(" ");
  yield* reviewBin === "tuicr" || reviewBin === ""
    ? versioned("tuicr", minimum("tuicr"), "review")
    : configured(reviewBin, "review");
  yield* present("pi", "missing  pi (the desk agent; mise use -g pi)");
  yield* statechart;

  yield* log("");
  yield* log("Integration:");
  yield* (yield* ShellProfile).rcFile.pipe(
    Effect.flatMap((rc) =>
      fs.readFileString(rc).pipe(
        Effect.map((text) => text.includes(MARKER)),
        Effect.orElseSucceed(() => false),
        Effect.flatMap((ok) => (ok ? log(`  ok  marker block in ${rc}`) : fail(`  missing  marker block in ${rc}`))),
      ),
    ),
    Effect.catchTag("Unsupported", (error) => log(`  unsupported  shell marker block: ${error.message}`)),
  );
  if (Option.isSome(user.records)) {
    yield* log(`  ok  ${user.file} (review=${review})`);
    for (const line of problems(user.records.value)) {
      yield* log(`  ${line}`);
    }
  } else {
    yield* fail(`  missing  ${user.file}`);
  }
  if (paths.worktrunkHelper !== undefined) {
    yield* helper(paths.worktrunkHelper);
  }
  if (paths.herdrApp !== undefined) {
    yield* herdr(paths.herdrApp);
    yield* update(paths.herdrApp);
    yield* copies(paths.herdrApp);
  }
  if (paths.agentSkills !== undefined) {
    // lib/skills.sh's PI_SKILLS_DIR, whatever PI_CODING_AGENT_DIR says.
    yield* skills(paths.agentSkills, `${paths.home}/.pi/agent/skills`);
  }
  const hyprland = yield* Effect.serviceOption(Hyprland);
  if (Option.isSome(hyprland)) {
    yield* hypr(hyprland.value);
  }
  if (paths.piAgent !== undefined) {
    yield* bstackPi(paths.piAgent);
  }
  // herdr-core's folder: an OS whose hc this doctor asks, not Windows yet.
  if (paths.herdrTemplates !== undefined) {
    yield* deskPi;
    yield* runtime;
    yield* exaKey;
    yield* deskSecrets;
    yield* deskRestore;
    yield* todos;
    if (paths.piAgent !== undefined) {
      yield* entire(paths.piAgent);
    }
    yield* beads;
    yield* scratch;
    yield* scratchTmp;
    yield* testSlots;
    yield* routines;
  } else {
    yield* log(
      "  unchecked  the Herdr app, skills, bstack, desks, todos, Entire, scratch, the temp dir, test slots and routines: not in this build yet",
    );
  }
  return failures > 0;
});

export const doctor = Command.make("doctor", {}, () =>
  sections.pipe(Effect.flatMap((failed) => (failed ? Effect.fail(new DoctorFailed()) : Effect.void))),
).pipe(Command.withDescription("Check dependencies and integration"));

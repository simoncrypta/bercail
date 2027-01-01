// bercail land WORKTREE: check the description, commit the staged tree with its
// text, and start the background wait for its CI in an hc terminal (land --wait,
// src/landWait.ts). The land card's ask and worker are src/landCard.ts.
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import type { Schema } from "effect";
import { Console, Effect, FileSystem, Stdio, Stream } from "effect";
import { readEnv, repeatBdRead } from "./bd.ts";
import { Failed, ExitWith } from "./commands/failed.ts";
import { quoted } from "./desk/resume.ts";
import { baseMoved, DESC_FILE, meta, mergeHeads, policyAt, printed, styleOf, trunkRefs } from "./describe.ts";
import { childEnv, git, gitOk, gitOut } from "./git.ts";
import { at, isJsonObject, jsonOf, messageOf } from "./json.ts";
import { landUnchecked, noCi } from "./landWait.ts";
import type { Env } from "./platform/capabilities.ts";
import { Paths, Proc } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";
import { policyJson } from "./policy.ts";
import { gitBackend, isFile, mainCheckout, trunk as trunkOf } from "./repo.ts";
import { shepQuestion } from "./shepQuestion.ts";

// lib/common.sh's BERCAIL_UPSTREAM.
export const UPSTREAM = "https://github.com/simoncrypta/bercail";

// One line on stderr.
export const err = (text: string) => Console.error(`bercail land: ${text}`);
// err, then exit 1.
export const stop = (text: string) => err(text).pipe(Effect.andThen(Effect.fail(new Failed())));

// TEXT on stdout, through its own stream.
const write = (text: string) =>
  Stdio.Stdio.use((stdio) => Stream.make(Buffer.from(text)).pipe(Stream.run(stdio.stdout({ endOnDone: false }))));
// printf to stdout, through its own stream: a write that fails fails land, as
// bash's printf did under set -e.
export const say = (text: string) =>
  write(text).pipe(Effect.catch((error) => stop(`cannot write to stdout: ${messageOf(error.cause ?? error)}`)));

// $(...)'s text: the last line breaks dropped.
export const captured = (text: string) => text.replace(/\n+$/, "");
// $(git ...) under set -e: what it printed, or land stops with git's status.
export const must = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const ran = yield* git(args);
    if (ran.exitCode !== 0) {
      return yield* new ExitWith({ code: ran.exitCode });
    }
    return captured(ran.stdout.replaceAll("\0", ""));
  });
// The text as bash's mapfile -t reads it: one element a line.
export const mapfile = (text: string) => (text === "" ? [] : text.replace(/\n$/, "").split("\n"));
// A JSON value as jq read it; undefined where jq stopped on an error.
export type Json = Schema.Json | undefined;
// jq -r's text of one output: a string as it is, anything else as JSON, pretty.
export const jqRaw = (value: Json) => (typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2));
// jq's `A // B`: B when A is missing, null or false.
export const or = (value: Json, fallback: Schema.Json): Json =>
  value === undefined || value === null || value === false ? fallback : value;
// jq's .key on a value it did not check: null on null, an error on anything but an object.
export const field = (value: Json, key: string): Json =>
  value === null ? null : isJsonObject(value) ? (value[key] ?? null) : undefined;
// jq's .[]? : an array's items, an object's values, nothing for anything else.
const items = (value: Json): ReadonlyArray<Schema.Json> =>
  Array.isArray(value) ? (value as ReadonlyArray<Schema.Json>) : isJsonObject(value) ? Object.values(value) : [];
// bash's ${s:0:n}: characters.
export const chars = (s: string, n: number) => Array.from(s).slice(0, n).join("");

// _desc_root: the checkout's top, or describe's word that it is none.
export const descRoot = (dir: string) =>
  Effect.gen(function* () {
    const top = yield* gitOut(["-C", dir, "rev-parse", "--show-toplevel"], { quiet: true });
    if (!top.ok) {
      yield* Console.error(`bercail describe: ${dir} is not a git checkout`);
      return yield* new Failed();
    }
    return top.out;
  });

// NAME is a branch name as written. check-ref-format --branch
// also expands @{-1}, which a push destination cannot.
export const branchOk = (name: string) =>
  Effect.gen(function* () {
    const read = yield* gitOut(["check-ref-format", "--branch", name], { quiet: true });
    return read.ok && !name.startsWith("-") && read.out === name;
  });

// Why the wait cannot read CI on branch CI, or nothing.
export const ciBad = (ci: string, full: boolean, trunk: string, backend: string) => {
  if (backend === "entire") {
    return "--ci-branch is for a CI wait, and an Entire repo's trail gates decide";
  }
  if (ci === trunk) {
    return `--ci-branch ${ci} is the trunk: pushing the commit there lands it before its CI`;
  }
  if (full && !ci.startsWith("bercail-land/")) {
    return `--ci-branch ${ci} is not under bercail-land/, where land's CI runs`;
  }
  return "";
};

// 0 when ROOT is bercail's own repo landing straight to its trunk
// on gh, 1 when not, 2 with why when it cannot tell, which is never a no. Read
// from the main checkout's policy and origin's push URL, never the desk's files.
export const landFull = (root: string, backend: string) =>
  Effect.gen(function* () {
    const github = UPSTREAM.replace(/^https:\/\/github\.com\//, "");
    // Exit 2 is no origin at all; any other failure is a config git could not read.
    const ran = yield* git(["-C", root, "remote", "get-url", "--push", "--all", "origin"], { quiet: true });
    const out = captured(ran.stdout + ran.stderr);
    if (ran.exitCode === 2) {
      return { rc: 1 } as const;
    }
    if (ran.exitCode !== 0) {
      return {
        rc: 2,
        why: `git could not read origin's push URL in ${root} (${out.replaceAll("\n", " ")})`,
      } as const;
    }
    const urls = out.split("\n");
    const ours = urls
      .map((url) => url.replace(/\/$/, "").replace(/\.git$/, ""))
      .filter((url) =>
        [`https://github.com/${github}`, `git@github.com:${github}`, `ssh://git@github.com/${github}`].includes(url),
      );
    if (ours.length === 0) {
      return { rc: 1 } as const;
    }
    if (urls.length !== 1) {
      return {
        rc: 2,
        why: `origin pushes to ${urls.length} URLs, one of them ${github}'s: land waits on one pushed ref, so give origin one push URL`,
      } as const;
    }
    const main = yield* mainCheckout(root);
    const policy = main === undefined ? undefined : yield* policyJson(main);
    if (policy === undefined || "error" in policy) {
      return { rc: 2, why: `the policy of ${github}'s main checkout cannot be read` } as const;
    }
    return { rc: backend === "gh" && policy.json.policy.integrate === "direct" ? 0 : 1 } as const;
  });

// How the workflow file BYTES (latin1) filters the branches
// its push trigger runs on: any, none, or branches then one pattern a line.
// Anything else, or a shape of on: not read here (multi-line, anchored,
// escaped, block-scalar YAML), is maybe, which land takes as a run. Paths
// filters are not read: they can only stop a run the branches let through.
// It reads bytes, not characters.
export const pushFilter = (bytes: string) => {
  let odd = false;
  let on = false;
  let push = false;
  let inon = false;
  let inpush = false;
  let seen1 = 0;
  let c1 = 0;
  let c2 = 0;
  let cur = "";
  let bad = false;
  let flow = false;
  let item = false;
  let k = "";
  let v = "";
  let raw = "";
  let line0 = "";
  const seen = new Set<string>();
  const list = new Map<string, string>();
  const unq = (given: string) => {
    let s = given.replace(/^[ \t]+/, "").replace(/[ \t]+$/, "");
    if (/^".*"$/s.test(s) || /^'.*'$/s.test(s)) {
      s = s.slice(1, -1);
    }
    if (/["'\\]/.test(s)) {
      bad = true;
    }
    return s;
  };
  const add = (key: string, value: string) => {
    seen.add(key);
    if (flow) {
      const inner = value.slice(1, Math.max(1, value.length - 1));
      for (const part of inner === "" ? [] : inner.split(",")) {
        if (unq(part) !== "") {
          list.set(key, `${list.get(key) ?? ""}${unq(part)}\n`);
        }
      }
    } else if (value !== "") {
      list.set(key, `${list.get(key) ?? ""}${value}\n`);
    }
    if (bad) {
      odd = true;
    }
  };
  // A line of on:, its events or push in a shape not read here.
  const check = () => {
    if (
      bad ||
      /(^[ \t]*(-[ \t]+)?|[:,[{][ \t]*)[&*!]|^[ \t]*<<|[-:][ \t]*[|>][-+0-9]*$|[\t\r]/.test(line0) ||
      (!item && k === "") ||
      (flow && !raw.endsWith("]")) ||
      (raw.startsWith("{") && !raw.endsWith("}")) ||
      (item && /: /.test(v))
    ) {
      odd = true;
    }
  };
  const records = bytes === "" ? [] : (bytes.endsWith("\n") ? bytes.slice(0, -1) : bytes).split("\n");
  for (const record of records) {
    // A control character, or a YAML line break beyond LF (NEL, LS, PS), splits lines unseen here.
    line0 = record.replace(/\r$/, "");
    if (
      Array.from(line0).some(
        (c) => (c >= "\u0001" && c <= "\u0008") || (c >= "\u000b" && c <= "\u001f") || c === "\u007f",
      ) ||
      ["\u00c2\u0085", "\u00e2\u0080\u00a8", "\u00e2\u0080\u00a9"].some((nl) => line0.includes(nl))
    ) {
      odd = true;
    }
    line0 = line0.replace(/(^|[ \t])#.*$/s, "");
    if (/^[ \t]*$/.test(line0) || /^(---|\.\.\.)/.test(line0)) {
      continue;
    }
    // An indented root, and the escapes inside a quote, are not read here either.
    if (seen1++ === 0 && /^[ \t]/.test(line0)) {
      odd = true;
    }
    if (/''|\\"/.test(line0)) {
      odd = true;
    }
    let line = line0.replace(/^ +/, "");
    const ind = line0.length - line.length;
    bad = false;
    item = false;
    if (/^-( |$)/.test(line)) {
      item = true;
      line = line.slice(2);
    }
    k = "";
    v = line;
    const colon = line.indexOf(":") + 1;
    if (!item && colon > 0 && (colon === line.length || line[colon] === " ")) {
      k = unq(line.slice(0, colon - 1));
      v = line.slice(colon);
    }
    // A flow list is told from a quoted scalar before its quotes go.
    raw = v.replace(/^[ \t]+/, "").replace(/[ \t]+$/, "");
    flow = raw.startsWith("[");
    v = flow ? raw : unq(raw);
    // Anywhere in the file: a quote or flow list left open, a top-level line that is no key,
    // or a second on: could be a multi-line scalar that shows an on: that is not one.
    if (
      ((k !== "" || item) &&
        ((raw.startsWith('"') && !/."$/s.test(raw)) ||
          (raw.startsWith("'") && !/.'$/s.test(raw)) ||
          (flow && !raw.endsWith("]")))) ||
      (ind === 0 && !item && k === "") ||
      (ind === 0 && k === "on" && on)
    ) {
      odd = true;
    }
    if (ind === 0 && !(inon && item)) {
      inon = false;
    }
    if (ind === 0 && k === "on") {
      on = inon = true;
      c1 = -1;
    }
    if (!inon) {
      continue;
    }
    if (ind === 0 && !item) {
      check();
      if (raw.startsWith("{")) {
        odd = true;
      } else if (v === "") {
        continue;
      } else {
        add("on", v);
        push = /\npush\n/.test(`\n${list.get("on") ?? ""}`);
        if (!/^([a-z_]+\n)+$/.test(list.get("on") ?? "")) {
          odd = true;
        }
      }
      inon = false;
      continue;
    }
    if (c1 < 0) {
      c1 = ind;
    }
    if (ind <= c1) {
      check();
      inpush = false;
      cur = "";
      c2 = -1;
      // An event name GitHub could know; any other token is not read here.
      if (!/^[a-z_]+$/.test(item ? v : k)) {
        odd = true;
      }
      if (item) {
        if (v === "push") {
          push = true;
        }
        continue;
      }
      if (k !== "push") {
        continue;
      }
      push = inpush = true;
      if (v !== "" && v !== "null" && v !== "~" && v !== "{}") {
        odd = true;
      }
      continue;
    }
    if (!inpush) {
      continue;
    }
    check();
    if (c2 < 0 && !item) {
      c2 = ind;
    }
    if (!item && ind === c2) {
      cur = k;
      add(cur, v);
      continue;
    }
    if (item && cur !== "" && ind >= c2) {
      add(cur, v);
    }
  }
  if (odd || !on) {
    return "maybe\n";
  }
  if (!push) {
    return "none\n";
  }
  if (seen.has("branches-ignore")) {
    return "maybe\n";
  }
  if (seen.has("branches")) {
    const branches = list.get("branches") ?? "";
    return /(^|\n)[^!\n]/.test(branches) ? `branches\n${branches}` : "maybe\n";
  }
  return seen.has("tags") || seen.has("tags-ignore") ? "none\n" : "any\n";
};

// UTF-8 text from latin1 bytes, as a UTF-8 locale's bash reads them.
const utf8 = (bytes: string) => Buffer.from(bytes, "latin1").toString("utf8");

// Why no workflow in TREE runs on a push to REF, where
// land's wait reads push runs, with the filter to widen, or nothing. It refuses
// only what it can prove: each workflow has no push trigger for branches, or
// each pattern of its push branches that is not a ! exclusion starts, before
// any glob character, with text that a push to REF cannot (a <sha> in REF, a
// commit not made yet, is unknown text). A workflow it cannot read counts as one
// that runs. A stack needs a candidate workflow at each end (ci.yml for full).
export const noPushCi = (root: string, tree: string, ref: string, trunk: string, stack?: "full" | "normal") =>
  Effect.gen(function* () {
    const at = ref.indexOf("<sha>");
    const known = Array.from(at < 0 ? ref : ref.slice(0, at));
    const listed = yield* git(["-C", root, "ls-tree", "-z", tree, ".github/workflows/"], {
      quiet: true,
    });
    // read -d '': each path its NUL ends.
    const paths = listed.stdout.split("\0").slice(0, -1);
    let said = "";
    for (const entry of paths) {
      const path = entry.slice(entry.indexOf("\t") + 1);
      if (stack === "full" ? path !== ".github/workflows/ci.yml" : !/\.ya?ml$/.test(path)) {
        continue;
      }
      const blob = yield* git(["-C", root, "cat-file", "blob", `${tree}:${path}`], {
        quiet: true,
        stdoutEncoding: "latin1",
      });
      if (stack && (listed.exitCode || !entry.startsWith("100") || blob.exitCode)) {
        continue;
      }
      const f = mapfile(utf8(pushFilter(blob.stdout)));
      const kind = f[0] ?? "maybe";
      const name = path.slice(path.lastIndexOf("/") + 1);
      if (kind === "none") {
        said += `; ${name} has no push trigger for branches`;
        continue;
      }
      if (kind !== "branches") {
        return "";
      }
      const patterns = f.slice(1);
      for (const pat of patterns) {
        if (pat.startsWith("!")) {
          continue;
        }
        // Its literal start; a ? or + makes the character before it optional or repeated.
        const all = Array.from(pat);
        const stopAt = all.findIndex((c) => "*?+[\\".includes(c));
        let lit = stopAt < 0 ? all : all.slice(0, stopAt);
        if (stopAt >= 0 && !"*[\\".includes(all[stopAt] ?? "")) {
          lit = lit.slice(0, -1);
        }
        const n = Math.min(lit.length, known.length);
        if (lit.slice(0, n).join("") === known.slice(0, n).join("")) {
          return "";
        }
      }
      said += `; ${name} runs on pushes to ${patterns.join(", ")}`;
    }
    if (said === "") {
      return stack ? `no workflow found for ${ref} in ${tree}: land alone` : "";
    }
    const pat = ref.includes("<sha>") ? "'bercail-land/**'" : `'${ref}'`;
    return `no workflow in .github/workflows runs on a push to ${ref}, where land's wait reads CI${said}. Add ${pat} to a push branches filter, in this change or on ${trunk} first, or land with a --ci-branch one of them takes other than ${trunk}`;
  });

// A JSON value's lines, as a stream jq reads one line at a time and stops at
// the first it cannot parse: the values before it. jq skips a BOM
// only at the input's start, which reading the file already dropped.
const jsonLines = (text: string) =>
  Effect.gen(function* () {
    const values: Array<unknown> = [];
    for (const line of text.split("\n")) {
      if (line.startsWith("\uFEFF")) {
        break;
      }
      // jq skips JSON's whitespace; a line break ends the line already.
      if (/^[ \t\r]*$/.test(line)) {
        continue;
      }
      const value = yield* jsonOf(line);
      if (value === undefined) {
        break;
      }
      values.push(value);
    }
    return values;
  });

// _shep_bd_issue with SHEP_BD_WAIT=10: the issue as bd prints it
// from DIR, one JSON object, 1 when bd answers that it has no such issue, or
// bd's own error on stderr and 2 (124 when it ran out of time). _shep_bd's
// env: no inherited store or git addressing; BEADS_ACTOR stays.
const bdIssue = (dir: string, id: string) =>
  Effect.gen(function* () {
    const vars = yield* childEnv;
    const env = Object.fromEntries(
      Object.entries(vars).filter(([key]) => !/^(BD_|BEADS_|GIT_)/.test(key) || key === "BEADS_ACTOR"),
    );
    const ran = yield* (yield* Proc)
      .run("bd", ["show", id, "--json"], {
        cwd: dir === "" ? undefined : dir,
        env: { ...env, ...readEnv },
        timeout: 10_000,
        killGroup: true,
        boundChild: true,
        // A bd a signal killed is 128 + it, as _git_backend_bounded's status: not a missing bd.
        keepOutputOnSignal: true,
      })
      .pipe(
        repeatBdRead,
        Effect.catchTag("ProcTimeout", () => Effect.succeed({ exitCode: 124, stdout: "", stderr: "" })),
        Effect.orElseSucceed(() => ({ exitCode: 127, stdout: "", stderr: "bd: command not found\n" })),
      );
    let rc = ran.exitCode;
    const raw = captured(ran.stdout);
    let why = "";
    if (rc !== 0) {
      // jq -r '.error? // empty'
      const read = yield* jsonOf(raw);
      const error = isJsonObject(read) ? or(read.error, "") : "";
      why = error === "" ? "" : captured(jqRaw(error));
    }
    if (rc === 0) {
      const read = raw === "" ? undefined : yield* jsonOf(raw);
      const one = Array.isArray(read) && read.length === 1 ? items(read)[0] : read;
      if (isJsonObject(one) && one.id === id) {
        return { rc: 0, job: one } as const;
      }
      rc = 2;
      why = read === undefined ? "bd answered with no JSON" : `expected exactly one issue named ${id}`;
    } else if (rc === 1 && why.startsWith("no issues found")) {
      return { rc: 1 } as const;
    }
    const said = captured(ran.stderr);
    why = rc === 124 ? `no answer within 10 seconds${said === "" ? "" : `: ${said}`}` : why || said;
    yield* Console.error(`bd show ${id} in ${dir} failed: ${why || `status ${rc}`}`);
    return { rc: rc === 1 ? 2 : rc } as const;
  });

// Days from 1970-01-01 to the first of MONTH in YEAR, proleptic Gregorian.
const daysTo = (year: number, month: number) => {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5);
  return era * 146_097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719_468;
};

// jq's fromdateiso8601: glibc's strptime "%Y-%m-%dT%H:%M:%SZ" (blanks before a
// number skipped, a year of up to four digits, seconds up to 61) and timegm, which
// carries a day past its month's end into the next. None where it fails.
export const fromIso = (value: Json) => {
  const m =
    typeof value === "string"
      ? /^[ \t\n\v\f\r]*(\d{1,4})-[ \t\n\v\f\r]*(\d{1,2})-[ \t\n\v\f\r]*(\d{1,2})T[ \t\n\v\f\r]*(\d{1,2}):[ \t\n\v\f\r]*(\d{1,2}):[ \t\n\v\f\r]*(\d{1,2})Z$/.exec(
          value,
        )
      : null;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = m ? m.slice(1).map(Number) : [];
  if (!m || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 61) {
    return undefined;
  }
  const at = (daysTo(year, month) + day - 1) * 86_400 + hour * 3600 + minute * 60 + second;
  // timegm's -1 is its error too, and jq takes it so.
  return at === -1 ? undefined : at;
};

// Keep file order. Like jq, continue past non-objects. Leave any .. after
// a link in XDG_STATE_HOME for the kernel to resolve.
const handoffs = Effect.gen(function* () {
  const paths = yield* Paths;
  const text = yield* FileSystem.FileSystem.use((fs) =>
    fs.readFileString(paths.join(paths.bstackState ?? paths.state, "handoffs.jsonl")),
  ).pipe(Effect.orElseSucceed(() => ""));
  return (yield* jsonLines(text)).filter(isJsonObject);
});

export const handoffFor = (root: string) =>
  Effect.map(handoffs, (lines) => lines.findLast((line) => line.path === root) ?? null);

const oid = (value: Json): value is string => typeof value === "string" && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(value);

const differs = (value: Json, wanted: Json) => value !== undefined && wanted !== undefined && value !== wanted;

// Older jobs can lack checkout details. A detail we do have must agree with the cut.
const conflicts = (metadata: Json, issue: string, main: string, branch: Json, path: Json) => {
  const record = at(metadata, "bercail_task");
  const owner = at(record, "owner");
  const creation = at(record, "creation");
  const created = at(creation, "result");
  const target = at(record, "target");
  return (
    [metadata, record, creation, created].some((v) => v !== undefined && !isJsonObject(v)) ||
    (owner !== undefined && owner !== null && !isJsonObject(owner)) ||
    (target !== undefined &&
      (typeof target !== "string" || (target.startsWith("task:") && target !== `task:${issue}`))) ||
    [record, owner, created].some((r) => differs(at(r, "branch"), branch)) ||
    differs(at(owner, "cwd"), path) ||
    differs(at(record, "repo"), main) ||
    differs(at(created, "repo"), main) ||
    differs(at(created, "path"), path) ||
    differs(at(created, "issue"), issue)
  );
};

// Only a creation strictly before the handoff can identify its branch.
// A later or same-second entry may be a replacement, even at the same SHA.
const branchCreation = (root: string, branch: string, recorded: number) =>
  Effect.gen(function* () {
    const log = yield* gitOut(
      ["-C", root, "reflog", "show", "--date=unix", "--format=%H %gd %gs", `refs/heads/${branch}`, "--"],
      { quiet: true },
    );
    const first = /^([0-9a-f]+) [^ ]*@\{([0-9]+)\} branch: Created from /.exec(log.out.split("\n").at(-1) ?? "");
    return first && Number(first[2]) < recorded ? first[1] : undefined;
  });

// A stable proof for the card, or the reason to stop. A desk cut
// from another desk's branch holds that parent's commit until the parent
// lands. Dispatch's stackedOn pins the parent task and its head in the job's
// task record; a handoff-spawn --base cut with no such record has its handoff
// line, which names the local parent and the cut; a line from before it did has
// only the base, so the branch's creation entry in its reflog from before that
// line is the cut. The parent is landed once that commit merges into the trunk
// cleanly without changing its tree, or the parent task closed as "Landed on
// <trunk> as <commit>" with that commit on the trunk. Anything it cannot prove is refused.
export const stacked = (root: string, trunk: string, branch: string, tip?: string, expected?: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const history = yield* handoffs;
    const current = history.findLastIndex((line) => line.path === root);
    const issue = history[current]?.issue;
    const main = yield* mainCheckout(root);
    if (!main) {
      return `cannot find the main checkout for ${root}`;
    }
    // A standalone checkout can land without a handoff. A linked desk cannot.
    if (!expected && ((current < 0 && root === main) || (typeof issue === "string" && issue.startsWith("trail:")))) {
      return { proof: "" };
    }
    if (typeof issue !== "string" || !/^\w[\w.-]*$/.test(issue) || (expected && issue !== expected)) {
      return `cannot verify the handoff for ${expected ?? root}`;
    }
    // Adoption and --existing-branch start sessions, not branches. Cleanup
    // can leave the branch for the same job to reopen at a different path.
    const lines = history
      .slice(0, current + 1)
      .filter(
        (entry) =>
          entry.issue === issue && (entry.path === root || (entry.branch === branch && !differs(entry.repo, main))),
      );
    let line;
    do {
      line = lines.pop();
      if (!line || differs(line.branch, branch) || differs(line.repo, main)) {
        return `cannot verify the original handoff for ${issue}`;
      }
    } while (
      line.adoptReason !== undefined ||
      (line.base === undefined && line.parent === undefined && line.cut === undefined && lines.length > 0)
    );
    const recorded = fromIso(or(field(line, "at"), "")) ?? 0;
    const read = yield* bdIssue(main, issue);
    // A default spawn now records a commit, not a legacy named base.
    if (read.rc === 1 && (expected || !line.base || oid(line.base))) {
      return `cannot verify ${issue}'s stack: check its missing issue record before landing`;
    }
    if (read.rc >= 2) {
      return `bd could not read ${issue} to check what it is stacked on (its error is above); rerun once bd answers`;
    }
    const metadata = read.job?.metadata;
    const record = at(metadata, "bercail_task");
    const created = at(at(record, "creation"), "result");
    const conflict = `${issue}'s task record conflicts with its handoff or checkout; check the stack before landing`;
    const target = at(record, "target");
    if (conflicts(metadata, issue, main, branch, root)) {
      return conflict;
    }
    const stack = at(record, "stack");
    const parents = at(stack, "parents");
    const pin = Array.isArray(parents) && parents.length === 1 ? items(parents)[0] : undefined;
    const base = line.base ?? at(created, "base") ?? "";
    const local = line.parent ?? at(created, "parent");
    let cutAt = line.cut ?? at(created, "cut");
    if (
      ["base", "parent", "cut"].some(
        (k) =>
          line[k] !== undefined &&
          (typeof line[k] !== "string" || !line[k] || (at(created, k) !== undefined && line[k] !== at(created, k))),
      ) ||
      typeof base !== "string" ||
      (cutAt !== undefined && (!oid(cutAt) || !base)) ||
      (local !== undefined && (!cutAt || typeof local !== "string" || !local))
    ) {
      return conflict;
    }
    // Older reuse attempts wrote the tracking pin as the cut. They never
    // moved the checkout. Recover its first cut from the partial handoffs.
    while (local && lines.at(-1)?.ok === false) {
      const prior = lines.pop();
      if (!prior || prior.path !== line.path || prior.agent_started !== false) {
        break;
      }
      if (differs(prior.branch, branch) || differs(prior.repo, main) || differs(prior.parent, local)) {
        return conflict;
      }
      if (prior.cut !== undefined && prior.cut !== cutAt && prior.cut !== at(pin, "head")) {
        if (!oid(prior.cut) || cutAt !== at(pin, "head")) {
          return conflict;
        }
        cutAt = prior.cut;
      }
    }
    let task = "";
    let parent = "";
    let head = "";
    let old = "";
    const checkout = { issue, root, branch, trunk, tip, target };
    const origin = { base, local, cutAt, pin: at(pin, "head"), branch: at(pin, "branch"), path: at(pin, "path") };
    const proved = (by: string) => ({
      proof: createHash("sha256").update(JSON.stringify({ checkout, origin, task, parent, head, by })).digest("hex"),
    });
    if (stack !== undefined) {
      if (
        !isJsonObject(pin) ||
        typeof pin.task !== "string" ||
        !/^task:\w[\w.-]*$/.test(pin.task) ||
        pin.task === `task:${issue}` ||
        !oid(pin.head) ||
        pin.trail !== undefined ||
        (pin.branch !== undefined && (typeof pin.branch !== "string" || !pin.branch || pin.branch === branch)) ||
        (pin.path !== undefined && (typeof pin.path !== "string" || !pin.path || pin.path === root))
      ) {
        return `${issue} has an invalid stack; check its one parent task and cut`;
      }
      // The argument can be HEAD. Use the branch it resolved to at the cut.
      const resolved = local ?? base.replace(/^refs\/heads\//, "");
      if (resolved && differs(pin.branch, resolved)) {
        return conflict;
      }
      // Dispatch pins before spawn. The same branch may advance before the
      // cut, but it must still hold the pin. Prove the whole cut below.
      head = cutAt ?? pin.head;
      // Setup could stop before writing any partial line. An old retry then
      // recorded just the pin, even if Git recorded a later cut at creation.
      if (line.ok === true && head === pin.head) {
        // Without corroboration only the parent's landing record can prove it.
        head = (yield* branchCreation(root, branch, recorded)) ?? "";
      }
      if (
        head &&
        head !== pin.head &&
        (!local ||
          local !== pin.branch ||
          !(yield* gitOk(["-C", root, "--no-replace-objects", "merge-base", "--is-ancestor", pin.head, head], {
            quiet: true,
          })))
      ) {
        return conflict;
      }
      task = pin.task.slice(5);
      parent = task;
    } else {
      // Dispatch drops a missed pin (Not stacked). Check any actual local cut
      // independently: absence of the pin alone cannot clear a recorded parent.
      if (!base) {
        return proved("unstacked");
      }
      if (cutAt !== undefined) {
        if (!local || local === trunk) {
          return proved("unstacked");
        }
        parent = local;
        head = cutAt;
      } else {
        parent = base.replace(/^refs\/heads\//, "");
        old = base.startsWith("refs/heads/")
          ? " (an old handoff line)"
          : `, and its handoff line is too old to say whether ${base} was a branch`;
        if (parent === trunk || base.startsWith("refs/tags/") || base.startsWith("refs/remotes/") || oid(base)) {
          return proved("unstacked");
        }
        head = (yield* branchCreation(root, branch, recorded)) ?? "";
        if (!head) {
          return `${issue} was cut from ${parent}, as its handoff records, and neither a task record, the handoff line nor a creation entry of ${branch} from before that line says at what commit, so ${parent} cannot be shown landed`;
        }
      }
    }
    const ref = tip ?? (yield* trunkRefs(root))[0];
    if (ref === undefined) {
      return `${issue} is stacked on ${parent}, and there is no ${trunk} here to show it landed`;
    }
    if (head !== "") {
      const scratch = yield* fs.makeTempDirectory().pipe(Effect.orElseSucceed(() => undefined));
      if (scratch !== undefined) {
        const objects = (yield* gitOut(["-C", root, "rev-parse", "--path-format=absolute", "--git-path", "objects"]))
          .out;
        const merged = yield* gitOut(["-C", root, "--no-replace-objects", "merge-tree", "--write-tree", ref, head], {
          quiet: true,
          env: {
            GIT_OBJECT_DIRECTORY: scratch,
            GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(objects).replaceAll("\u007f", String.raw`\u007f`),
          },
        });
        yield* fs.remove(scratch, { recursive: true }).pipe(Effect.ignore);
        const tree = merged.ok ? merged.out : "";
        if (
          tree !== "" &&
          tree === (yield* gitOut(["-C", root, "--no-replace-objects", "rev-parse", `${ref}^{tree}`])).out
        ) {
          return proved("merge");
        }
      }
    }
    if (task !== "") {
      const parentRead = yield* bdIssue(main, task);
      if (parentRead.rc >= 2) {
        return `bd could not read ${task}, the task ${issue} is stacked on (its error is above); rerun once bd answers`;
      }
      const job = parentRead.job;
      if (!job || typeof job.status !== "string") {
        return `${issue} is stacked on ${parent}, which cannot be shown landed: check the missing parent record`;
      }
      if (conflicts(job.metadata, task, main, origin.branch, origin.path)) {
        return `${task}'s task record conflicts with the parent cut for ${issue}; check the stack before landing`;
      }
      if (job.status === "closed") {
        const landed = typeof job.close_reason === "string" ? job.close_reason : "";
        const m = /^Landed on (\S+) as ([0-9a-f]{7,64})(?:\s|$)/.exec(landed);
        if (m?.[1] === trunk && m[2]) {
          const gitArgs = ["-C", root, "--no-replace-objects"];
          const commit = yield* gitOut([...gitArgs, "rev-parse", `--disambiguate=${m[2]}`], {
            quiet: true,
          });
          if (
            oid(commit.out) &&
            (yield* gitOut([...gitArgs, "cat-file", "-t", commit.out])).out === "commit" &&
            (yield* gitOk([...gitArgs, "merge-base", "--is-ancestor", commit.out, ref], {
              quiet: true,
            }))
          ) {
            return proved(commit.out);
          }
        }
        return `${issue} is stacked on ${parent}, which cannot be shown landed on ${trunk}. If it was permanently dropped, confirm that with Shep and authorize rebuilding only independent work in a new job from ${trunk}; keep this desk intact`;
      }
    }
    if (!head) {
      return `${issue} is stacked on ${parent}, but the original cut cannot be verified; check the branch creation entry and the parent's landing record`;
    }
    const cut = chars(head, 12);
    if (old !== "") {
      return `${issue} was cut from ${parent} at ${cut}, which does not merge into ${trunk} without changing it${old}, so it is refused as a parent that cannot be shown landed: land ${parent} first if it is a branch with work to land; if not, the change needs a desk on a branch cut from ${trunk}`;
    }
    return `${issue} is stacked on ${parent}, which cannot be shown landed: its head as cut, ${cut}, does not merge into ${trunk} without changing it${task === "" ? "" : `, and ${task} is not closed as landed there`}. Land ${parent} first; then the desk moves HEAD to ${trunk}'s tip with only its own change staged, and runs /validate again`;
  });

// The merge files that keep saves and unflatten puts back.
const MERGE_FILES = ["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE", "MERGE_RR", "AUTO_MERGE", "ORIG_HEAD"];

// ROOT's HEAD, merge and rerere files and description, in a new
// folder for unflatten to put back. The folder, or none once it said why.
const keep = (root: string, gd: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const saved = yield* fs.makeTempDirectory().pipe(Effect.orElseSucceed(() => undefined));
    const head = saved === undefined ? undefined : yield* gitOut(["-C", root, "rev-parse", "HEAD"]);
    const kept =
      saved !== undefined &&
      head !== undefined &&
      head.ok &&
      (yield* fs.writeFileString(`${saved}/HEAD`, `${head.out}\n`).pipe(
        Effect.andThen(fs.copyFile(`${root}/${DESC_FILE}`, `${saved}/description.md`)),
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      ));
    if (!kept) {
      if (saved !== undefined) {
        yield* fs.remove(saved, { recursive: true }).pipe(Effect.ignore);
      }
      yield* err(`could not keep ${root}'s merge state to put back, so it was left as it is`);
      return undefined;
    }
    for (const name of MERGE_FILES) {
      if (!(yield* isFile(`${gd}/${name}`))) {
        continue;
      }
      const copied = yield* fs.copyFile(`${gd}/${name}`, `${saved}/${name}`).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (!copied) {
        yield* fs.remove(saved, { recursive: true }).pipe(Effect.ignore);
        yield* err(`could not keep ${root}'s ${name} to put back, so its merge was left as it is`);
        return undefined;
      }
    }
    return saved;
  });

// Put back a desk's merge as keep found it: HEAD, the merge's
// own files, ORIG_HEAD (which the reset rewrites) and the description.
export const unflatten = (root: string, gd: string, saved: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    let ok = true;
    // HEAD stays where a commit that failed left it: git refuses a reset in the middle of a merge.
    const was = captured(yield* fs.readFileString(`${saved}/HEAD`).pipe(Effect.orElseSucceed(() => "")));
    if (
      (yield* gitOut(["-C", root, "rev-parse", "HEAD"])).out !== was &&
      !(yield* gitOk(["-C", root, "reset", "-q", "--soft", was]))
    ) {
      ok = false;
    }
    for (const name of MERGE_FILES) {
      if (yield* isFile(`${saved}/${name}`)) {
        ok =
          (yield* fs.copyFile(`${saved}/${name}`, `${gd}/${name}`).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          )) && ok;
      } else {
        // rm -f, whose failure counts for nothing.
        yield* fs.remove(`${gd}/${name}`).pipe(Effect.ignore);
      }
    }
    ok =
      (yield* fs.copyFile(`${saved}/description.md`, `${root}/${DESC_FILE}`).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )) && ok;
    // The only copy stays when any of it could not be put back.
    if (!ok) {
      yield* err(`could not put all of ${root}'s merge back; its saved state is in ${saved}`);
      return false;
    }
    yield* fs.remove(saved, { recursive: true }).pipe(Effect.ignore);
    return true;
  });

// Keep ROOT's merge, end it, and put HEAD on TIP with the tree
// staged as it was. The folder for unflatten, or none once it said why.
export const flatten = (root: string, gd: string, tip: string) =>
  Effect.gen(function* () {
    const saved = yield* keep(root, gd);
    if (saved === undefined) {
      return undefined;
    }
    if (
      !(yield* gitOk(["-C", root, "merge", "--quit"])) ||
      !(yield* gitOk(["-C", root, "reset", "-q", "--soft", tip]))
    ) {
      yield* unflatten(root, gd, saved);
      yield* err(
        `could not put HEAD on ${chars(tip, 12)} with the merged tree staged in ${root}; its merge is as it was`,
      );
      return undefined;
    }
    return saved;
  });

// Where the trunk takes no merge commit, a merge of the trunk's
// tip, under way or committed as HEAD, is flattened onto the tip, so land
// commits its exact tree as one commit whose only parent is the tip. Any other
// merge is refused, as is a description not measured from the tip. The tip
// to flatten onto, "" with no merge, or none once it said why: the caller
// flattens, in the step an interrupt waits out.
const linear = (root: string, gd: string, trunk: string) =>
  Effect.gen(function* () {
    const [ref] = yield* trunkRefs(root);
    const tip = ref === undefined ? "" : (yield* gitOut(["-C", root, "rev-parse", `${ref}^{commit}`])).out;
    const heads = (yield* mergeHeads(root)).join("\n");
    if (heads !== "") {
      if (tip === "" || heads !== tip) {
        yield* err(
          `${root} is merging something other than ${trunk}'s tip${tip === "" ? "" : ` (${chars(tip, 12)})`}, and ${trunk} takes no merge commit: the desk merges only ${trunk}'s tip, or ends the merge, and runs /validate again; nothing was committed`,
        );
        return undefined;
      }
      if (
        yield* FileSystem.FileSystem.use((fs) => fs.exists(`${gd}/MERGE_AUTOSTASH`)).pipe(
          Effect.orElseSucceed(() => false),
        )
      ) {
        yield* err(
          `${root}'s merge holds an autostash, which ending the merge would move to the stash list: the desk commits or drops what it stashed, and runs /validate again; nothing was committed`,
        );
        return undefined;
      }
    } else if (tip === "" || (yield* gitOut(["-C", root, "rev-list", "--merges", `${tip}..HEAD`])).out === "") {
      return "";
    } else if ((yield* gitOut(["-C", root, "rev-parse", "HEAD^@"])).out.split("\n").slice(1).join("\n") !== tip) {
      yield* err(
        `${root}'s branch holds a merge commit other than HEAD's merge of ${trunk}'s tip (${chars(tip, 12)}), and ${trunk} takes no merge commit: the desk brings its change onto ${trunk}'s tip as one staged change and runs /validate again; nothing was committed`,
      );
      return undefined;
    }
    const bytes = yield* descriptionBytes(root);
    const base = captured(meta(bytes, "base"));
    if (base !== tip) {
      const fix =
        heads !== ""
          ? "the desk runs /validate again"
          : `the desk puts its change on ${trunk}'s tip as one staged change (git reset --soft ${chars(tip, 12)}) and runs /validate again`;
      yield* err(
        `the description in ${root} was measured from ${chars(base, 12)}, not ${trunk}'s tip (${chars(tip, 12)}), where its merge lands as one commit: ${fix}; nothing was committed`,
      );
      return undefined;
    }
    if (captured(meta(bytes, "tree")) === (yield* gitOut(["-C", root, "rev-parse", `${tip}^{tree}`])).out) {
      yield* err(
        `the merged tree in ${root} is ${trunk}'s own tip: ${trunk} already has this change, so there is nothing to land; nothing was committed`,
      );
      return undefined;
    }
    return tip;
  });

// The description's bytes (latin1), or "" when it cannot be read.
export const descriptionBytes = (root: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFile(`${root}/${DESC_FILE}`)).pipe(
    Effect.map((bytes) => Buffer.from(bytes).toString("latin1")),
    Effect.orElseSucceed(() => ""),
  );

// shep_question review-approval ROOT TREE TRUNK: the question ledger's JSON answer;
// none once it failed, its error on stderr.
const reviewApproval = (root: string, tree: string, trunk: string) =>
  Effect.map(shepQuestion(["review-approval", root, tree, trunk]), (ran) =>
    ran.code === 0 ? captured(ran.stdout) : undefined,
  );

// The guard's refspec characters, listed: a range like a-z follows the locale.
const PLAIN = /^[abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._/-]*$/;

// Graphite uses its own trunk, not necessarily origin/HEAD. Never let gt auto-init and guess one.
const graphitePlan = (root: string, desk: string, rerun: boolean) =>
  Effect.gen(function* () {
    const common = yield* gitOut(["-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const config = common.ok
      ? yield* FileSystem.FileSystem.use((fs) => fs.readFileString(`${common.out}/.graphite_repo_config`)).pipe(
          Effect.flatMap(jsonOf),
          Effect.orElseSucceed(() => undefined),
        )
      : undefined;
    const trunk = or(field(config, "trunk"), field(items(field(config, "trunks"))[0], "name") ?? null);
    if (typeof trunk !== "string" || !(yield* branchOk(trunk))) {
      return yield* stop("no trunk in .graphite_repo_config; initialize Graphite first; nothing was committed");
    }
    const remote = `refs/remotes/origin/${trunk}`;
    const local = yield* gitOut(["-C", root, "rev-parse", "--verify", "--quiet", `refs/heads/${trunk}`]);
    const upstream = yield* gitOut(["-C", root, "rev-parse", "--verify", "--quiet", remote]);
    const behind =
      local.ok &&
      upstream.ok &&
      local.out !== upstream.out &&
      (yield* gitOk(["-C", root, "merge-base", "--is-ancestor", local.out, upstream.out]));
    if (rerun) {
      return { trunk, behind, cut: undefined };
    }
    // A desk with no work of its own starts a stack. Otherwise it is the previous PR.
    const head = yield* must(["-C", root, "rev-parse", "HEAD"]);
    const ancestor = yield* git(["-C", root, "merge-base", "--is-ancestor", head, remote], { quiet: true });
    if (ancestor.exitCode !== 0 && ancestor.exitCode !== 1) {
      return yield* stop(`cannot read origin/${trunk}; fetch it first; nothing was committed`);
    }
    if (
      ancestor.exitCode === 0 &&
      (!local.ok || !(yield* gitOk(["-C", root, "merge-base", "--is-ancestor", local.out, head])))
    ) {
      return yield* stop(
        `the local ${trunk} at ${chars(local.out, 12) || "(missing)"} is not under HEAD ${chars(head, 12)}, so Graphite would restack the new branch onto it: the desk brings its change onto ${trunk} and runs /validate again; nothing was committed`,
      );
    }
    return { trunk, behind, cut: { head, parent: ancestor.exitCode === 0 ? trunk : desk } };
  });

// Only HEAD moved, not the desk ref. Point back without another checkout hook or touching the index.
const undoBranch = (root: string, desk: string, name: string) =>
  Effect.gen(function* () {
    if (
      !(yield* gitOk(["-C", root, "symbolic-ref", "HEAD", `refs/heads/${desk}`])) ||
      !(yield* gitOk(["-C", root, "branch", "-D", name]))
    ) {
      return yield* stop(`could not restore ${desk} and remove ${name}; check the branches in ${root} before retrying`);
    }
  });

const trackBranch = (root: string, name: string, parent: string) =>
  Effect.gen(function* () {
    const ran = yield* (yield* Proc)
      .run("gt", ["--cwd", root, "track", name, "--parent", parent, "--no-interactive"], {
        env: yield* childEnv,
        timeout: 30_000,
        killGroup: true,
        keepOutputOnTimeout: true,
      })
      .pipe(Effect.orElseSucceed(() => ({ exitCode: 127, stderr: "could not run gt track" })));
    if (ran.stderr !== "") {
      yield* Console.error(ran.stderr.replace(/\n$/, ""));
    }
    if (ran.exitCode === 124) {
      yield* err("gt track timed out after 30 seconds");
    }
    return ran.exitCode === 0;
  });

// Start the wait for SHA's CI in an hc terminal in ROOT, with land --wait's words WAIT.
export const startWait = (root: string, sha: string, target: string, wait: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const short = chars(sha, 12);
    const hc = (yield* variable("HC_BIN")) ?? "hc";
    const paths = yield* Paths;
    const state = (yield* variable("XDG_STATE_HOME")) ?? `${paths.home}/.local/state`;
    const self = (yield* variable("BERCAIL_SELF")) ?? "bercail";
    // hc run starts the wait from the Herdr server, so only this env prefix reaches it.
    const started = yield* (yield* Proc)
      .run(
        hc,
        [
          "run",
          "--bg",
          "--name",
          `land-${short}`,
          "--cwd",
          root,
          "--outlive-parent",
          "--no-notify",
          "--rm",
          "--label",
          "bercail.land=wait",
          "--label",
          `bercail.land_head=${sha}`,
          "--",
          "env",
          "BERCAIL_ROLE=shep",
          `XDG_STATE_HOME=${state}`,
          self,
          "land",
          "--wait",
          sha,
          ...wait,
          root,
        ],
        { env: yield* childEnv },
      )
      .pipe(Effect.orElseSucceed(() => ({ exitCode: 127, stdout: "", stderr: `${hc}: command not found\n` })));
    if (started.stderr !== "") {
      yield* Console.error(started.stderr.replace(/\n$/, ""));
    }
    if (started.exitCode !== 0) {
      return yield* stop(
        `committed ${short} on ${target}, but hc could not start the CI wait (its error is above); rerun the same bercail land command`,
      );
    }
  });

// What land's one uninterruptible step left: a status to exit with, a stop
// (its reason, or "" once said), or the commit made or found, and whether a
// flattened merge went into it.
type LandStep =
  | { readonly code: number }
  | { readonly failed: string }
  | { readonly flat: boolean; readonly same: boolean };

// Commit the described tree, unless HEAD already is it (a land rerun
// after its commit), then start the wait on that commit. Where the policy
// integrates straight to the trunk, not once it moved past HEAD: the trunk
// takes no merge, so that commit could not land as it is. A PR's merge is the
// forge's to check.
export const landRun = (dir: string, reviewer: string, given: string, newBranch: string) =>
  Effect.gen(function* () {
    let ci = given;
    const root = yield* descRoot(dir);
    // Undo needs the exact name: symbolic-ref --short can say heads/login when a tag is also named login.
    const branch = yield* gitOut(["-C", root, "branch", "--show-current"], { quiet: true });
    if (!branch.ok || branch.out === "") {
      return yield* stop(`${root} is on no branch: land a desk's branch, so its CI runs before the trunk`);
    }
    const trunk = yield* trunkOf(root);
    if (branch.out === trunk) {
      return yield* stop(`${root} is on ${trunk} itself: land a desk's branch, so its CI runs before ${trunk}`);
    }
    const target = newBranch || branch.out;
    const rerun = newBranch === branch.out;
    const exists = `${newBranch} exists; land --new-branch commits only once; nothing was committed`;
    if (newBranch !== "") {
      if (ci !== "" && ci !== newBranch) {
        return yield* stop(`gt submit publishes ${newBranch}, not --ci-branch ${ci}; nothing was committed`);
      }
      if ((yield* mergeHeads(root)).length > 0) {
        return yield* stop("finish the merge under way before land --new-branch; nothing was committed");
      }
      if (!rerun && (yield* gitOk(["-C", root, "show-ref", "--verify", "--quiet", `refs/heads/${newBranch}`]))) {
        return yield* stop(exists);
      }
    }
    const print = yield* printed("commit", root, reviewer, "");
    if (!("report" in print)) {
      if (print.error !== "") {
        yield* Console.error(`bercail describe: ${print.error}`);
      }
      return yield* new Failed();
    }
    for (const line of print.report) {
      yield* Console.error(line);
    }
    if (typeof print.text !== "string") {
      if (print.text.error !== "") {
        yield* Console.error(`bercail describe: ${print.text.error}`);
      }
      return yield* new Failed();
    }
    const msg = captured(print.text);
    const subject = msg.split("\n")[0] ?? "";
    const described = captured(meta(yield* descriptionBytes(root), "tree"));
    // A reviewer is the person's LGTM of this tree, on record: a planning pick approves a plan, not a diff.
    if (reviewer !== "") {
      const answer = yield* reviewApproval(root, described, trunk);
      if (answer === undefined) {
        return yield* new Failed();
      }
      const read = yield* jsonOf(answer);
      if (or(field(read, "approved"), false) === false) {
        const reason = field(read, "reason");
        return yield* stop(
          `refusing --reviewed-by ${reviewer}: ${reason === undefined ? "" : captured(jqRaw(reason))}; ask them for their LGTM on a review card of this tree; nothing was committed`,
        );
      }
    }
    // Read again after the print, whose check only warns of it, so a move seen
    // there or since is refused here.
    const style = styleOf(yield* policyAt(root));
    if (style === "commit" && newBranch !== "") {
      return yield* stop('land --new-branch is not for integrate = "direct"; nothing was committed');
    }
    // Before the commit: an interrupted backend probe (130) commits nothing.
    const backend = yield* gitBackend(root);
    if (backend === 130) {
      return yield* new ExitWith({ code: 130 });
    }
    if (newBranch !== "" && backend !== "gt") {
      return yield* stop("land --new-branch needs git backend gt; nothing was committed");
    }
    const stack = newBranch !== "" ? yield* graphitePlan(root, branch.out, rerun) : undefined;
    const graphite = stack?.cut;
    const full = yield* landFull(root, backend);
    if (full.rc === 2) {
      return yield* stop(`${full.why}; nothing was committed`);
    }
    // Full CI lands directly even when the desk edits its policy to say PR.
    if (style === "commit" || full.rc === 0) {
      const why = yield* stacked(root, trunk, branch.out);
      if (typeof why === "string") {
        return yield* stop(`refusing to commit: ${why}; no commit was made`);
      }
      const moved = yield* baseMoved(root);
      if (moved !== undefined) {
        return yield* stop(`refusing to commit: ${moved}; send that to the desk; no commit was made`);
      }
    }
    // The desk's branch goes with the wait, so it never reads HEAD again.
    const wait = full.rc === 0 ? ["--full", target] : ["--branch", target];
    if (ci !== "") {
      const why = ciBad(ci, full.rc === 0, trunk, backend);
      if (why !== "") {
        return yield* stop(`${why}; nothing was committed`);
      }
      wait.push("--ci-branch", ci);
    }
    // Straight to the trunk the wait reads push runs only: a ref no workflow takes could only time out.
    if (style === "commit" && backend !== "entire" && full.rc !== 0) {
      const why = yield* noPushCi(root, described, ci || `bercail-land/${branch.out}/<sha>`, trunk);
      if (why !== "") {
        return yield* stop(`${why}; nothing was committed`);
      }
    }
    // Straight to the trunk, which takes no merge commit (a linear-history rule refuses one
    // at the push): a desk's merge of the trunk's tip lands as one commit on that tip.
    const gd = yield* must(["-C", root, "rev-parse", "--absolute-git-dir"]);
    // One step an interrupt waits out, from the flatten, keep or branch switch through the commit,
    // its readback, tracking and any undo. A merge is never left dismantled nor a hook's commit kept.
    // linear's checks and everything before the first write stay interruptible, so a
    // Ctrl-C there commits nothing. A pending interrupt stops land with 130 once the step is done.
    // A required HEAD read that fails after a flatten stops land as set -e did, and can leave the
    // saved merge in TMPDIR.
    const step: LandStep = yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        let saved = "";
        if (style === "commit") {
          const tip = yield* restore(linear(root, gd, trunk));
          const flat = tip === undefined ? undefined : tip === "" ? "" : yield* flatten(root, gd, tip);
          if (flat === undefined) {
            return { failed: "" };
          }
          saved = flat;
        } else if (reviewer !== "" && (yield* mergeHeads(root)).length > 0) {
          // A PR branch's merge commit under a reviewer's name may be undone below: keep the merge to put back.
          const kept = yield* keep(root, gd);
          if (kept === undefined) {
            return { failed: "" };
          }
          saved = kept;
        }
        // The commit stands, or there was none to make: the saved merge goes.
        const release = (same: boolean) =>
          Effect.as(
            saved === ""
              ? Effect.void
              : FileSystem.FileSystem.use((fs) => fs.remove(saved, { recursive: true })).pipe(Effect.ignore),
            { flat: saved !== "", same },
          );
        // On a PR branch, a merge under way is committed even when its tree is HEAD's: its trunk parent is the point.
        // Whether there is a commit to make, and the HEAD it goes on: no change yet.
        type Ready = { readonly code: number } | { readonly nothing: true } | { readonly pre: string };
        const preflight = Effect.gen(function* (): Effect.fn.Return<
          Ready,
          ExitWith,
          Env | FileSystem.FileSystem | Proc
        > {
          if ((yield* mergeHeads(root)).length === 0) {
            const diff = yield* git(["-C", root, "diff", "--cached", "--quiet"]);
            // A git a signal killed says nothing of the index. With no merge owned it stops land, as
            // the signal stopped bash; after a flatten the step goes on to a verified commit or the undo.
            if (diff.exitCode > 128 && saved === "") {
              return { code: diff.exitCode };
            }
            if (diff.exitCode === 0) {
              return { nothing: true };
            }
          }
          return { pre: yield* must(["-C", root, "rev-parse", "HEAD"]) };
        });
        const ready = saved === "" ? yield* restore(preflight) : yield* preflight;
        if ("code" in ready) {
          return { code: ready.code };
        }
        if ("nothing" in ready) {
          if (graphite !== undefined) {
            return {
              failed: `nothing is staged in ${root}: the desk stages its change and runs /validate; nothing was committed`,
            };
          }
          if ((yield* gitOut(["-C", root, "rev-parse", "HEAD^{tree}"])).out !== described) {
            return { failed: `nothing is staged in ${root}: the desk stages its change and runs /validate` };
          }
          return yield* release(true);
        }
        if (rerun) {
          return { failed: exists };
        }
        const { pre } = ready;
        if (graphite !== undefined) {
          if (pre !== graphite.head) {
            return { failed: "HEAD moved; the desk runs /validate again; nothing was committed" };
          }
          if (!(yield* gitOk(["-C", root, "switch", "-q", "-c", newBranch]))) {
            // A failing post-checkout hook reports failure *after* git switched branches.
            if ((yield* gitOut(["-C", root, "symbolic-ref", "HEAD"])).out === `refs/heads/${newBranch}`) {
              yield* undoBranch(root, branch.out, newBranch);
            }
            return { failed: `git switch failed in ${root}; nothing was committed` };
          }
        }
        // On land's own stdout and stderr, as under bash: a hook sees the caller's terminal, or its pipes.
        const commit = yield* git(["-C", root, "commit", "-q", "-F", "-"], {
          stdin: Buffer.from(`${msg}\n`),
          inheritOutput: true,
        });
        if (commit.exitCode !== 0) {
          if (graphite !== undefined) {
            yield* undoBranch(root, branch.out, newBranch);
          }
          // set -e: a merge that could not be put back stops land there, with its own error alone.
          return saved === "" || (yield* unflatten(root, gd, saved))
            ? { failed: `git commit failed in ${root}; its error is above, and nothing was committed` }
            : { failed: "" };
        }
        // Straight to the trunk, on a new branch or under a reviewer's name, a hook must not change the tree.
        const sha = yield* must(["-C", root, "rev-parse", "HEAD"]);
        // As bash's $(git rev-parse … | tr '\n' ' '): every record ends in a space, none added or dropped.
        const wrote = (yield* git(["-C", root, "rev-parse", `${sha}^{tree}`, `${sha}^@`])).stdout
          .replaceAll("\0", "")
          .replaceAll("\n", " ");
        if (
          ((style === "commit" || graphite !== undefined) && wrote !== `${described} ${pre} `) ||
          (graphite !== undefined &&
            (yield* gitOut(["-C", root, "rev-parse", `refs/heads/${branch.out}`])).out !== pre) ||
          (reviewer !== "" && (yield* gitOut(["-C", root, "rev-parse", `${sha}^{tree}`])).out !== described)
        ) {
          if (graphite !== undefined) {
            yield* undoBranch(root, branch.out, newBranch);
          } else if (saved !== "") {
            if (!(yield* unflatten(root, gd, saved))) {
              return { failed: "" };
            }
          } else {
            const reset = yield* git(["-C", root, "reset", "-q", "--soft", pre]);
            if (reset.exitCode !== 0) {
              return { code: reset.exitCode };
            }
          }
          return {
            failed: `the commit ${chars(sha, 12)} was not the described tree ${chars(described, 12)} on ${chars(pre, 12)} (a hook changed it), so land undid it: what the hook made is staged in ${root} for the desk to review, and it runs /validate again; no CI wait was started`,
          };
        }
        if (graphite !== undefined && !(yield* trackBranch(root, newBranch, graphite.parent))) {
          yield* undoBranch(root, branch.out, newBranch);
          return {
            failed: `gt track failed (its error is above), so land undid the commit: the change is staged on ${branch.out} in ${root}; nothing was committed`,
          };
        }
        return yield* release(false);
      }),
    );
    if ("code" in step) {
      return yield* new ExitWith({ code: step.code });
    }
    if ("failed" in step) {
      return yield* step.failed === "" ? new Failed() : stop(step.failed);
    }
    if (step.same) {
      yield* say("HEAD is already the described tree; no new commit\n");
    }
    if (step.flat && style === "commit") {
      yield* say(`the desk's merge of ${trunk} lands as one commit on its tip, not a merge commit\n`);
    }
    const sha = yield* must(["-C", root, "rev-parse", "HEAD"]);
    const short = chars(sha, 12);
    // An Entire repo's CI is its trail's gates, which gh run list never sees: no wait to start.
    if (backend === "entire") {
      yield* say(`committed ${short} on ${branch.out}: ${subject}\n`);
      yield* say(
        "no CI wait: in an Entire repo the trail's gates decide (entire trail show <n>, from the repo's main checkout)\n",
      );
      yield* say(`next: git -C ${quoted(root)} push origin ${quoted(branch.out)}, then link it to its trail\n`);
      return;
    }
    const where = graphite === undefined ? target : `new branch ${target}, tracked in Graphite on ${graphite.parent}`;
    // bercail's own land always waits for its ci.yml.
    const checked = full.rc === 0 ? ({ none: false, why: undefined } as const) : yield* noCi(root, sha, trunk);
    if (checked.none) {
      // Before the event, which can fail: the commit stands.
      yield* say(`committed ${short} on ${where}: ${subject}\n`);
      yield* landUnchecked(root, sha, target);
      yield* say("no CI to wait for: the repo has none; the land event is in Shep's inbox\n");
      // The event says the push to the trunk, and no CI needs one to another branch.
      if (style === "commit") {
        return;
      }
    } else {
      // Straight to the trunk: CI on a land ref of this commit, so the desk's branch stays off origin.
      if (style === "commit" && ci === "" && full.rc !== 0) {
        ci = `bercail-land/${branch.out}/${sha}`;
        wait.push("--ci-branch", ci);
      }
      yield* startWait(root, sha, target, wait);
      yield* say(`committed ${short} on ${where}: ${subject}\n`);
      yield* say(`waiting for CI on it in hc terminal land-${short}; the result comes to Shep as a land event\n`);
      if (checked.why !== undefined) {
        yield* say(`note: this commit has no workflow, but land cannot rule CI out, so it waits: ${checked.why}\n`);
      }
    }
    if (newBranch !== "") {
      yield* say(
        `next: gt submit --no-stack --no-interactive --cwd ${quoted(root)}, so its PR opens${checked.none ? "" : " and its CI runs"}\n`,
      );
      if (stack?.behind) {
        yield* say(
          `note: the local ${stack.trunk} is behind origin/${stack.trunk}; gt submit stops on an out-of-sync trunk, so fast-forward it first with git merge --ff-only origin/${stack.trunk} where it is checked out, not gt sync, which can restack this branch\n`,
        );
      }
      return;
    }
    const ref = full.rc === 0 ? ci || `bercail-land/${branch.out}/${sha}` : ci;
    const what = full.rc === 0 ? "land's" : "its";
    const why = checked.none ? "" : `, so ${what} CI runs on that exact commit`;
    if (ref !== "" && PLAIN.test(ref)) {
      // In single quotes: PowerShell reads {commit} as a script block, bash and the guard read the same word.
      yield* say(`next: git -C ${quoted(root)} push origin '${sha}^{commit}:refs/heads/${ref}'${why}\n`);
    } else if (ref !== "") {
      // PowerShell takes a curly quote as a quote too: past that alphabet, only bash's quoting holds.
      yield* say(
        `next: git -C ${quoted(root)} push origin ${sha}^{commit}:refs/heads/${quoted(ref)}${why} (quoted for bash)\n`,
      );
    } else {
      yield* say(
        `next: git -C ${quoted(root)} push origin ${quoted(branch.out)}${checked.none ? ", if it lands by PR" : ", so its CI runs"}\n`,
      );
    }
  });

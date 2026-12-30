// Stack discovery for bercail review-pr: the PR's stack, root first.
//
// The backend (gh, gt or origin) is the shared handoff detection's. Graphite
// syncs with gt get only in a private clone with its own git dir: gt rewrites
// branches wherever it runs, even with --no-checkout. The order is gt log short
// --stack, taken again from the root so a sibling below the entry shows, plus
// each branch's Parent from gt branch info (gt 1.8.6 leaves Children: empty).
//
// On gh, the PR's native gh stack wins; without one, walk baseRefName down to
// trunk and gh pr list --base up from that root, not from the PR named. Trunk is
// origin/HEAD, or the repo's default branch when there is no checkout; the walk
// never asks --head <trunk>. A cross-repo head is not a parent and is not walked
// up from. A fork, or two open PRs on one head, reviews the PR alone (its own
// run dir), never a partial root stack; a cycle or a truncated list is an error.
//
// No local checkout: reviewEntry clones to ~/Work/<repo>, which has no Graphite
// config, so that path takes the GitHub walk.
import { closeSync, openSync } from "node:fs";
import type { Schema } from "effect";
import { Console, Effect, FileSystem, Option } from "effect";
import { ExitWith } from "./commands/failed.ts";
import { forgeRunner } from "./commands/reviewForge.ts";
import { exists, nodeMessage, readText } from "./files.ts";
import { git, gitOk, gitOut, heedSigint } from "./git.ts";
import { Env, Proc, Which } from "./platform/capabilities.ts";
import { isDirectory, isFile } from "./repo.ts";
import { isJsonObject, jsonOf } from "./json.ts";
import { stageClone } from "./reviewSource.ts";

export type StackOrder =
  | { readonly code: 0; readonly numbers: ReadonlyArray<string> }
  | { readonly code: 1 | 2; readonly error?: string };

// What Bash kept of a jq -r value in "$(...)": no NUL bytes, no trailing newlines.
const shell = (text: string) => text.replaceAll("\0", "").replace(/\n+$/, "");
// jq's sub: one leading refs/heads/, not every one.
const branchName = (ref: string) => ref.replace(/^refs\/heads\//, "");

// A PR number for `.number // empty`: null and false are empty, and a number keeps
// its own text, so only plain digits pass. jq printed 5.0 and 1E+2 as written too,
// but rewrote other exponents (1e0 as 1) and leading zeros; no backend sends those.
const literals = new WeakMap<object, string>();
const parse = (text: string): Schema.JsonObject | undefined => {
  try {
    const value: unknown = JSON.parse(text, (key, value: unknown, context?: { source?: string }) => {
      if (key !== "number" || typeof value !== "number" || !context?.source) {
        return value;
      }
      const box = {};
      literals.set(box, context.source);
      return box;
    });
    return isJsonObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
};
const prText = (value: Schema.Json | undefined) => {
  if (typeof value === "string") {
    return shell(value);
  }
  return isJsonObject(value) ? (literals.get(value) ?? "") : "";
};

// A native backend's members, linked from trunk: root-first PR numbers. 2 is
// a fork (review the PR alone); 1 is any other shape that is not one path.
export const nativeOrder = (payload: string): StackOrder => {
  const value = parse(payload);
  if (!value) {
    return { code: 1 };
  }
  const { trunk } = value;
  const members = Array.isArray(value.members) ? value.members : [];
  if (typeof trunk !== "string" || !members.length) {
    return { code: 1 };
  }
  // jq stops on any member whose parent is not a string, before it picks one.
  const rows = [];
  for (const member of members) {
    if (!isJsonObject(member) || typeof member.parent !== "string") {
      return { code: 1 };
    }
    rows.push({ member, parent: branchName(member.parent) });
  }
  let parent = shell(branchName(trunk));
  if (!parent || parent === "null") {
    return { code: 1 };
  }
  const seen = new Set([parent]);
  const prs = new Set<string>();
  const numbers: Array<string> = [];
  while (numbers.length < rows.length) {
    const next = rows.filter((row) => row.parent === parent);
    if (next.length > 1) {
      return { code: 2 };
    }
    const [row] = next;
    if (!row) {
      return { code: 1, error: "disconnected or cyclic native stack" };
    }
    const { branch: ref, number } = row.member;
    const branch = typeof ref === "string" ? shell(branchName(ref)) : "";
    const n = prText(number);
    if (!/^[1-9][0-9]*$/.test(n)) {
      return { code: 1, error: `stack branch ${branch} has no PR` };
    }
    // Bash could not key a branch with no name.
    if (!branch) {
      return { code: 1, error: "native stack has a branch with no name" };
    }
    for (const [set, key] of [
      [seen, branch],
      [prs, n],
    ] as const) {
      if (set.has(key)) {
        return { code: 1, error: `cycle in stack at ${key}` };
      }
      set.add(key);
    }
    numbers.push(n);
    parent = branch;
  }
  return { code: 0, numbers };
};

// A value as Bash kept `jq -r` of it: a string as is, anything else as JSON.
const text = (value: Schema.Json | undefined) =>
  typeof value === "string" ? shell(value) : value === undefined ? "null" : JSON.stringify(value);
const prNumber = (value: Schema.Json | undefined) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : undefined;

const failed = (error?: string): StackOrder => ({ code: 1, ...(error ? { error } : null) });
const unread: StackOrder = { code: 1, error: "gh pr list printed no JSON list; refusing to guess" };

// The GitHub walk when no native stack answers: down baseRefName to TRUNK from
// the PR in ENTRY (its view JSON), then up from that root with gh pr list
// --base. A fork either way is 2; a cross-repo head ends the walk up.
export const githubStack = (slug: string, entry: string, trunk: string, seconds: number) =>
  Effect.gen(function* () {
    const run = yield* forgeRunner(false, seconds);
    const gh = Effect.fn(function* (...args: Array<string>) {
      const { stdout, stderr, exitCode } = yield* run(...args);
      if (stderr) {
        yield* Console.error(stderr.replace(/\n$/, ""));
      }
      return exitCode === 0 ? { json: yield* jsonOf(stdout) } : undefined;
    });
    const list = (flag: string, value: string) =>
      gh(
        "pr",
        "list",
        `--${flag}`,
        value,
        "--state",
        "open",
        "--limit",
        "50",
        "-R",
        slug,
        "--json",
        "number,baseRefName,headRefName,isCrossRepository,url",
      );
    let cur = yield* jsonOf(yield* readText(entry).pipe(Effect.orElseSucceed(() => "")));
    const down = new Set<string>();
    for (;;) {
      if (!isJsonObject(cur)) {
        return failed();
      }
      const n = text(cur.number);
      if (down.has(n)) {
        return failed(`cycle in stack at ${n}`);
      }
      down.add(n);
      const base = text(cur.baseRefName);
      // Trunk is this repo's default branch, not a parent PR. Do not --head it.
      if (base === trunk) {
        break;
      }
      const read = yield* list("head", base);
      if (!read) {
        return failed();
      }
      const listed = read.json;
      // Bash read output it could not parse as no PRs: a partial stack.
      if (!Array.isArray(listed) || !listed.every(isJsonObject)) {
        return unread;
      }
      // Drop fork PRs whose head is only a same-named branch in another repo.
      const same = listed.filter((pr) => pr.isCrossRepository !== true);
      if (same.length > 1) {
        return { code: 2 } satisfies StackOrder;
      }
      if (!same[0]) {
        break;
      }
      const parent = prNumber(same[0].number);
      if (!parent) {
        return failed();
      }
      cur = (yield* gh("pr", "view", parent, "-R", slug, "--json", "number,baseRefName,headRefName,isCrossRepository"))
        ?.json;
    }
    // The root. Walk up with a fresh seen set so the entry is not a false cycle.
    const root = prNumber(cur.number);
    if (!root) {
      return failed();
    }
    const stack = [root];
    let head = text(cur.headRefName);
    let cross = text(cur.isCrossRepository ?? false) === "true";
    // A cross-repo head is not a branch in this repo. Do not list PRs based on it.
    while (!cross) {
      const read = yield* list("base", head);
      if (!read) {
        return failed();
      }
      const listed = read.json;
      // Bash read output it could not parse as no PRs: a partial stack.
      if (!Array.isArray(listed) || !listed.every(isJsonObject)) {
        return unread;
      }
      if (listed.length >= 50) {
        return failed(`branched or truncated stack: 50 open PRs are based on ${head}; refusing to guess`);
      }
      if (listed.length > 1) {
        return { code: 2 } satisfies StackOrder;
      }
      const [kid] = listed;
      if (!kid) {
        break;
      }
      const n = prNumber(kid.number);
      if (!n) {
        return failed();
      }
      if (stack.includes(n)) {
        return failed(`cycle in stack at ${n}`);
      }
      stack.push(n);
      cross = text(kid.isCrossRepository ?? false) === "true";
      head = text(kid.headRefName);
    }
    return { code: 0, numbers: stack } satisfies StackOrder;
  });

// jq's .key on a value: null stays null, an object gives its field, anything else
// stops jq with an error.
class JqError extends Error {}
const field = (value: Schema.Json | undefined, key: string): Schema.Json => {
  if (value === null || value === undefined) {
    return null;
  }
  if (!isJsonObject(value)) {
    throw new JqError(key);
  }
  return value[key] ?? null;
};
const each = (value: Schema.Json | undefined): ReadonlyArray<Schema.Json> => {
  if (Array.isArray(value)) {
    return value as ReadonlyArray<Schema.Json>;
  }
  if (isJsonObject(value)) {
    return Object.values(value);
  }
  throw new JqError("iterate");
};
// Compact JSON with each PR number written as it came, as jq -c passes it on.
const compactRaw = (value: Schema.Json): string => {
  if (isJsonObject(value)) {
    const literal = literals.get(value);
    if (literal !== undefined) {
      return literal;
    }
    return `{${Object.entries(value)
      .map(([key, item]) => `${JSON.stringify(key)}:${compactRaw(item)}`)
      .join(",")}}`;
  }
  return Array.isArray(value) ? `[${value.map(compactRaw).join(",")}]` : JSON.stringify(value);
};

// A number box's value, as jq compares numbers.
const numberOf = (value: Schema.Json) => {
  const literal = isJsonObject(value) ? literals.get(value) : undefined;
  return literal === undefined ? undefined : Number(literal);
};

// The stack the source's gh-stack catalog lists the PR in, by number or head
// branch: null for none, an error for two.
const catalogStack = (catalog: string, n: number, head: string) => {
  const value = parse(catalog);
  if (value === undefined) {
    throw new JqError("unreadable catalog");
  }
  const stacks = each(field(value, "stacks")).filter((stack) =>
    each(field(stack, "branches")).some(
      (branch) => numberOf(field(field(branch, "pullRequest"), "number")) === n || field(branch, "branch") === head,
    ),
  );
  if (stacks.length > 1) {
    throw new JqError("ambiguous stack membership");
  }
  return stacks[0] ?? null;
};

// `gh stack view --json` as the native order reads it: each branch with its parent.
const members = (view: Schema.Json | undefined) => {
  const branches = field(view, "branches");
  if (isJsonObject(branches) && Object.keys(branches).length) {
    throw new JqError("branches");
  }
  // jq's to_entries: an empty object is no branches; anything else not a list fails.
  const list = isJsonObject(branches) ? [] : each(branches);
  const trunk = field(view, "trunk");
  return {
    trunk,
    members: list.map((branch, i) => ({
      branch: field(branch, "name"),
      parent: i === 0 ? trunk : field(list[i - 1], "name"),
      number: field(field(branch, "pr"), "number"),
    })),
  };
};

const copied = (from: string, to: string) =>
  FileSystem.FileSystem.use((fs) => fs.copyFile(from, to)).pipe(
    Effect.as(true),
    Effect.catch((error) => Console.error(`cp: ${error.message}`).pipe(Effect.as(false))),
  );
const removed = (path: string) => FileSystem.FileSystem.use((fs) => fs.remove(path)).pipe(Effect.ignore);

const fail = (code: number) => Effect.fail(new ExitWith({ code }));

const clonePrivate = (source: string, sync: string) =>
  Effect.gen(function* () {
    const staged = yield* stageClone(sync);
    if (!(yield* gitOk(["clone", "--quiet", source, staged.source], { stdoutFd: 2 }))) {
      return yield* fail(1);
    }
    yield* staged.install;
  }).pipe(
    Effect.scoped,
    Effect.tapErrorTag("PlatformError", (error) => Console.error(nodeMessage(error))),
    Effect.isSuccess,
  );

// The requested PR's gh stack, synced in the private clone SYNC and never in
// SOURCE: the PR's remote stack through gh stack checkout, else the stack the
// source catalog lists it in. Prints {trunk, members}; 3 when there is neither.

export const ghStack = (
  source: string,
  entryFile: string,
  sync: string,
  slug: string,
  seconds: number,
  transfer: number,
) =>
  Effect.gen(function* () {
    const common = yield* gitOut(["-C", source, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (!common.ok) {
      return yield* fail(1);
    }
    const entryText = yield* readText(entryFile).pipe(Effect.orElseSucceed(() => ""));
    const entry = parse(entryText);
    const n = field(entry, "number");
    const number = isJsonObject(n) ? (literals.get(n) ?? "") : "";
    if (!number) {
      return yield* fail(1);
    }
    const catalog = `${common.out}/gh-stack`;
    let selected: Schema.Json | null = null;
    if (yield* isFile(catalog)) {
      const read = yield* readText(catalog).pipe(Effect.catch((error) => Effect.succeed(error)));
      if (typeof read !== "string") {
        yield* Console.error(`jq: error: Could not open ${catalog}: ${read.message}`);
        return yield* fail(1);
      }
      try {
        // jq read no value from a blank file: a stack, but one with no branches.
        selected = read.trim()
          ? catalogStack(read, Number(number), text(field(entry, "headRefName")))
          : { branches: [] };
      } catch (error) {
        yield* Console.error(`jq: error: ${error instanceof JqError ? error.message : "unreadable catalog"}`);
        return yield* fail(1);
      }
    }
    const gh = yield* forgeRunner(false, seconds);
    const api = yield* gh(
      "api",
      "--hostname",
      slug.slice(0, slug.indexOf("/")),
      `repos/${slug.slice(slug.indexOf("/") + 1)}/stacks?pull_request=${number}`,
    );
    let stacks: Schema.Json | undefined = [];
    if (api.exitCode !== 0) {
      if (!api.stderr.includes("HTTP 404")) {
        yield* Console.error(`GitHub stack discovery failed: ${api.stderr.replace(/\n+$/, "")}`);
        return yield* fail(1);
      }
    } else {
      stacks = yield* jsonOf(api.stdout);
      // jq says nothing about no input at all.
      if (stacks === undefined && api.stdout.trim()) {
        yield* Console.error("jq: parse error: gh api printed no JSON");
      }
    }
    if (!Array.isArray(stacks) || stacks.length > 1) {
      return yield* fail(1);
    }
    const remote = stacks.length === 1;
    if (!remote && selected === null) {
      return yield* fail(3);
    }
    const origin = yield* gitOut(["-C", source, "remote", "get-url", "origin"]);
    if (!origin.ok) {
      return yield* fail(1);
    }
    const quiet = { stdoutFd: 2 };
    if (!(yield* isDirectory(`${sync}/.git`)) && !(yield* clonePrivate(source, sync))) {
      return yield* fail(1);
    }
    const own = yield* gitOut(["-C", sync, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (!own.ok || own.out === common.out) {
      return yield* fail(1);
    }
    // This clone is disposable. Detach before moving its branch refs so a repeat
    // gather cannot leave its index or worktree at an older branch tip.
    if (
      !(yield* gitOk(["-C", sync, "remote", "set-url", "origin", origin.out])) ||
      !(yield* gitOk(["-C", sync, "checkout", "--quiet", "--detach", "--force"], quiet))
    ) {
      return yield* fail(1);
    }
    if (remote) {
      // checkout prefers local membership. Discard only this private catalog so
      // a previous review cannot hide newly added remote stack members.
      yield* removed(`${sync}/.git/gh-stack`);
      const checkout = yield* forgeRunner(false, transfer, { cwd: sync, stdoutFd: 2, stderrFd: 2 });
      if ((yield* checkout("stack", "checkout", text(field(entry, "url")))).exitCode !== 0) {
        return yield* fail(1);
      }
    } else {
      if (
        !(yield* copied(catalog, `${sync}/.git/gh-stack`)) ||
        !(yield* gitOk(["-C", sync, "fetch", "--quiet", "origin"], quiet))
      ) {
        return yield* fail(1);
      }
      for (const branch of each(field(selected, "branches"))) {
        const name = text(field(branch, "branch"));
        const ref = `refs/remotes/origin/${name}`;
        if ((yield* git(["-C", sync, "rev-parse", "--verify", ref], { quiet: true })).exitCode !== 0) {
          continue;
        }
        if (!(yield* gitOk(["-C", sync, "update-ref", `refs/heads/${name}`, ref]))) {
          return yield* fail(1);
        }
      }
      const head = ["checkout", "--quiet", "-B", text(field(entry, "headRefName")), text(field(entry, "headRefOid"))];
      if (!(yield* gitOk(["-C", sync, ...head], quiet))) {
        return yield* fail(1);
      }
    }
    const view = yield* (yield* forgeRunner(false, seconds, { cwd: sync, stderrFd: 2 }))("stack", "view", "--json");
    if (view.exitCode !== 0) {
      return yield* fail(1);
    }
    // jq with no input prints nothing, and the native order refuses that.
    if (!view.stdout.trim()) {
      return "";
    }
    try {
      return compactRaw(members(parse(view.stdout)));
    } catch {
      // jq's own exit status for a filter error.
      yield* Console.error("jq: error: gh stack view is not a stack");
      return yield* fail(5);
    }
  });

// Graphite. gt's text as bash read it: escape sequences stripped per line, the
// command's trailing line breaks dropped.
const space = /^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g;
const escapes = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g");
const gtLines = (out: string) =>
  out
    .replaceAll("\0", "")
    .replace(/\n+$/, "")
    .split("\n")
    .map((line) => line.replaceAll(escapes, ""));

// Tip-first branch names from `gt log short --stack`; 2 for a drawing that forks.
const logBranches = (log: string): StackOrder | Array<string> => {
  const names: Array<string> = [];
  for (const line of gtLines(log)) {
    if (!/[◯◉]/.test(line)) {
      continue;
    }
    if (/[┴┬┘┐┌└]/.test(line)) {
      return { code: 2, error: "branched stack in gt log short; refusing to pick a side" };
    }
    const name = /^[ \t]*([^ \t]*)/.exec(line.replace(/.*[◯◉][ \t\n\v\f\r]*/, ""))?.[1];
    if (name) {
      names.push(name);
    }
  }
  return names.length ? names : failed("gt log short --stack listed no branches");
};

// Parent and PR from `gt branch info` text (no JSON flag on gt 1.8.6; its
// Children: is empty even for a parent, so it is not read).
const branchInfo = (out: string) => {
  let parent = "";
  let pr = "";
  for (const line of gtLines(out)) {
    if (line.startsWith("Parent:")) {
      parent = line.slice(7).replaceAll(space, "");
      continue;
    }
    pr = /^PR #([0-9]+)/.exec(line)?.[1]?.replace(/^0+(?=\d)/, "") ?? pr;
  }
  return { parent, pr };
};

// The trunk names the Graphite config holds, as jq -r printed them.
const trunkNames = (config: Schema.JsonObject | undefined) => {
  const trunks = config?.trunks;
  const listed = Array.isArray(trunks) ? trunks : isJsonObject(trunks) ? Object.values(trunks) : [];
  if (listed.some((t) => t !== null && !isJsonObject(t))) {
    return undefined;
  }
  return [config?.trunk, ...listed.map((t) => (isJsonObject(t) ? t.name : null))].flatMap((name) =>
    name === null || name === undefined || name === "" ? [] : [text(name)],
  );
};
const trunkName = (config: Schema.JsonObject | undefined) => {
  const { trunk, trunks } = config ?? {};
  if (trunk !== null && trunk !== undefined && trunk !== false) {
    return text(trunk);
  }
  const first = Array.isArray(trunks) ? (trunks as ReadonlyArray<Schema.Json>)[0] : trunks;
  const name = isJsonObject(first) ? first.name : null;
  return name === null || name === undefined || name === false ? "main" : text(name);
};

const commonDir = (repo: string) => gitOut(["-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir"]);

// The PR's Graphite stack, synced with gt only in the private clone SYNC: gt
// rewrites branches wherever it runs. Root-first PR numbers; 2 for a fork.
export const graphiteStack = (source: string, branch: string, sync: string) =>
  Effect.gen(function* () {
    const gtBin = yield* (yield* Which).find("gt");
    if (Option.isNone(gtBin)) {
      return failed("review-pr needs gt on PATH (this repo is Graphite-initialized)");
    }
    const proc = yield* Proc;
    const env = yield* (yield* Env).vars;
    const gt = (args: ReadonlyArray<string>, fds?: { stdoutFd: number; stderrFd: number }) =>
      proc
        .run(gtBin.value, [...args, "--no-interactive", "--cwd", sync], { env, keepOutputOnSignal: true, ...fds })
        .pipe(
          Effect.flatMap(heedSigint),
          Effect.orElseSucceed(() => ({ exitCode: 127, stdout: "", stderr: "" })),
        );
    const quiet = { stdoutFd: 2 };
    // Own git dir, origin and Graphite config copied from the source.
    const origin = yield* gitOut(["-C", source, "remote", "get-url", "origin"]);
    if (!origin.ok) {
      return failed();
    }
    if (!(yield* exists(`${sync}/.git`)) && !(yield* clonePrivate(source, sync))) {
      return failed();
    }
    const mine = (yield* commonDir(source)).out;
    const theirs = (yield* commonDir(sync)).out;
    if (mine === theirs) {
      return failed("private Graphite clone shares a git dir with the source; refusing to sync");
    }
    const config = `${theirs}/.graphite_repo_config`;
    if (
      !(yield* gitOk(["-C", sync, "remote", "set-url", "origin", origin.out])) ||
      !(yield* copied(`${mine}/.graphite_repo_config`, config))
    ) {
      return failed();
    }
    const cfgText = yield* readText(config).pipe(Effect.orElseSucceed(() => ""));
    const cfg = parse(cfgText);
    // jq says nothing about an empty file.
    if (!cfg && cfgText.trim()) {
      yield* Console.error(`jq: error: cannot read ${config}`);
    }
    const trunk = cfg ? trunkName(cfg) : "";
    const trunks = trunkNames(cfg);
    if (cfg && !trunks) {
      yield* Console.error(`jq: error: ${config} lists a trunk that is not an object`);
    }
    const stack = Effect.fn(function* (from: string) {
      // --no-checkout: get must not switch. The checkout below is only in this clone.
      // Its output in one file, in the order gt wrote it, shown only on failure.
      const { got, output } = yield* Effect.scoped(
        Effect.gen(function* () {
          const said = yield* FileSystem.FileSystem.use((fs) => fs.makeTempFileScoped());
          const fd = openSync(said, "w");
          const ran = yield* gt(["get", from, "--remote-upstack", "--no-checkout", "--no-restack"], {
            stdoutFd: fd,
            stderrFd: fd,
          }).pipe(Effect.ensuring(Effect.sync(() => closeSync(fd))));
          return { got: ran, output: yield* readText(said).pipe(Effect.orElseSucceed(() => "")) };
        }),
      );
      if (got.exitCode !== 0) {
        return failed(`gt get ${from} failed in the private clone: ${output.replace(/\n+$/, "")}`);
      }
      if (!(yield* gitOk(["-C", sync, "checkout", "--quiet", "--force", from], quiet))) {
        return failed(`private clone has no branch ${from} after gt get`);
      }
      const log = yield* gt(["log", "short", "--stack"]);
      if (log.exitCode !== 0) {
        return failed(`gt log short --stack failed: ${log.stderr.replace(/\n+$/, "")}`);
      }
      const names = logBranches(log.stdout);
      const last = Array.isArray(names) ? (names.at(-1) ?? "") : "";
      if (Array.isArray(names) && !trunks?.includes(last)) {
        return failed(`gt log short --stack did not reach trunk ${trunk} (ended at ${last})`);
      }
      return names;
    });
    let branches = yield* stack(branch);
    // A log from a non-root branch omits siblings below it. Re-log from the root.
    const root = Array.isArray(branches) ? branches.at(-2) : undefined;
    if (root !== undefined && root !== branch) {
      branches = yield* stack(root);
    }
    if (!Array.isArray(branches)) {
      return branches;
    }
    const repeated = branches.find((name, i) => branches.indexOf(name) !== i);
    if (repeated !== undefined) {
      return failed(`cycle in stack at ${repeated}`);
    }
    if (!branches.includes(branch)) {
      return failed(`branch ${branch} is not in the root stack; refusing to guess`);
    }
    const prs: Array<string> = [];
    for (const [i, name] of branches.slice(0, -1).entries()) {
      const info = yield* gt(["branch", "info", "--branch", name]);
      if (info.exitCode !== 0) {
        return failed(`gt branch info ${name} failed: ${info.stderr.replace(/\n+$/, "")}`);
      }
      const { parent, pr } = branchInfo(info.stdout);
      // Linearity is the log drawing (a fork fails the parse) plus this parent.
      if (parent !== branches[i + 1]) {
        const said = `gt branch info parent of ${name} is ${parent || "(none)"}, but gt log short --stack says ${branches[i + 1]}`;
        return failed(`${said}; refusing to guess`);
      }
      if (!pr) {
        return failed(`branch ${name} has no PR in gt branch info`);
      }
      prs.push(pr);
    }
    if (!prs.length) {
      return failed(`gt log short --stack of ${branch} has no PRs above trunk`);
    }
    // The log is tip-first. The stack is root-first.
    return { code: 0, numbers: prs.toReversed() } satisfies StackOrder;
  });

// A value as jq -r printed it; a PR number keeps its own text.
const jqText = (value: Schema.Json | undefined) =>
  isJsonObject(value) && literals.has(value) ? (literals.get(value) ?? "") : text(value);
const jqError = (what: string) => Console.error(`jq: error: ${what}`);
const stackOrder = (via: string, trunk: string, numbers: ReadonlyArray<string>) => ({
  numbers,
  json: `{"via":${JSON.stringify(via)},"trunk":${JSON.stringify(trunk)},"numbers":[${numbers.join(",")}]}`,
});

// A field of the JSON gh or origin printed, as jq -r read it: "" for no input,
// undefined (after jq's error) for text that is not JSON or a field it cannot reach.
const jqField = (out: string, key: string) =>
  Effect.gen(function* () {
    if (!out.trim()) {
      return "";
    }
    const value = parse(out);
    if (!value) {
      yield* jqError("cannot parse the output as JSON");
      return undefined;
    }
    return jqText(value[key]);
  });

// origin/HEAD in the source, else GitHub's default branch.
const defaultBranch = (source: string, slug: string, seconds: number) =>
  Effect.gen(function* () {
    if (source) {
      const ref = (yield* gitOut(["-C", source, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], {
        quiet: true,
      })).out;
      if (ref.startsWith("refs/remotes/origin/")) {
        return ref.slice("refs/remotes/origin/".length);
      }
    }
    const view = yield* (yield* forgeRunner(false, seconds, { stderrFd: 2 }))(
      "repo",
      "view",
      slug,
      "--json",
      "defaultBranchRef",
    );
    if (view.exitCode !== 0) {
      return undefined;
    }
    const ref = view.stdout.trim() ? parse(view.stdout) : {};
    if (
      !ref ||
      (ref.defaultBranchRef !== undefined && ref.defaultBranchRef !== null && !isJsonObject(ref.defaultBranchRef))
    ) {
      yield* jqError("gh repo view is not a repo");
      return undefined;
    }
    const name = isJsonObject(ref.defaultBranchRef) ? ref.defaultBranchRef.name : null;
    const found = name === null || name === undefined || name === false ? "" : jqText(name);
    return found && found !== "null" ? found : undefined;
  });

// Origin's view of the PR's stack, asked from an empty folder: even view can
// reconcile records inside a checkout, and stale ones could hide remote members.
const originView = (slug: string, n: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const neutral = yield* FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped());
      const repo = slug.slice(slug.indexOf("/") + 1);
      const run = yield* forgeRunner(true, 0, { cwd: neutral, stderrFd: 2 });
      return yield* run("stack", "view", n, "-R", repo, "--json", "source,trunk,members");
    }),
  );

// The PR in ENTRY (its view JSON) and its stack, root first, as
// {via, trunk, numbers}. SOURCE may be empty: then only the GitHub walk runs.
// SYNC is the private clone gt and gh stack work in.
export const discoverStack = (
  slug: string,
  entryFile: string,
  source: string,
  sync: string,
  backend: string,
  seconds: number,
  transfer: number,
) =>
  Effect.gen(function* () {
    const entry = parse(yield* readText(entryFile).pipe(Effect.orElseSucceed(() => "")));
    const n = jqText(entry?.number);
    const sameRepo = entry !== undefined && entry.isCrossRepository !== true;
    let via = "github";
    let trunk: string | undefined;
    let order: StackOrder;
    if (backend === "origin") {
      via = "origin";
      const view = yield* originView(slug, n);
      if (view.exitCode !== 0) {
        return yield* fail(1);
      }
      const raw = view.stdout.trim() ? parse(view.stdout) : undefined;
      if (view.stdout.trim() && typeof raw?.trunk !== "string") {
        yield* jqError(raw ? "the stack's trunk is not a string" : "cannot parse origin's stack as JSON");
      }
      trunk = typeof raw?.trunk === "string" ? shell(branchName(raw.trunk)) : "";
      order = nativeOrder(view.stdout);
    } else if (backend === "gt" && source && sameRepo) {
      via = "graphite";
      const config = `${(yield* commonDir(source)).out}/.graphite_repo_config`;
      const read = yield* readText(config).pipe(Effect.orElseSucceed(() => undefined));
      const cfg = read === undefined ? undefined : parse(read);
      if (read === undefined || (!cfg && read.trim())) {
        yield* jqError(`cannot read ${config}`);
      }
      trunk = cfg ? trunkName(cfg) : "";
      order = yield* graphiteStack(source, jqText(entry.headRefName), sync);
    } else {
      trunk = yield* defaultBranch(source, slug, seconds);
      if (trunk === undefined) {
        yield* Console.error(`could not tell the trunk branch for ${slug}`);
        return yield* fail(1);
      }
      const native =
        source && sameRepo
          ? yield* ghStack(source, entryFile, sync, slug, seconds, transfer).pipe(
              Effect.map((payload) => ({ code: 0, payload })),
              Effect.catchTag("ExitWith", ({ code }) => Effect.succeed({ code, payload: "" })),
            )
          : { code: 3, payload: "" };
      if (native.code === 3) {
        order = yield* githubStack(slug, entryFile, trunk, seconds);
      } else if (native.code === 0) {
        via = "gh-stack";
        trunk = yield* jqField(native.payload, "trunk");
        order = nativeOrder(native.payload);
      } else {
        return yield* fail(native.code);
      }
    }
    if (order.code !== 0 && order.error) {
      yield* Console.error(order.error);
    }
    if (order.code === 2) {
      // A fork is not fatal: review the named PR alone, in its own run dir.
      yield* Console.error(`branched stack; reviewing PR #${n} alone`);
      return stackOrder(backend === "origin" ? "origin" : "github", jqText(entry?.baseRefName), [n]);
    }
    if (order.code !== 0) {
      return yield* fail(order.code);
    }
    const { numbers } = order;
    // Always the root PR's base, even when that is not the default branch.
    if (via === "github" && numbers[0] === n) {
      trunk = jqText(entry?.baseRefName);
    } else if (via === "github") {
      const root = yield* (yield* forgeRunner(false, seconds, { stderrFd: 2 }))(
        "pr",
        "view",
        numbers[0] ?? "",
        "-R",
        slug,
        "--json",
        "baseRefName",
      );
      trunk = root.exitCode === 0 ? yield* jqField(root.stdout, "baseRefName") : undefined;
    }
    if (trunk === undefined) {
      return yield* fail(1);
    }
    if (!numbers.includes(n)) {
      yield* Console.error(`native stack omitted requested PR #${n}`);
      return yield* fail(1);
    }
    return stackOrder(via, trunk, numbers);
  });

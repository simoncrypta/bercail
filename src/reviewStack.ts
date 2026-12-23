// Stack discovery for review-pr, moving here from lib/stack.sh one part at a time.
import type { Schema } from "effect";
import { Console, Effect, FileSystem } from "effect";
import { ExitWith } from "./commands/failed.ts";
import { forgeRunner } from "./commands/reviewForge.ts";
import { readText } from "./files.ts";
import { git, gitOk, gitOut } from "./git.ts";
import { isFile } from "./repo.ts";
import { isJsonObject, jsonOf } from "./json.ts";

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

const isDirectory = (path: string) =>
  FileSystem.FileSystem.use((fs) => fs.stat(path)).pipe(
    Effect.map((info) => info.type === "Directory"),
    Effect.orElseSucceed(() => false),
  );
const copied = (from: string, to: string) =>
  FileSystem.FileSystem.use((fs) => fs.copyFile(from, to)).pipe(
    Effect.as(true),
    Effect.catch((error) => Console.error(`cp: ${error.message}`).pipe(Effect.as(false))),
  );
const removed = (path: string) => FileSystem.FileSystem.use((fs) => fs.remove(path)).pipe(Effect.ignore);

const fail = (code: number) => Effect.fail(new ExitWith({ code }));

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
    if (!(yield* isDirectory(`${sync}/.git`)) && !(yield* gitOk(["clone", "--quiet", source, sync], quiet))) {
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

// Stack discovery for review-pr, moving here from lib/stack.sh one part at a time.
import type { Schema } from "effect";
import { Console, Effect } from "effect";
import { forgeRunner } from "./commands/reviewForge.ts";
import { readText } from "./files.ts";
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

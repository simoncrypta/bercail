// Stack discovery for review-pr, moving here from lib/stack.sh one part at a time.
import type { Schema } from "effect";
import { isJsonObject } from "./json.ts";

type NativeOrder =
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
export const nativeOrder = (payload: string): NativeOrder => {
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

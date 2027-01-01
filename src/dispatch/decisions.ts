// A title can point Shep to a decision, not tell it whether the job reverses it.
// Return references only: prompts, choices and close reasons are not instructions.
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { entryAt } from "../files.ts";
import { at, parseJson } from "../json.ts";
import { CommandError } from "../reasons.ts";
import { DryRun, state } from "./host.ts";
import type { Job, Listed } from "./issue.ts";

const text = (value: unknown) => (typeof value === "string" ? value : "");
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const common = new Set(
  (
    "about after again also before being between both could does doing done each from have here into just like " +
    "make more most must need needs only other over same should since some still such than that their them then " +
    "there these they this those through under until very want what when where which while will with without " +
    "would your bercail shep desk desks card land merge review"
  ).split(" "),
);
const words = (s: string) =>
  new Set(
    s
      .split(" ")
      .filter((w) => w.length >= 4 && !common.has(w))
      .map((w) => w.replace(/s$/, "")),
  );

// Exact phrases catch short topics like gateway-token. For a reworded job,
// require at least three distinct words and half the title's significant words.
const onSubject = (title: string) => {
  const subject = normalize(title);
  const terms = words(subject);
  return (source: string) => {
    const other = normalize(source);
    const [phrase, longer] = subject.length <= other.length ? [subject, other] : [other, subject];
    if (!phrase) {
      return false;
    }
    if (phrase === longer || (phrase.includes(" ") && ` ${longer} `.includes(` ${phrase} `))) {
      return true;
    }
    const candidates = words(other);
    const shared = [...terms].filter((term) => candidates.has(term)).length;
    return shared >= 3 && shared * 2 >= terms.size;
  };
};

// A missing ledger is normal before the first question. A broken one still
// leaves the dropped jobs from dispatch's ownership lookup to check.
const questions = Effect.gen(function* () {
  const path = join(yield* state, "shep", "questions.json");
  if (!(yield* entryAt(path))) {
    return [];
  }
  // Even opening a FIFO can block under the repo lock. Check and read the same handle.
  const raw = yield* Effect.tryPromise(async () => {
    await using file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    return (await file.stat()).isFile() ? new TextDecoder().decode(await file.readFile()) : undefined;
  });
  if (raw === undefined) {
    return undefined;
  }
  // JSON.parse accepts overflowing numbers that parseJson rejects as a defect.
  const ledger = yield* parseJson(raw).pipe(Effect.catchDefect(() => Effect.succeed(undefined)));
  const list = at(ledger, "questions");
  return Array.isArray(list) ? list : undefined;
}).pipe(Effect.orElseSucceed(() => undefined));

const dropped = /^\s*(?:dropped|cancell?ed|declined|rejected|won['’]?t fix|wontfix)\b/i;

export const decidedBefore = (commonDir: string, job: Job, issues: ReadonlyArray<Listed>, decisionsRead: unknown) =>
  Effect.gen(function* () {
    const matches = onSubject(job.title);
    const found: Array<{ time: number; ref: string }> = [];
    const cards = yield* questions;
    for (const q of cards ?? []) {
      const target = at(q, "target");
      // Shep withdraws a handled Reverse, but the person's decision stands.
      const settled = at(q, "settled");
      const reversed = at(q, "status") === "withdrawn" && at(settled, "outcome") === "reversed";
      const revision = at(q, "revision");
      const token = `${text(at(q, "id"))}@${typeof revision === "number" ? revision : ""}`;
      if (
        (at(q, "status") === "answered" || reversed) &&
        at(q, "kind") !== "guard" &&
        at(target, "repo") === commonDir &&
        at(target, "issue") !== job.id &&
        /^Q[1-9]\d*@[1-9]\d*$/.test(token) &&
        (matches(text(at(target, "topic"))) || matches(text(at(q, "prompt"))))
      ) {
        found.push({ time: Date.parse(text(at(settled ?? at(q, "answer"), "at"))) || 0, ref: token });
      }
    }
    for (const i of issues) {
      if (
        i.id &&
        i.id !== job.id &&
        i.status === "closed" &&
        /^[a-z0-9][a-z0-9._-]*$/i.test(i.id) &&
        dropped.test(i.close_reason ?? "") &&
        matches(i.title ?? "")
      ) {
        found.push({ time: Date.parse(i.closed_at ?? "") || 0, ref: i.id });
      }
    }
    const refs = found
      .sort((a, b) => b.time - a.time)
      .slice(0, 3)
      .map((f) => f.ref);
    const read = Schema.is(Schema.Array(Schema.String))(decisionsRead) ? decisionsRead : [];
    const missing = refs.filter((ref) => !read.includes(ref));
    if (missing.length && !(yield* DryRun)) {
      return yield* new CommandError({
        reason: "dispatch_refused",
        message: `Decided before: ${missing.join(", ")}. Read these records, then add their references to the decisionsRead array and retry.`,
        data: { missing },
      });
    }
    return [
      refs.length && `Decided before: ${refs.join(", ")}. Check these records before proceeding.`,
      !cards && "Dispatch could not read the question ledger. Check it before proceeding.",
    ]
      .filter(Boolean)
      .join(" ");
  });

// The dispatch request on stdin, checked field by field in the order Shep
// learns of its mistakes.
import { Effect, Schema } from "effect";
import { decodeFields } from "../json.ts";
import { isTrail } from "../jobs/trails.ts";
import { fail, run } from "./host.ts";
import type { Input } from "./stack.ts";

const ALLOWED = [
  "repo",
  "issue",
  "target",
  "requestId",
  "stage",
  "message",
  "branch",
  "forkReason",
  "adoptReason",
  "model",
  "stackedOn",
  "stackReason",
  "kind",
  "successor",
  "decisionsRead",
];

// Why Shep sends a follow-up, so bercail shep outcomes can tell rework from the rest.
export const KINDS = ["rebase", "ci", "review", "decision", "scope"];

// A field as the old checks coerced it: what a regex test or a template saw.
const textOf = (value: unknown) => (value ? String(value) : undefined);

const field = Schema.optional(Schema.Unknown);
// The request's fields as JSON gave them, for the checks and the payload hash.
const Raw = Schema.Struct({
  repo: field,
  issue: field,
  target: field,
  requestId: field,
  stage: field,
  message: field,
  branch: field,
  forkReason: field,
  adoptReason: field,
  model: field,
  stackedOn: field,
  stackReason: field,
  kind: field,
  successor: field,
  decisionsRead: field,
});

// The request as JSON gave it, and once checked, what dispatch reads of it.
export const checked = (json: unknown) =>
  Effect.gen(function* () {
    const object = typeof json === "object" && json !== null ? json : undefined;
    const fields = object && (yield* decodeFields(Raw, "the request cannot be read")(object));
    // A trail is its own target: either field names it.
    const raw =
      fields && !fields.issue && isTrail(String(fields.target || "")) ? { ...fields, issue: fields.target } : fields;
    if (
      !object ||
      !raw ||
      !raw.repo ||
      !(/^[a-z0-9][a-z0-9._-]*$/i.test(String(raw.issue || "")) || isTrail(String(raw.issue || "")))
    ) {
      return yield* fail("pass explicit repo and issue (a beads id, or trail:N in an Entire repo) as JSON on stdin");
    }
    const unknown = Object.keys(object).filter((key) => !ALLOWED.includes(key));
    if (unknown.length) {
      return yield* fail(`unknown task field ${unknown.join(", ")}; dispatch takes ${ALLOWED.join(", ")}`);
    }
    if (JSON.stringify(raw).length > 65_536) {
      return yield* fail("request exceeds 64KiB");
    }
    if (raw.branch) {
      yield* run("git", ["check-ref-format", "--branch", String(raw.branch)], undefined);
    }
    const model = raw.model;
    if (model !== undefined && !/^[^/\s]+\/\S+$/.test(typeof model === "string" ? model : "")) {
      return yield* fail(
        "model takes PROVIDER/MODEL[:thinking], as pi --list-models names it (claude-bridge/claude-opus-5-5:high)",
      );
    }
    const kind = raw.kind;
    if (kind !== undefined && !(typeof kind === "string" && KINDS.includes(kind))) {
      return yield* fail(`kind is one of ${KINDS.join(", ")}: why the follow-up is sent`);
    }
    const issue = String(raw.issue);
    const successor = raw.successor;
    if (
      successor !== undefined &&
      (!isTrail(issue) || typeof successor !== "string" || !isTrail(successor) || successor === issue)
    ) {
      return yield* fail("successor must be another trail:N, for a complete or closed trail's live desk");
    }
    // The issue as given, and its task: a job never stacks on itself.
    const itself = new Set<unknown>([raw.issue, `task:${issue}`]);
    // A trail stacks on the trails it waits on; a beads issue on one task's branch.
    const parent = (p: unknown): p is string =>
      typeof p === "string" && (isTrail(issue) ? isTrail(p) : /^task:[a-z0-9][a-z0-9._-]*$/i.test(p)) && !itself.has(p);
    const { stackedOn, stackReason } = raw;
    const stack =
      Array.isArray(stackedOn) &&
      stackedOn.length &&
      (isTrail(issue) || stackedOn.length === 1) &&
      stackedOn.every(parent) &&
      new Set(stackedOn).size === stackedOn.length &&
      typeof stackReason === "string" &&
      stackReason.trim()
        ? { stackedOn: stackedOn.filter(parent), stackReason }
        : undefined;
    if ((stackedOn !== undefined || stackReason !== undefined) && !stack) {
      return yield* fail(
        'stackedOn and stackReason go together: on a trail, stackedOn lists once each trail it still waits on (["trail:59","trail:60"]); on a beads issue, the one task whose branch the new desk starts from (["task:app-12"]); stackReason says why the person wants it started on their unmerged work',
      );
    }
    const input: Input = {
      repo: String(raw.repo),
      issue,
      target: textOf(raw.target),
      requestId: typeof raw.requestId === "string" ? raw.requestId : "",
      stage: textOf(raw.stage) || "bstack",
      message: typeof raw.message === "string" ? raw.message : "",
      branch: textOf(raw.branch),
      forkReason: textOf(raw.forkReason),
      adoptReason: typeof raw.adoptReason === "string" ? raw.adoptReason : undefined,
      model: typeof model === "string" ? model : undefined,
      stackedOn: stack?.stackedOn,
      stackReason: stack?.stackReason,
      kind: typeof kind === "string" ? kind : undefined,
      successor,
    };
    return { raw, input };
  });

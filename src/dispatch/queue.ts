// The file queue that carries a follow-up to its desk's Pi.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Clock, Effect, Schema } from "effect";
import { directoryEntries, exists, makeDirectory, readDirectory, readJson, writeText } from "../files.ts";
import { at, decodeFields, decodeRecord, loose } from "../json.ts";
import { DryRun, state } from "./host.ts";
import type { Owner, Request } from "./model.ts";

const text = loose(Schema.String);
// A queue file, as queue writes it (v2) or v0.17 did.
const Queued = Schema.Struct({
  v: Schema.optional(Schema.Unknown),
  request: Schema.optional(Schema.Unknown),
  owner: Schema.optional(Schema.Unknown),
  delivery: Schema.optional(Schema.Unknown),
});
const QueuedOwner = Schema.Struct({ desk: text });

// A follow-up's file name ends in a hash of the request, so a retry finds it
// under whichever desk it went to, after an adoption too.
const sentAs = (repo: string, id: string, request: Pick<Request, "id">) =>
  `-${createHash("sha256").update(`${repo}\0${id}\0${request.id}`).digest("hex")}.json`;

export const queued = (repo: string, id: string, request: Request) =>
  Effect.gen(function* () {
    const root = join(yield* state, "desk-follow-ups");
    if (!(yield* exists(root))) {
      return null;
    }
    for (const desk of (yield* directoryEntries(root)).filter((d) => d.type === "Directory")) {
      const hit = (yield* readDirectory(join(root, desk.name))).find((f) => f.endsWith(sentAs(repo, id, request)));
      if (hit) {
        const path = join(root, desk.name, hit);
        const file = yield* Effect.flatMap(
          readJson(path),
          decodeRecord(Queued, `follow-up ${path} cannot be read; inspect it`),
        );
        return {
          path,
          file,
          desk: (yield* decodeFields(QueuedOwner, `follow-up ${path} names no desk`)(file.owner)).desk,
        };
      }
    }
    return null;
  });

// A retry uses the first hit. History needs a unique submitted decision, even
// across desks. List names once and read only the requests the reports cite.
export const submittedDecisions = (repo: string, id: string, tokens: Iterable<string>) =>
  Effect.gen(function* () {
    const root = join(yield* state, "desk-follow-ups");
    const desks = (yield* directoryEntries(root)).filter((d) => d.type === "Directory");
    const files = (yield* Effect.forEach(desks, ({ name }) =>
      Effect.map(directoryEntries(join(root, name)), (entries) => entries.map((file) => ({ ...file, desk: name }))),
    )).flat();
    const matches = new Map<string, { payload: unknown; owner: unknown }>();
    for (const token of tokens) {
      const suffix = sentAs(repo, id, { id: token });
      const hits = files.filter((f) => f.name.endsWith(suffix));
      if (hits.length !== 1 || hits[0].type !== "File") {
        continue;
      }
      const { desk, name } = hits[0];
      // A number that overflows to Infinity makes parseJson die rather than fail.
      const file = yield* readJson(join(root, desk, name)).pipe(Effect.catchCause(() => Effect.succeed(null)));
      const request = at(file, "request");
      const owner = at(file, "owner");
      if (
        at(file, "v") === 2 &&
        at(file, "authority") === false &&
        at(file, "delivery") === "submitted" &&
        at(file, "repo") === repo &&
        at(file, "issue") === id &&
        at(request, "kind") === "decision" &&
        at(request, "id") === token &&
        at(owner, "desk") === desk
      ) {
        matches.set(token, { payload: at(request, "payload"), owner });
      }
    }
    return matches;
  });

// Write the follow-up for owner's desk; dispatch looked for an earlier one first.
// Its name starts with a number above the desk's others (the time, unless the
// clock went back), so the desk takes them in dispatch order.
export const queue = (repo: string, id: string, owner: Owner, checkoutBranch: string, request: Request) =>
  Effect.gen(function* () {
    if (yield* DryRun) {
      return null;
    }
    const dir = join(yield* state, "desk-follow-ups", owner.desk);
    yield* makeDirectory(dir, { recursive: true, mode: 0o700 });
    const last = Math.max(0, ...(yield* readDirectory(dir)).map((f) => Number(/^(\d+)-/.exec(f)?.[1] || 0)));
    const now = yield* Clock.currentTimeMillis;
    const path = join(dir, `${String(Math.max(now, last + 1)).padStart(15, "0")}${sentAs(repo, id, request)}`);
    // The consumer waits for the branch dispatch checked, without changing the task's branch.
    const checkout = checkoutBranch === owner.branch ? {} : { checkout_branch: checkoutBranch };
    yield* writeText(
      path,
      JSON.stringify({ v: 2, repo, issue: id, owner, ...checkout, request, delivery: "queued", authority: false }) +
        "\n",
      { mode: 0o600, flag: "wx" },
    );
    return path;
  });

// What a follow-up answers once queue ran: a dry run wrote no file.
export const delivered = (path: string | null) => (path ? { status: "queued", path } : { status: "would-queue" });

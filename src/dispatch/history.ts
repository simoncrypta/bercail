// The handoffs a repo's desks were started with (handoffs.jsonl), what bercail
// cleanup retired (retired.jsonl), and the terminals hc shows now.
import { join } from "node:path";
import { Effect, Schema } from "effect";
import type { Types } from "effect";
import { entryAt, exists, readJson, readText } from "../files.ts";
import { at, decodeFields, decodeRecord, nullable, parseJson } from "../json.ts";
import { variable } from "../platform/env.ts";
import { DispatchError, fail, hc, mainOf, run, state } from "./host.ts";

const text = nullable(Schema.String);

// A terminal as hc ls and hc get print it. One bercail cannot read refuses:
// read as unlabelled or not live, it would look like no owner.
export const Terminal = Schema.Struct({
  address: text,
  cwd: text,
  state: text,
  status: Schema.optional(Schema.Unknown),
  turn: Schema.optional(Schema.Unknown),
  pid: nullable(Schema.Number),
  labels: nullable(Schema.Record(Schema.String, Schema.String)),
  foreground: nullable(
    Schema.Struct({ pid: nullable(Schema.Number), name: text, argv: nullable(Schema.Array(Schema.String)) }),
  ),
});
const readTerminal = decodeRecord(Terminal, "hc returned a terminal bercail cannot read; owner UNKNOWN, no launch");
export type Terminal = typeof Terminal.Type;
const Snapshot = Schema.Struct({ terminals: Schema.optional(Schema.Unknown) });

// The terminals of `hc ls --json …`; an answer of another shape says nothing of them.
export const terminals = (repo: string, ...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const snapshot = yield* Effect.flatMap(
      hc(repo, "ls", "--json", ...args),
      decodeFields(Snapshot, "hc returned no terminal snapshot; owner UNKNOWN"),
    );
    if (!Array.isArray(snapshot.terminals)) {
      return yield* fail("hc returned no terminal snapshot; owner UNKNOWN");
    }
    return yield* Effect.forEach(snapshot.terminals, readTerminal);
  });

// One terminal's full record, labels included.
export const terminal = (repo: string, address: string) =>
  Effect.flatMap(hc(repo, "get", address, "--json"), readTerminal);

// A handoffs.jsonl line, as handoff-spawn writes it, and what dispatch learns
// of it. A line of another shape refuses: read as no handoff, it would let a desk start.
const Handoff = Schema.Struct({
  path: text,
  branch: text,
  issue: text,
  space: text,
  desk: text,
  target: text,
  repo: text,
  git: text,
  at: text,
  session: text,
  // Only ever compared with false, as before: an old line holds agent_started 1.
  ok: Schema.optional(Schema.Unknown),
  agent_started: Schema.optional(Schema.Unknown),
  adoptReason: text,
});
export type Handoff = Types.Mutable<typeof Handoff.Type> & {
  retired?: boolean;
  unresolved?: boolean;
  retirementTied?: boolean;
  deskReused?: boolean;
};
const Retirement = Schema.Struct({ path: text, at: text });

const MALFORMED = "malformed handoff record; ownership UNKNOWN, no launch";

// What bercail cleanup retired: each checkout path, and when (retired.jsonl).
const retirements = Effect.gen(function* () {
  const path = join(yield* state, "retired.jsonl");
  if (!(yield* exists(path))) {
    return [];
  }
  const malformed = `malformed line in ${path}; which checkouts are retired is UNKNOWN, no launch`;
  return yield* Effect.forEach((yield* readText(path)).split("\n").filter(Boolean), (line) =>
    parseJson(line).pipe(
      Effect.flatMap(decodeRecord(Retirement, malformed)),
      Effect.mapError(() => new DispatchError({ message: malformed })),
    ),
  );
});

// The handoffs of this repo. One whose checkout bercail cleanup retired after
// it is retired: its desk went on purpose, also once a new checkout has its
// path. One whose checkout is gone otherwise is unresolved, and so is one
// logged in the second of its retirement, which cannot say which came first.
export const records = (repo: string) =>
  Effect.gen(function* () {
    const path = join(yield* state, "handoffs.jsonl");
    if (!(yield* exists(path))) {
      return [];
    }
    const retired = yield* retirements;
    const out: Array<Handoff> = [];
    // A Beads author label names just the terminal. Count its starts before
    // filtering by repo, since another repo can reuse the same address.
    const starts = new Map<string, number>();
    for (const line of (yield* readText(path)).split("\n").filter(Boolean)) {
      const record: Handoff = yield* parseJson(line).pipe(
        Effect.flatMap(decodeRecord(Handoff, MALFORMED)),
        Effect.mapError(() => new DispatchError({ message: MALFORMED })),
      );
      if (record.desk && record.ok !== false && record.agent_started !== false) {
        starts.set(record.desk, (starts.get(record.desk) ?? 0) + 1);
      }
      const at = record.path;
      if (!at) {
        continue;
      }
      // A tied timestamp cannot prove that the handoff saw the current worktree.
      record.retirementTied = retired.some((r) => r.path === at && record.at === r.at);
      if (retired.some((r) => r.path === at && typeof r.at === "string" && (record.at || "") < r.at)) {
        if (!record.repo || record.repo === repo) {
          out.push({ ...record, retired: true });
        }
        continue;
      }
      const main = yield* mainOf(at).pipe(Effect.option);
      if (main._tag === "Some") {
        if (main.value === repo) {
          out.push(record);
        }
      } else if (!record.repo || record.repo === repo) {
        out.push({ ...record, unresolved: true });
      }
    }
    for (const record of out) {
      if (record.desk && (starts.get(record.desk) ?? 0) > 1) {
        record.deskReused = true;
      }
    }
    return out;
  });

// An adoption starts a new ownership epoch: the records before it name desks
// that are gone, so they neither own the task nor conflict with its new desk.
export function owned(history: ReadonlyArray<Handoff>, id: string, target: string, fork: boolean): Array<Handoff> {
  const handoffs = history.filter((r) => r.issue === id || (!fork && r.target === target));
  const epoch = handoffs.findLastIndex((r) => r.issue === id && r.adoptReason);
  return epoch < 0 ? handoffs : handoffs.slice(epoch);
}

// A handoffs.jsonl line of a spawn that ended partial, as handoff-spawn writes it.
export const failed = (r: Handoff) => r.ok === false && r.agent_started === false && !r.desk;

// The issue's handoffs.jsonl lines when each is of a spawn that ended partial.
// Null when there are none, or when one may have started a desk.
export function partial(history: ReadonlyArray<Handoff>, id: string): Array<Handoff> | null {
  const lines = history.filter((r) => r.issue === id);
  return lines.length && lines.every(failed) ? lines : null;
}

// A terminal at its own interactive shell, by what hc get shows (lib/desk.sh's
// at_shell): no bercail role, and in front the terminal's own process, a shell
// with no command or script (-c, a launcher) in its argv.
const SHELL = /^(ba|z|fi|da|k)?sh$/;
export const idle = (t: Terminal) => {
  const argv = t.foreground?.argv ?? [];
  return (
    !t.labels?.["bercail.role"] &&
    SHELL.test(t.foreground?.name || "") &&
    typeof t.foreground?.pid === "number" &&
    t.foreground.pid === t.pid &&
    argv.length > 0 &&
    SHELL.test(argv[0].replace(/^-/, "").split("/").at(-1) ?? "") &&
    argv.slice(1).every((a) => ["-i", "-l", "-li", "-il", "--login"].includes(a))
  );
};

// A terminal can outlive its space. Only use the window to explain a refusal,
// never to discount a live terminal or mistake a failed lookup for a closed space.
const Spaces = Schema.Struct({ spaces: Schema.Array(Schema.Struct({ id: Schema.NonEmptyString })) });
const listedSpaces = (repo: string) =>
  Effect.gen(function* () {
    const app = (yield* variable("HERDR_APP_BIN")) || "herdr-app";
    const { spaces } = yield* run(app, ["ls"], repo).pipe(
      Effect.flatMap(parseJson),
      Effect.flatMap(Schema.decodeUnknownEffect(Spaces)),
      Effect.catch(() => fail("cannot verify the partial creation's space; check herdr-app ls, then retry")),
    );
    return spaces.map((s) => s.id);
  });

// The desk mod can start plain Pi without a record. With a wrapper, claim()
// writes the issue there before labelling the terminal. A saved transcript
// also means this isn't the empty Pi a space just started.
const bareDesk = (t: Terminal, space: string) =>
  Effect.gen(function* () {
    const { address, labels } = t;
    if (
      t.state !== "live" ||
      !address ||
      !/^[a-z0-9][a-z0-9_-]*$/i.test(address) ||
      (t.status !== undefined && t.status !== null && at(t.status, "state") !== "idle") ||
      (t.turn ?? 0) !== 0 ||
      labels?.["bercail.role"] !== "agent" ||
      labels["bercail.space"] !== space ||
      labels["bercail.issue"] ||
      labels["bercail.review.session"] ||
      labels["bercail.shep"]
    ) {
      return false;
    }
    const path = join(yield* state, "desk-sessions", `${address}.json`);
    if (!(yield* entryAt(path))) {
      return true;
    }
    const record = yield* readJson(path);
    const file = at(record, "session_file") ?? "";
    return (
      at(record, "address") === address &&
      at(record, "space") === space &&
      at(record, "harness") === "pi" &&
      at(record, "issue") === "" &&
      (file === "" || (typeof file === "string" && !(yield* entryAt(file))))
    );
  }).pipe(Effect.orElseSucceed(() => false));

// A desk may still come up in a partial creation's space (the space's own desk
// starts by itself), so its outcome is settled only once that space is closed.
// A retry that finishes the creation starts that desk itself: for it (shells),
// one space that holds only idle shells is settled too.
export const closed = (repo: string, lines: ReadonlyArray<Handoff>, shells = false) =>
  Effect.gen(function* () {
    if (lines.some((r) => !r.space)) {
      return yield* fail("the partial creation recorded no space, so its desk may still come up; inspect it");
    }
    const open = new Set<string>();
    for (const space of new Set(lines.map((r) => String(r.space)))) {
      for (const label of ["herdr.space", "bercail.space"]) {
        for (const t of yield* terminals(repo, "--label", `${label}=${space}`)) {
          if (t.state !== "live") {
            continue;
          }
          const address = String(t.address);
          // Only the original retry checks for a bare desk. A follow-up can
          // reach this refusal for its own verified owner, not a stray.
          const detail = shells ? yield* terminal(repo, address) : undefined;
          if (detail && idle(detail)) {
            open.add(space);
            continue;
          }
          if ((yield* listedSpaces(repo)).includes(space)) {
            return yield* fail(
              `space ${space} of the partial creation is still open (terminal ${address}${shells ? ", not an idle shell" : ""}); close it, then retry`,
            );
          }
          const other = detail?.labels?.["herdr.space"];
          if (other && other !== space) {
            return yield* fail(`terminal ${address} names both closed space ${space} and space ${other}; inspect it`);
          }
          if (detail?.address === address && (yield* bareDesk(detail, space))) {
            return yield* fail(
              `desk ${address} kept running after space ${space} closed. If you confirm it is unused, run hc kill ${address}, then retry`,
            );
          }
          return yield* fail(`terminal ${address} is labelled with closed space ${space}; inspect it, then retry`);
        }
      }
    }
    if (open.size > 1) {
      const listed = yield* listedSpaces(repo);
      const missing = [...open].find((id) => !listed.includes(id));
      if (missing) {
        return yield* fail(`idle shells still refer to closed space ${missing}; inspect them, then retry`);
      }
      return yield* fail(
        `spaces ${[...open].join(", ")} of the partial creations are still open, and one desk fills one; close all but one, then retry`,
      );
    }
  });

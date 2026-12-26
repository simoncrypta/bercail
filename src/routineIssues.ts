// The issues routine offers one job at a time. A manual desk on that job
// doesn't take the slot: both the Start card's token and the desk must match.
import { Effect, Option, Schema } from "effect";
import { OptionalLocks } from "./git.ts";
import { job } from "./jobs/show.ts";
import { isTrail } from "./jobs/trails.ts";
import { compact, isJsonObject, literalAt, nullable, numberAs, savedJson } from "./json.ts";
import { Env, Paths, Proc, Which } from "./platform/capabilities.ts";
import { tilde } from "./repo.ts";
import { failed, iso, out } from "./routineList.ts";
import { epoch, LEDGER, load, readyCards, readyHanded, readyQueue, readyRepo, source } from "./routineReady.ts";
import { now, validEntry } from "./routineRun.ts";
import type { RoutineEntry } from "./routines.ts";
import { isArgv } from "./routines.ts";
import { bd, bdIssue } from "./shep/context.ts";

const Task = Schema.Struct({
  creation: Schema.optional(
    Schema.Struct({
      id: Schema.Union([Schema.NonEmptyString, Schema.Finite]),
      status: Schema.optional(Schema.String),
      result: Schema.optional(Schema.Struct({ desk: Schema.NonEmptyString })),
    }),
  ),
});
const Bead = Schema.Struct({
  id: Schema.NonEmptyString,
  metadata: nullable(Schema.Struct({ bercail_task: nullable(Task) })),
});

const creationOf = (main: string, issue: string, desk: string) =>
  Effect.gen(function* () {
    const task = isTrail(issue)
      ? yield* Schema.decodeUnknownEffect(Schema.NullOr(Task))(
          (yield* job(main, issue).pipe(Effect.timeout(20_000))).record,
        )
      : (yield* Schema.decodeUnknownEffect(Bead)(yield* bdIssue(main, issue))).metadata?.bercail_task;
    const creation = task?.creation;
    if (creation && !creation.result && creation.status !== "creating" && creation.status !== "unknown") {
      return yield* Effect.fail("missing desk");
    }
    return creation;
  }).pipe(source(`could not check which dispatch started ${desk} on ${issue}`));

const issuesContext = (name: string) =>
  Effect.gen(function* () {
    const { entry, file } = yield* validEntry(name);
    if (entry.run !== "issues") {
      return yield* failed(`[routine.${name}] in ${file} does not run issues`);
    }
    const time = yield* now;
    const { main, common, live } = yield* readyRepo(name, entry, file);
    const cards = [];
    for (const card of yield* readyCards(common)) {
      if (card.kind !== "planning" || card.topic !== `routine:${name}`) {
        continue;
      }
      const { issue, id, revision, status, answer, withdrawal } = card;
      if (status !== "answered" && status !== "withdrawn") {
        continue;
      }
      const said = status === "answered" ? answer?.choice : "withdrawn";
      const at = epoch((status === "answered" ? answer : withdrawal)?.at ?? "");
      if (said === undefined || at === undefined) {
        return yield* failed(LEDGER);
      }
      cards.push({ issue, token: `${id}@${revision}`, said, at });
    }
    for (const { repo, issue, address } of live) {
      if (!issue || (repo && repo !== main)) {
        continue;
      }
      const starts = cards.filter((card) => card.issue === issue && card.said === "Start");
      if (starts.length) {
        const creation = yield* creationOf(main, issue, address);
        if (creation?.result?.desk === address && starts.some(({ token }) => token === creation.id)) {
          return yield* load(`desk ${address} on ${issue}, which it offered, is still open`);
        }
      }
    }
    yield* readyQueue(main, entry);
    return { entry, main, now: time, desks: live, cards };
  }).pipe(Effect.provideService(OptionalLocks, false));

const readyBeads = Schema.is(
  Schema.Array(
    Schema.Struct({
      status: Schema.String,
      labels: nullable(Schema.Array(Schema.String)),
      metadata: nullable(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
);

const fromBeads = (main: string, label: string) =>
  Effect.gen(function* () {
    const raw = yield* bd(["ready", "--json", "--limit", "0", "--brief", "-l", label], main, 10).pipe(
      Effect.mapError(({ status }) =>
        failed(`bd could not list the ready issues of ${main} (bd ready --json -l ${label}, status ${status ?? 1})`),
      ),
    );
    const rows = yield* savedJson(raw, "preserve");
    if (!readyBeads(rows)) {
      return yield* failed(`bd listed the ready issues of ${main} as something other than a JSON array of issues`);
    }
    return rows
      .filter(
        ({ status, labels, metadata }) =>
          status === "open" && labels?.includes(label) && (metadata?.bercail_task ?? null) === null,
      )
      .map((row, i) => ({ row, line: i + 1 }));
  });

const fromCommand = (main: string, label: string, [first, ...args]: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const cmd = tilde((yield* Paths).home, first);
    const vars = yield* (yield* Env).vars;
    const env = { ...vars, PWD: main, BERCAIL_ROUTINE_REPO: main, BERCAIL_ROUTINE_LABEL: label };
    // In a checkout, a source that calls bercail should reach this copy, not the installed one.
    const self = `${vars.BERCAIL_ROOT}/bin/bercail`;
    if (vars.BERCAIL_ROOT && Option.isSome(yield* (yield* Which).find(self))) {
      Object.assign(env, { BERCAIL_SELF: self });
    }
    const error = (status: number) => failed(`the source command ${cmd} failed (status ${status})`);
    // As in routineQuery, give the source a real pipe: /dev/stdout cannot reopen a Node socket on Linux.
    const invoke = ["-o", "pipefail", "-c", 'exec "$@" </dev/null | cat', "source", cmd, ...args];
    const { exitCode, stdout } = yield* (yield* Proc)
      .run("bash", invoke, { cwd: main, env, stderrFd: 2, keepOutputOnSignal: true })
      .pipe(Effect.mapError(() => error(127)));
    if (exitCode !== 0) {
      return yield* error(exitCode);
    }
    const rows = [];
    for (const [i, text] of stdout.split("\n").entries()) {
      if (/\P{White_Space}/u.test(text)) {
        rows.push({ row: yield* savedJson(text, "preserve"), line: i + 1 });
      }
    }
    return rows;
  });

const readyIssues = (main: string, entry: RoutineEntry) =>
  Effect.gen(function* () {
    const label = String(entry.label);
    const argv = entry.source_command ?? null;
    const rows = isArgv(argv) ? yield* fromCommand(main, label, argv) : yield* fromBeads(main, label);
    const issues = [];
    for (const { row, line } of rows) {
      const bad = (why: string) => failed(`the ${String(entry.source)} source printed bad output: line ${line}${why}`);
      if (!isJsonObject(row)) {
        return yield* bad(" is not a JSON object");
      }
      const { id, title, priority = null } = row;
      const url = entry.source === "beads" ? null : (row.url ?? null);
      const created = (entry.source === "beads" ? row.created_at : row.created) ?? null;
      if (typeof id !== "string" || (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) && !isTrail(id))) {
        return yield* bad(" has no id that is a beads id or trail:N");
      }
      if (typeof title !== "string") {
        return yield* bad(" has no title");
      }
      if (priority !== null && typeof priority !== "number") {
        return yield* bad(": priority must be a number");
      }
      if (url !== null && typeof url !== "string") {
        return yield* bad(": url must be a string");
      }
      if (created !== null && typeof created !== "string") {
        return yield* bad(": created must be a string");
      }
      const at = created === null ? null : epoch(created);
      if (at === undefined) {
        return yield* bad(": created must be an RFC 3339 time");
      }
      const raw = literalAt(row, "priority");
      const rank = raw === undefined ? { priority } : numberAs("priority", raw);
      issues.push({ id, title, at, created, url, ...rank });
    }
    return issues;
  });

// Keep jq's decimal order, including ties with infinite, and the text the runner hashes (2e0 is P2).
const pick = String.raw`sort_by([.priority // infinite, .at // infinite, .id]) | first
  | {key: "issue:\(.id)", title: "\(.id): \(.title | gsub("\\s+"; " "))",
     detail: ([([(.priority // empty | "P\(.)"), (.created // empty | "created \(.[:10])"), .url // empty] | join(", ")),
               .asked // empty] | map(select(. != "")) | join("; ")),
     repo: $main, issue: .id}`;

export const routineIssues = (name: string) =>
  Effect.gen(function* () {
    const { entry, main, now, desks, cards } = yield* issuesContext(name);
    const issues = yield* readyIssues(main, entry);
    const handed = yield* readyHanded(main, new Set(issues.map(({ id }) => id)));
    const eligible = [];
    for (const candidate of issues) {
      const { id } = candidate;
      if (handed.has(id) || desks.some(({ issue, repo }) => issue === id && (!repo || repo === main))) {
        continue;
      }
      const previous = cards.filter(({ issue }) => issue === id);
      if (
        previous.some(({ said, at }) => said === "Skip this issue" || (said === "Not now" && at + 7 * 86_400 > now))
      ) {
        continue;
      }
      // Naming the last card changes the hash so an eligible issue can be offered again.
      const last = previous.sort((a, b) => a.at - b.at).at(-1);
      const asked = last && `asked before as ${last.token}: ${last.said} on ${iso(last.at).slice(0, 10)}`;
      eligible.push({ ...candidate, asked: asked ?? null });
    }
    if (!eligible.length) {
      return;
    }
    const stdin = new TextEncoder().encode(compact(eligible));
    const { stdout } = yield* (yield* Proc).run("jq", ["-ce", "--arg", "main", main, pick], { stdin }).pipe(
      Effect.filterOrFail(({ exitCode, stdout }) => exitCode === 0 && stdout !== ""),
      source("jq could not select a ready issue"),
    );
    yield* out(stdout);
  });

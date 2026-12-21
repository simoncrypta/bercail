// bercail shep outcomes: per recently closed beads job of a repo, what bercail's
// records say about its rework: the requests queued to its desks, its land
// results, its cards' picks, defaults and reversals, and its mistakes and Trial:
// lines. Read-only: it joins records other commands write, and writes to none.
import { loadavg } from "node:os";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { readEnv, retryBdRead } from "./bd.ts";
import { bin, git, mainOf, patience, state } from "./dispatch/host.ts";
import { records } from "./dispatch/history.ts";
import { KINDS } from "./dispatch/input.ts";
import { runner } from "./exec.ts";
import { directoryEntries, exists, readDirectory, readText } from "./files.ts";
import { at, parseJson } from "./json.ts";

class OutcomesError extends Schema.TaggedError<OutcomesError>()("OutcomesError", {
  message: Schema.String,
}) {}

// first: a desk's first prompt, which goes through the queue too; the rest are follow-ups.
// kind: why dispatch sent it (KINDS), or none before dispatch recorded one.
interface Request {
  request: string;
  desk: string;
  at: string | null;
  delivery: string;
  first: boolean;
  kind: string | null;
}
// cause: behind is a trunk that moved under a good change; ci-failed is the change's own.
interface Land {
  token: string;
  outcome: string;
  cause: "landed" | "trunk-moved" | "bad-patch" | "other";
  step: string | null;
  commit: string | null;
  why: string | null;
}
// how: what answered it; status: where it ended (a default may be withdrawn).
// choice: the pick, the default, or on a reversal the person's other choice or none.
// overruled: picked other than Shep's recommendation, or on a land card, which
// carries none, other than its first choice (Not yet).
interface Card {
  token: string;
  kind: string;
  action: string | null;
  status: string;
  how: "picked" | "defaulted" | "default-ok" | "reversed" | "withdrawn" | "pending";
  choice: string | null;
  recommended: string | null;
  overruled: boolean;
}
interface Outcome {
  issue: string;
  title: string;
  closed: string | null;
  // The job's first request: its first handoff or queued request. Only a
  // mistake recorded after it counts against the job.
  started: string | null;
  desks: Array<string>;
  requests: Array<Request>;
  // The requests that are not a first prompt: in all, by kind, and with none.
  followUps: Record<string, number>;
  lands: Array<Land>;
  cards: Array<Card>;
  mistakes: Array<{ at: string; key: string; what: string }>;
  trial: string | null;
  trialReview: string | null;
}

const str = (value: unknown) => (typeof value === "string" ? value : null);
const list = (value: unknown): Array<unknown> => (Array.isArray(value) ? value : []);
const tokenOf = (q: unknown) => `${str(at(q, "id"))}@${Number(at(q, "revision"))}`;
const unreadable = (path: string) => () => new OutcomesError({ message: `${path} is not JSON; inspect it` });

const jsonLines = (path: string) =>
  Effect.gen(function* () {
    if (!(yield* exists(path))) {
      return [];
    }
    const lines = (yield* readText(path)).split("\n").filter(Boolean);
    return yield* Effect.forEach(lines, (line) => parseJson(line).pipe(Effect.mapError(unreadable(path))));
  });

// bd export holds every issue with its comments in one call; bd show
// --include-comments takes seconds per issue. Its output outgrows dispatch's 4 MiB.
const exportRun = runner(/^(BD_|BEADS_(?!ACTOR$)|GIT_)/, readEnv, 256 * 1024 * 1024);
const issues = (repo: string) =>
  Effect.gen(function* () {
    const args = ["export", "--readonly"];
    const out = yield* exportRun(yield* bin("bd"), args, repo, patience(loadavg()[0])).pipe(
      retryBdRead(args),
      Effect.mapError((error) => new OutcomesError({ message: `bd export in ${repo}: ${error.message}` })),
    );
    return yield* Effect.forEach(out.split("\n").filter(Boolean), (line) =>
      parseJson(line).pipe(
        Effect.mapError(() => new OutcomesError({ message: "bd export gave a line that is not JSON" })),
      ),
    );
  });

// The last line of the job's comments that starts with label, without it.
const lastLine = (comments: Array<unknown>, label: RegExp) =>
  comments
    .flatMap((c) => (str(at(c, "text")) ?? "").split("\n"))
    .flatMap((line) => label.exec(line)?.[1]?.trim() || [])
    .pop() ?? null;

// The queue files dispatch wrote (src/dispatch/queue.ts), named <time or sequence>-<hash>.json.
const queued = (dir: string) =>
  Effect.gen(function* () {
    const root = join(dir, "desk-follow-ups");
    if (!(yield* exists(root))) {
      return [];
    }
    const files = [];
    for (const desk of (yield* directoryEntries(root)).filter((d) => d.type === "Directory")) {
      for (const name of (yield* readDirectory(join(root, desk.name))).filter((f) =>
        /^\d+-[0-9a-f]{64}\.json$/.test(f),
      )) {
        const path = join(root, desk.name, name);
        const value = yield* readText(path).pipe(Effect.flatMap(parseJson), Effect.mapError(unreadable(path)));
        const n = Number(name.split("-")[0]);
        files.push({ name, value, at: n > 1e12 ? new Date(n).toISOString() : null });
      }
    }
    return files.sort((a, b) => a.name.localeCompare(b.name));
  });

// The answer sources shep/pi/questions.ts writes for a card nobody picked.
const DEFAULTS = new Set(["default after timeout", "guard default at expiry"]);
const card = (q: unknown): Card => {
  const settled = str(at(at(q, "settled"), "outcome"));
  const answer = at(q, "answer");
  const choice = str(at(settled === "reversed" ? at(q, "settled") : answer, "choice"));
  const how: Card["how"] =
    settled === "reversed"
      ? "reversed"
      : settled === "ok"
        ? "default-ok"
        : answer && DEFAULTS.has(str(at(answer, "source")) ?? "")
          ? "defaulted"
          : answer
            ? "picked"
            : at(q, "status") === "withdrawn"
              ? "withdrawn"
              : "pending";
  const kind = str(at(q, "kind")) ?? "";
  const recommended = str(at(at(q, "recommendation"), "choice"));
  const expected = recommended ?? (kind === "land" ? str(list(at(q, "options"))[0]) : null);
  return {
    token: tokenOf(q),
    kind,
    action: str(at(at(q, "target"), "action")),
    status: str(at(q, "status")) ?? "",
    how,
    choice,
    recommended,
    overruled: how === "picked" && expected !== null && choice !== expected,
  };
};

const CAUSES = new Map<string, Land["cause"]>([
  ["landed", "landed"],
  ["behind", "trunk-moved"],
  ["ci-failed", "bad-patch"],
]);
const land = (q: unknown, result: unknown): Land => {
  const outcome = str(at(result, "outcome")) ?? "unknown";
  return {
    token: tokenOf(q),
    outcome,
    cause: CAUSES.get(outcome) ?? "other",
    step: str(at(result, "step")),
    commit: str(at(result, "commit")),
    why: str(at(result, "why")),
  };
};

const count = <T>(items: Array<T>, test: (item: T) => boolean) => items.filter(test).length;

// The limit most recently closed beads jobs of repo's main checkout, each with its records.
export const outcomes = (cwd: string, limit: number) =>
  Effect.gen(function* () {
    if (limit < 1) {
      return yield* new OutcomesError({ message: `--limit is a number of jobs, 1 or more, not ${limit}` });
    }
    const repo = yield* mainOf(cwd).pipe(
      Effect.mapError(() => new OutcomesError({ message: `${cwd} is not a git checkout; pass the repo with --repo` })),
    );
    // A card names its repo by the git common dir (shep/pi/question-target.ts).
    const common = yield* git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir").pipe(
      Effect.mapError((error) => new OutcomesError({ message: error.message })),
    );
    const dir = yield* state;
    const closed = (yield* issues(repo))
      .flatMap((issue) => {
        const id = str(at(issue, "id"));
        return id && at(issue, "status") === "closed" ? [{ id, issue, closed: str(at(issue, "closed_at")) }] : [];
      })
      .sort((a, b) => (b.closed ?? "").localeCompare(a.closed ?? ""))
      .slice(0, limit);
    // A handoff's checkout says its repo, as dispatch reads it; a mistake without
    // a repo matches on its issue alone.
    const handoffs = yield* records(repo).pipe(
      Effect.mapError((error) => new OutcomesError({ message: error.message })),
    );
    const mistakes = yield* jsonLines(join(dir, "shep", "mistakes.jsonl"));
    const files = yield* queued(dir);
    const ledger = join(dir, "shep", "questions.json");
    const questions = (yield* exists(ledger))
      ? list(
          at(yield* readText(ledger).pipe(Effect.flatMap(parseJson), Effect.mapError(unreadable(ledger))), "questions"),
        )
      : [];
    const jobs = closed.map(({ id, issue, closed }): Outcome => {
      // A first prompt is queued under its creation's id. An adoption retires the
      // creation it replaces, the first request its desk got, and any follow-up
      // still pending; a v1 file's retired id is a v0.17 follow-up.
      const task = at(at(issue, "metadata"), "bercail_task");
      const retired = list(at(task, "retired"));
      const queuedHere = files.filter((f) => at(f.value, "issue") === id && at(f.value, "repo") === repo);
      const seen = new Set<string>();
      const requests = queuedHere.map((f) => {
        const request = at(at(f.value, "request"), "id");
        const desk = str(at(at(f.value, "owner"), "desk")) ?? "";
        const opens = !seen.has(desk);
        seen.add(desk);
        return {
          request: typeof request === "number" ? String(request) : (str(request) ?? ""),
          desk,
          at: f.at,
          delivery: str(at(f.value, "delivery")) ?? "",
          first:
            request === at(at(task, "creation"), "id") ||
            (opens && at(f.value, "v") === 2 && retired.includes(request)),
          kind: str(at(at(f.value, "request"), "kind")),
        };
      });
      const own = questions.filter(
        (q) =>
          at(at(q, "target"), "issue") === id &&
          at(at(q, "target"), "repo") === common &&
          at(q, "status") !== "superseded",
      );
      const comments = list(at(issue, "comments"));
      const ownHandoffs = handoffs.filter((h) => h.issue === id);
      const times = [...ownHandoffs.map((h) => h.at), ...requests.map((r) => r.at)].flatMap((t) => {
        const ms = Date.parse(t ?? "");
        return Number.isNaN(ms) ? [] : [ms];
      });
      const started = times.length ? Math.min(...times) : null;
      const sent = requests.filter((r) => !r.first);
      return {
        issue: id,
        title: str(at(issue, "title")) ?? "",
        closed,
        started: started === null ? null : new Date(started).toISOString(),
        desks: [...new Set([...ownHandoffs.map((h) => h.desk), ...requests.map((r) => r.desk)])].filter(
          (d): d is string => !!d,
        ),
        requests,
        followUps: Object.fromEntries<number>([
          ["total", sent.length],
          ...[...KINDS, null].map((k): [string, number] => [k ?? "none", count(sent, (r) => r.kind === k)]),
        ]),
        lands: own.flatMap((q) => {
          const result = at(at(q, "landing"), "result");
          return result ? [land(q, result)] : [];
        }),
        cards: own.map(card),
        // A mistake filed under the job before it started is not the job's: often Shep's, which the job fixes.
        // A job with no known start has none.
        mistakes: mistakes
          .filter(
            (m) =>
              at(m, "issue") === id &&
              (at(m, "repo") ?? repo) === repo &&
              started !== null &&
              Date.parse(str(at(m, "at")) ?? "") > started,
          )
          .map((m) => ({ at: str(at(m, "at")) ?? "", key: str(at(m, "key")) ?? "", what: str(at(m, "what")) ?? "" })),
        trial: lastLine(comments, /^[\s*>-]*Trial:(.*)$/),
        trialReview: lastLine(comments, /^[\s*>-]*Trial review:(.*)$/),
      };
    });
    return { repo, jobs };
  });

// One row per job, then the totals. A follow-up dispatched before kinds were recorded counts in FOLLOW-UPS only.
export const outcomesText = ({ jobs }: { jobs: Array<Outcome> }) => {
  const head = [
    "ISSUE",
    "DESKS",
    "FOLLOW-UPS",
    ...KINDS.map((k) => k.toUpperCase()),
    "LANDS",
    "PICKED",
    "DEFAULTED",
    "REVERSED",
    "OVERRULED",
    "MISTAKES",
    "TRIAL",
  ];
  const rows = jobs.map((j) => [
    j.issue,
    String(j.desks.length),
    ...["total", ...KINDS].map((k) => String(j.followUps[k])),
    j.lands.map((l) => l.outcome).join(",") || "-",
    String(count(j.cards, (c) => c.how === "picked")),
    String(count(j.cards, (c) => c.how === "defaulted" || c.how === "default-ok")),
    String(count(j.cards, (c) => c.how === "reversed")),
    String(count(j.cards, (c) => c.overruled)),
    String(j.mistakes.length),
    j.trial ? "yes" : "-",
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (r: Array<string>) =>
    r
      .map((cell, i) => cell.padEnd(widths[i]))
      .join("  ")
      .trimEnd();
  const lands = jobs.flatMap((j) => j.lands);
  const cards = jobs.flatMap((j) => j.cards);
  const sum = (k: string) => jobs.reduce((n, j) => n + j.followUps[k], 0);
  const kinds = [...KINDS.map((k) => `${sum(k)} ${k}`), `${sum("none")} no kind`];
  const total =
    `${jobs.length} closed jobs: ${count(jobs, (j) => j.desks.length === 0)} with no desk, ` +
    `${count(jobs, (j) => j.followUps.total > 0)} with follow-ups; ` +
    `follow-ups ${kinds.join(", ")}; ` +
    `lands ${count(lands, (l) => l.cause === "landed")} landed, ${count(lands, (l) => l.cause === "trunk-moved")} trunk moved, ` +
    `${count(lands, (l) => l.cause === "bad-patch")} CI failed, ${count(lands, (l) => l.cause === "other")} other; ` +
    `${count(cards, (c) => c.overruled)} overruled; ${jobs.reduce((n, j) => n + j.mistakes.length, 0)} mistakes`;
  return [line(head), ...rows.map(line), "", total].join("\n");
};

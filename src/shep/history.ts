// `shep history`: one job's cards, desk reports, notices and landings, joined
// across its desks from the records other commands keep. Read-only: a past
// answer is shown as the ledger holds it, and nothing here can act on it.
import { basename, join } from "node:path";
import { Clock, Console, Effect } from "effect";
import { records } from "../dispatch/history.ts";
import { state } from "../dispatch/host.ts";
import { submittedDecisions } from "../dispatch/queue.ts";
import { exists, readDirectory, readText } from "../files.ts";
import { isTrail } from "../jobs/trails.ts";
import { at, parseJson } from "../json.ts";
import { commonDir } from "../reviewSource.ts";
import { checkout, locate, readComments, readJob } from "./brief.ts";
import { badUsage, cut, flat, mainOf, problem, run, stateDir, validId } from "./context.ts";
import { readQuestions } from "./ledger.ts";

const usage = "usage: bercail shep history ISSUE [--repo DIR] [--json | --all]";
// Shep's inbox deletes a notice this long after Shep read it (shep/pi/inbox.ts KEEP_MS).
const KEEP_DAYS = 30;
// The answer sources shep/pi/questions.ts writes for a card nobody picked. Only
// the first takes the person's OK or Reverse.
const DEFAULT = "default after timeout";
const GUARD_DEFAULT = "guard default at expiry";

interface Step {
  at: string;
  what: string;
}
type State = "pending" | "picked" | "defaulted" | "kept" | "reversed" | "withdrawn" | "past";

const str = (value: unknown) => (typeof value === "string" ? value : null);
const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);
const ms = (when: string | null | undefined) => Date.parse(when ?? "");
const byTime = (a: { at: string }, b: { at: string }) => ms(a.at) - ms(b.at);
const text = (value: unknown, ...path: ReadonlyArray<string>) => str(path.reduce<unknown>(at, value));
const tokenOf = (q: unknown) => `${text(q, "id")}@${Number(at(q, "revision"))}`;
const revision = (q: unknown) => Number(at(q, "revision"));
const treeOf = (q: unknown) => text(q, "answer", "stagedTree") ?? text(q, "target", "stagedTree");

const readJsonFile = (path: string) =>
  readText(path).pipe(
    Effect.flatMap(parseJson),
    Effect.catchTag("JsonError", () => problem(`${path} is not JSON; inspect it`)),
  );

// Every notice Shep still keeps, waiting or delivered. A move between the two
// folders can show one twice, so each event id counts once; cleanup can delete
// one before it is read.
const notices = (dir: string) =>
  Effect.gen(function* () {
    const found = yield* Effect.forEach(["inbox", "delivered"], (name) =>
      Effect.gen(function* () {
        const folder = join(dir, name);
        if (!(yield* exists(folder))) {
          return [];
        }
        const files = (yield* readDirectory(folder)).filter((file) => /^[\w.-]+\.json$/.test(file));
        return yield* Effect.forEach(
          files,
          (file) =>
            Effect.gen(function* () {
              const path = join(folder, file);
              return yield* readJsonFile(path).pipe(
                Effect.map((ev) => [ev]),
                Effect.catchTag("FileError", (error) =>
                  Effect.flatMap(exists(path), (there) => (there ? Effect.fail(error) : Effect.succeed([]))),
                ),
              );
            }),
          { concurrency: 32 },
        );
      }),
    );
    const seen = new Set<unknown>();
    return found
      .flat()
      .flat()
      .filter((ev) => {
        const id = at(ev, "event_id");
        return id === undefined || (!seen.has(id) && seen.add(id));
      });
  });

const stateOf = (q: unknown): State => {
  const status = text(q, "status");
  if (status === "superseded") {
    return "past";
  }
  if (status !== "answered") {
    return status === "withdrawn" ? "withdrawn" : "pending";
  }
  const settled = text(q, "settled", "outcome");
  if (settled) {
    return settled === "ok" ? "kept" : "reversed";
  }
  return [DEFAULT, GUARD_DEFAULT].includes(text(q, "answer", "source") ?? "") ? "defaulted" : "picked";
};

const short = (value: string | null) => value?.slice(0, 12) ?? "none";

// What the ledger's own records say differs between two versions, never why.
const changes = (old: unknown, now: unknown) => {
  const same = (key: string) => JSON.stringify(at(old, key)) === JSON.stringify(at(now, key));
  const target = (key: string, name: string) => {
    const [a, b] = [text(old, "target", key), text(now, "target", key)];
    return a === b ? [] : [`${name} ${short(a)} -> ${short(b)}`];
  };
  const parts = [
    ...target("stagedTree", "staged tree"),
    ...target("head", "HEAD"),
    ...target("base", "trunk"),
    ...["kind", "title", "prompt", "options", "effects", "brief", "recommendation", "advice", "reversible"].filter(
      (key) => !same(key),
    ),
  ];
  return parts.join(", ") || (same("target") ? "no change to the displayed fields" : "target");
};

const steps = (q: unknown, heard: ReadonlyArray<unknown>): Array<Step> => {
  const token = tokenOf(q);
  const ticket = text(q, "guard", "ticket");
  const rows: Array<Step> = [];
  const add = (when: unknown, what: string) => {
    const time = str(when);
    if (time) {
      rows.push({ at: time, what });
    }
  };
  // Closing one Discuss can send its last words in two notices.
  const summaries = new Set<unknown>();
  const said = (record: unknown) =>
    `${text(record, "source")}: ${text(record, "choice") === null ? "no other choice" : `"${text(record, "choice")}"`}`;
  add(at(q, "createdAt"), "asked");
  for (const p of list(at(q, "proposals"))) {
    add(at(p, "at"), `suggested "${text(p, "answer")}" (${text(p, "source")}), not an answer`);
  }
  add(at(at(q, "answer"), "at"), `answered by ${said(at(q, "answer"))}`);
  const settled = at(q, "settled");
  add(at(settled, "at"), `default ${text(settled, "outcome") === "ok" ? "kept" : "reversed"} by ${said(settled)}`);
  add(at(at(q, "withdrawal"), "at"), `withdrawn: ${text(q, "withdrawal", "reason")}`);
  add(at(at(q, "pushed"), "at"), `push claimed: ${list(at(at(q, "pushed"), "refspecs")).join(" ")}`);
  add(at(at(q, "policyTrusted"), "at"), "policy file trusted");
  add(at(at(q, "guardClaim"), "at"), "its worker claimed the Allow");
  add(at(at(q, "guardLost"), "at"), "its worker was gone before it claimed the Allow");
  const landing = at(q, "landing");
  for (const step of list(at(landing, "steps"))) {
    add(at(step, "at"), `landing: ${[text(step, "step"), text(step, "detail")].filter(Boolean).join(", ")}`);
  }
  const result = at(landing, "result");
  const ended = [text(result, "commit")?.slice(0, 12), text(result, "why")].filter(Boolean);
  add(at(result, "at"), `landing ended: ${[text(result, "outcome"), ...ended].join(", ")}`);
  for (const ev of heard) {
    if (ticket && at(ev, "event_id") === `guard:${ticket}`) {
      add(at(ev, "at"), `guard outcome: ${text(ev, "outcome")}`);
    } else if (at(ev, "kind") === "decision" && text(ev, "question", "token") === token) {
      if (text(ev, "decision", "kind") === "reask") {
        add(at(ev, "at"), `you asked for a fresh card: ${list(at(at(ev, "decision"), "reasons")).join(", ")}`);
      }
      if (str(at(ev, "summary")) && !summaries.has(at(ev, "summary"))) {
        summaries.add(at(ev, "summary"));
        add(at(ev, "at"), `Discuss ended with: ${text(ev, "summary")}`);
      }
    }
  }
  return rows.sort(byTime);
};

// A card's own time limit, while it waits. Not an event: it has not happened.
const scheduled = (q: unknown) => {
  if (stateOf(q) !== "pending") {
    return null;
  }
  const deadline = text(q, "deadline");
  if (deadline) {
    return { at: deadline, what: `default "${text(q, "recommendation", "choice")}"` };
  }
  const expires = text(q, "guard", "expires");
  return expires && { at: expires, what: at(at(q, "guard"), "defaults") ? 'default "Allow"' : "expires with no Allow" };
};

const NO_UNDO: Record<Exclude<State, "defaulted">, string> = {
  pending: "it waits for an answer",
  picked: "you picked it; Undo is only for a default",
  kept: "you said OK to the default",
  reversed: "you already reversed the default",
  withdrawn: "the card was withdrawn",
  past: "a newer revision replaced it",
};

// Dispatch only needs to know whether a checkout retired. History needs when:
// a different repo can reuse the same path, issue ID and even folder name.
const starts = (main: string) =>
  Effect.gen(function* () {
    const rows = (yield* records(main).pipe(Effect.catch((error) => problem(error.message)))).filter(
      (h) => h.ok !== false && h.agent_started !== false && h.desk && (!h.repo || h.repo === main),
    );
    const file = join(yield* state, "retired.jsonl");
    const lines = (yield* exists(file)) ? (yield* readText(file)).split("\n").filter(Boolean) : [];
    const ends = Map.groupBy(yield* Effect.forEach(lines, parseJson), (r) => text(r, "path"));
    const handoffs = rows.map((h) => {
      const times = ends.get(h.path ?? null)?.map((r) => ms(text(r, "at"))) ?? [];
      const until = Math.min(...times.filter((end) => !h.at || end > ms(h.at)));
      return { ...h, until };
    });
    return { handoffs, ends };
  });
type Starts = Effect.Success<ReturnType<typeof starts>>;
type Handoffs = Starts["handoffs"];

// A guard card names no issue. The job its worker pinned decides; else the last
// handoff before it on its worktree, or on a branch it pushes. The main checkout
// is every job's, so it proves nothing.
const guardJob = (q: unknown, main: string, handoffs: Handoffs) => {
  const facts = at(at(q, "guard"), "facts");
  const pinned = text(facts, "job");
  if (pinned) {
    return pinned;
  }
  const refs = [...list(at(facts, "refspecs")), ...list(at(facts, "deletes")).map((d) => at(d, "ref"))];
  const branches = new Set(
    refs.flatMap(
      (ref) =>
        /(?:^|:)refs\/heads\/(?:bercail-(?:land|verify)\/)?(.+?)(?:\/[0-9a-f]{40})?$/.exec(str(ref) ?? "")?.[1] ?? [],
    ),
  );
  const asked = ms(text(q, "createdAt"));
  const before = handoffs.filter((h) => h.path !== main && ms(h.at) <= asked && asked < h.until);
  const last =
    before.findLast((h) => h.path === text(q, "target", "worktree")) ??
    before.findLast((h) => branches.has(h.branch ?? ""));
  return last?.issue ?? null;
};

// One thread per question id: its revisions, oldest first.
const threadsOf = (own: ReadonlyArray<unknown>, heard: ReadonlyArray<unknown>, trees: ReadonlySet<string>) => {
  const groups = [...Map.groupBy(own, (q) => text(q, "id") ?? "")].map(([id, rows]) => ({
    id,
    rows: rows.toSorted((a, b) => revision(a) - revision(b)),
  }));
  return groups.map(({ id, rows }) => {
    const newest = rows.at(-1);
    const state = stateOf(newest);
    // QuestionStore allocates IDs in order. A newer card can predate the timeout.
    const topic = text(newest, "target", "topic");
    const later = groups.find(
      (g) => Number(g.id.slice(1)) > Number(id.slice(1)) && text(g.rows[0], "target", "topic") === topic,
    );
    const noUndo =
      state !== "defaulted"
        ? NO_UNDO[state]
        : text(newest, "answer", "source") !== DEFAULT
          ? "a guard card's default takes no Undo"
          : later
            ? `${later.id} was asked later on its topic`
            : null;
    const kept = new Set(rows.map(revision));
    const missing = Array.from({ length: revision(newest) }, (_, i) => i + 1)
      .filter((n) => !kept.has(n))
      .map((n) => `${id}@${n}`);
    // A superseded newest revision means the one that replaced it is gone.
    if (state === "past") {
      missing.push(`${id}@${revision(newest) + 1}`);
    }
    return {
      id,
      kind: text(newest, "kind"),
      topic,
      title: text(newest, "title") ?? text(newest, "prompt") ?? "",
      state,
      current: state === "past" ? null : tokenOf(newest),
      // What B7's Undo may offer. The live check at the press still decides.
      undo: noUndo === null ? { token: tokenOf(newest), choice: text(newest, "answer", "choice") } : null,
      noUndo,
      scheduled: scheduled(newest),
      later: later?.id ?? null,
      missing,
      revisions: rows.map((q, i) => {
        const pair = { old: treeOf(q), now: treeOf(newest) };
        const both = [pair.old, pair.now].every((tree) => tree !== null && trees.has(tree));
        return {
          token: tokenOf(q),
          state: stateOf(q),
          asked: text(q, "createdAt"),
          title: text(q, "title"),
          prompt: text(q, "prompt"),
          brief: text(q, "brief"),
          options: at(q, "options") ?? [],
          effects: at(q, "effects") ?? null,
          recommendation: at(q, "recommendation") ?? null,
          advice: at(q, "advice") ?? null,
          answer: at(q, "answer") ?? null,
          settled: at(q, "settled") ?? null,
          withdrawal: at(q, "withdrawal") ?? null,
          origin: at(q, "origin") ?? null,
          changed: i ? `${tokenOf(rows[i - 1])} -> ${tokenOf(q)}: ${changes(rows[i - 1], q)}` : null,
          compare:
            q === newest || state === "past"
              ? null
              : {
                  old: tokenOf(q),
                  now: tokenOf(newest),
                  trees: both ? pair : null,
                },
          trace: steps(q, heard),
        };
      }),
    };
  });
};

// The trees Git still has. A pruned one can no longer be compared.
const keptTrees = (main: string, cards: ReadonlyArray<unknown>) =>
  Effect.gen(function* () {
    const ids = [...new Set(cards.map(treeOf))].filter((id) => id !== null && /^[0-9a-f]{40,64}$/.test(id));
    if (!ids.length) {
      return new Set<string>();
    }
    const out = yield* run("git", ["cat-file", "--batch-check"], main, 5000, `${ids.join("\n")}\n`).pipe(
      Effect.catch((error) => problem(`could not look up the staged trees in ${main}: ${error.message}`)),
    );
    return new Set(out.split("\n").flatMap((line) => /^([0-9a-f]+) tree /.exec(line)?.[1] ?? []));
  });

// A desk's finish or block, a CI land notice, or null for a notice of neither.
const noticeEvent = Effect.fn(function* (ev: unknown, id: string, main: string, { handoffs, ends }: Starts) {
  const path = text(ev, "space", "checkout_path");
  const repo = text(ev, "space", "repo");
  const when = text(ev, "at") ?? text(ev, "observed_at");
  if (!when || !path || (repo && repo !== basename(main))) {
    return null;
  }
  const kind = text(ev, "kind") ?? "";
  const time = ms(when);
  const active = (h: Handoffs[number]) => h.path === path && (!h.at || ms(h.at) <= time) && time < h.until;
  if (kind === "land") {
    const bound = text(ev, "land", "delete", "dir");
    if (bound ? bound !== main : path !== main && !handoffs.some(active)) {
      return null;
    }
    const named = [text(ev, "desk", "issue"), ...list(at(at(ev, "land"), "jobs")).map((job) => text(job, "issue"))];
    const what = `CI for landing: ${text(ev, "land", "status")} at ${text(ev, "land", "head")?.slice(0, 12)}`;
    return named.includes(id) ? { key: text(ev, "event_id"), at: when, kind, desk: null, text: what } : null;
  }
  const desk = text(ev, "agent", "address");
  if (!desk || text(ev, "desk", "issue") !== id || !["finished", "blocked", "cut", "reconciliation"].includes(kind)) {
    return null;
  }
  const space = text(ev, "space", "id");
  const bg = text(ev, "agent", "role") === "shep-bg";
  if (bg && path !== main) {
    // --cwd can be anywhere in a worktree. Its Git identity today can't prove ownership before retirement.
    const inside = (root: string) => path === root || path.startsWith(`${root}/`);
    const retired = [...ends].some(
      ([root, rows]) => root && inside(root) && rows.some((r) => ms(text(r, "at")) >= time),
    );
    const recorded = handoffs.some(
      (h) => h.path && inside(h.path) && h.issue === id && ms(h.at) <= time && time < h.until,
    );
    const current = retired ? undefined : yield* mainOf(path);
    if (current ? current !== main : !recorded) {
      return null;
    }
  } else if (
    path !== main &&
    !handoffs.some((h) => active(h) && h.issue === id && h.desk === desk && (!space || !h.space || h.space === space))
  ) {
    return null;
  }
  // These reports have their own identity even on the same turn or prompt (inbox.ts: noticeable).
  if (
    kind === "cut" ||
    (kind === "blocked" && text(ev, "desk", "result", "provider_error", "completion") === "incomplete")
  ) {
    const line = kind === "cut" ? "had its turn cut" : "was blocked by a provider error";
    return { key: text(ev, "event_id"), at: when, kind, desk, text: `desk ${desk} ${line}` };
  }
  const blocked = kind === "blocked" || text(ev, "agent", "status") === "blocked";
  const which = at(at(ev, "agent"), blocked ? "block" : "turn");
  const key =
    which === null || which === undefined ? text(ev, "event_id") : JSON.stringify([desk, path, space, blocked, which]);
  const line = `desk ${desk} ${blocked ? "was blocked" : "finished"}`;
  return { key, at: when, kind, desk, text: bg ? (text(ev, "text") ?? line) : line };
});

interface Note {
  at: string;
  kind: string;
  desk: string | null;
  author: string | null | undefined;
  text: string;
  replyTo?: string;
}

const footer = /(?:^|\r?\n)Decision-Reply: (Q[1-9]\d*@[1-9]\d*) ([0-9a-f]{64})(?:\r?\n)?$/;

// A reference corroborated by the original desk's dispatch, not a claim
// about who wrote a comment or which turn produced it.
const linkReplies = (
  notes: ReadonlyArray<Note>,
  main: string,
  id: string,
  own: ReadonlyArray<unknown>,
  handoffs: Handoffs,
) =>
  Effect.gen(function* () {
    const claims = notes.flatMap((note) => {
      const match = footer.exec(note.text);
      if (!match || !note.desk || (note.author !== `desk ${note.desk}` && note.author !== `autopilot ${note.desk}`)) {
        return [];
      }
      const body = note.text.slice(0, match.index);
      return !body.trim() || /^\s*Decision-Reply:/im.test(body) ? [] : [{ note, token: match[1], payload: match[2] }];
    });
    if (!claims.length) {
      return;
    }
    const byToken = Map.groupBy(claims, (c) => c.token);
    const sent = yield* submittedDecisions(main, id, byToken.keys()).pipe(Effect.orElseSucceed(() => null));
    for (const [token, group] of byToken) {
      const { note, payload } = group[0];
      const dispatch = sent?.get(token);
      const cards = own.filter((q) => tokenOf(q) === token);
      const h = handoffs.find((row) => row.desk === note.desk);
      if (
        group.length !== 1 ||
        cards.length !== 1 ||
        dispatch?.payload !== payload ||
        !h ||
        h.deskReused ||
        h.retirementTied
      ) {
        continue;
      }
      const q = cards[0];
      const asked = ms(text(q, "createdAt"));
      // Close withdraws a default from the panel but keeps the recorded answer.
      const keptDefault = at(q, "status") === "withdrawn" && text(q, "answer", "source") === DEFAULT;
      const answered = ms(text(q, "answer", "at"));
      if (
        h.repo !== main ||
        h.issue !== id ||
        !h.session ||
        !h.path ||
        text(q, "target", "issue") !== id ||
        text(q, "target", "desk") !== h.desk ||
        text(q, "target", "session") !== h.session ||
        text(q, "target", "worktree") !== h.path ||
        (at(q, "status") !== "answered" && !keptDefault) ||
        !(ms(h.at) <= asked && asked < h.until && asked <= answered && answered < ms(note.at))
      ) {
        continue;
      }
      const { owner } = dispatch;
      if (
        text(owner, "desk") === h.desk &&
        text(owner, "session") === h.session &&
        text(owner, "cwd") === h.path &&
        text(owner, "space") === text(q, "target", "space") &&
        (!h.space || h.space === text(owner, "space"))
      ) {
        note.replyTo = token;
      }
    }
  });

const joined = (id: string, repo: string) =>
  Effect.gen(function* () {
    const { main, found } = repo ? { main: yield* checkout(repo), found: undefined } : yield* locate(id, repo);
    const { issue, comments } = yield* readJob({ id, main, found, desk: undefined });
    const notes = yield* readComments(comments).pipe(Effect.catch(() => problem(`could not read a comment on ${id}`)));
    const common = yield* commonDir(main, false);
    if (!common.ok) {
      return yield* problem(`cannot read the Git folder of ${main}`);
    }
    const history = yield* starts(main);
    const { handoffs } = history;
    const mine = handoffs.filter((h) => h.issue === id);
    const dir = yield* stateDir;
    const cards = yield* readQuestions(join(dir, "questions.json"));
    const own = cards.filter(
      (q) =>
        text(q, "target", "repo") === common.out &&
        (text(q, "target", "issue") ?? (at(q, "guard") ? guardJob(q, main, handoffs) : null)) === id,
    );
    const heard = yield* notices(dir);
    const seen = new Set<string>();
    const noticesForJob = yield* Effect.forEach(heard, (ev) => noticeEvent(ev, id, main, history));
    const reports = noticesForJob.filter((ev) => ev !== null).sort(byTime);
    const told = reports.filter(
      ({ kind, key }) => kind !== "reconciliation" && (!key || (!seen.has(key) && seen.add(key))),
    );
    const gapNotice = reports.some(({ kind, key }) => kind === "reconciliation" && (!key || !seen.has(key)));
    const started = mine.flatMap((h) =>
      h.at
        ? [{ at: h.at, kind: "desk", desk: h.desk ?? null, text: `desk ${h.desk} started`, session: h.session }]
        : [],
    );
    const beads = !isTrail(id);
    const deliveries = new Set<string>();
    const written: Array<Note> = notes
      .filter((c, i) => {
        if (!c.created_at || /^bercail (handoff|todo):/.test(c.text ?? "")) {
          return false;
        }
        const key = beads && text(comments[i], "id");
        if (!key) {
          return true;
        }
        const delivery = JSON.stringify([key, c.author, c.created_at, c.text]);
        return !deliveries.has(delivery) && deliveries.add(delivery);
      })
      .map((c) => {
        const desk = /^(?:desk|autopilot|shep-bg) (\S+)$/.exec(c.author ?? "")?.[1] ?? null;
        return {
          at: c.created_at ?? "",
          kind: desk ? "report" : "comment",
          desk,
          author: c.author,
          text: c.text ?? "",
        };
      });
    if (beads) {
      yield* linkReplies(written, main, id, own, handoffs);
    }
    const events = [...started, ...told, ...written].sort(byTime).map((ev) => {
      // The job's newest desk by then: another one means this came from a desk already replaced.
      const holder = mine.findLast((h) => ms(h.at) <= ms(ev.at))?.desk;
      const late = ev.desk && holder && holder !== ev.desk && mine.some((h) => h.desk === ev.desk) ? holder : null;
      return { ...ev, late };
    });
    const related = heard
      .filter((ev) => at(ev, "kind") === "guard" || at(ev, "kind") === "decision")
      .sort((a, b) => ms(text(a, "at")) - ms(text(b, "at")));
    const threads = threadsOf(own, related, yield* keptTrees(main, own));
    const cutoff = (yield* Clock.currentTimeMillis) - KEEP_DAYS * 24 * 3600 * 1000;
    const old =
      ms(text(issue, "created_at")) < cutoff ||
      events.some((ev) => ms(ev.at) < cutoff) ||
      own.some((q) => ms(text(q, "createdAt")) < cutoff);
    const gap = old
      ? `Desk, guard and CI notices before ${new Date(cutoff).toISOString().slice(0, 10)} may be missing: Shep deletes them ${KEEP_DAYS} days after reading them.`
      : gapNotice
        ? "Desk history is missing events. Only a later status was recorded."
        : null;
    return { repo: main, issue: id, title: flat(str(issue.title) ?? ""), gap, threads, events };
  });
type History = Effect.Success<ReturnType<typeof joined>>;

const day = (when: string) => when.slice(0, 16).replace("T", " ");

const historyText = ({ issue, title, gap, threads, events }: History, all: boolean) => {
  const line = (value: string) => (all ? flat(value) : cut(flat(value), 160));
  const rows: Array<{ at: string; lines: Array<string> }> = [];
  let hidden = 0;
  for (const ev of events) {
    if (!all && ev.kind !== "desk" && ev.kind !== "report" && ev.kind !== "comment") {
      hidden++;
      continue;
    }
    const who = "author" in ev ? `${ev.author}: ` : "";
    const late = ev.late ? ` [late: desk ${ev.late} had taken over]` : "";
    const ref = "replyTo" in ev && ev.replyTo ? ` [ref ${ev.replyTo}]` : "";
    const body = ref ? ev.text.replace(footer, "") : ev.text;
    rows.push({ at: ev.at, lines: [`${day(ev.at)}  ${who}${line(body)}${ref}${late}`] });
  }
  for (const t of threads) {
    const last = t.revisions.at(-1);
    if (!last) {
      continue;
    }
    const choice =
      text(last.settled, "outcome") === "reversed" ? at(last.settled, "choice") : at(last.answer, "choice");
    const answer = str(choice) === null ? "" : ` "${str(choice)}"`;
    const lines = [`${day(last.asked ?? "")}  ${last.token} ${t.state}${answer}: ${line(t.title)}`];
    if (last.changed) {
      lines.push(`  changed: ${last.changed}`);
    }
    if (t.scheduled) {
      lines.push(`  scheduled for ${day(t.scheduled.at)}: ${t.scheduled.what}`);
    }
    if (t.later && (all || t.state === "defaulted")) {
      lines.push(`  asked later on its topic: ${t.later}`);
    }
    if (t.missing.length) {
      lines.push(`  not in the ledger: ${t.missing.join(", ")}`);
    }
    for (const r of all ? t.revisions : []) {
      lines.push(`  ${r.token} ${r.state}`, ...r.trace.map((s) => `    ${day(s.at)}  ${line(s.what)}`));
    }
    hidden += t.revisions.reduce((n, r) => n + r.trace.length, 0);
    rows.push({ at: last.asked ?? "", lines });
  }
  const folded = !all && hidden ? [`${hidden} events folded; --all shows them`] : [];
  return [`${issue}: ${title}`, ...(gap ? [gap] : []), ...rows.sort(byTime).flatMap((r) => r.lines), ...folded].join(
    "\n",
  );
};

export const history = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    let id = "";
    let repo = "";
    let view = "";
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if ((arg === "--repo" || arg.startsWith("--repo=")) && !repo) {
        repo = arg === "--repo" ? (args[++i] ?? "") : arg.slice(7);
        if (!repo || repo.startsWith("--")) {
          return yield* badUsage(usage);
        }
      } else if ((arg === "--json" || arg === "--all") && !view) {
        view = arg;
      } else if (arg.startsWith("-") || id) {
        return yield* badUsage(usage);
      } else {
        id = arg;
      }
    }
    if (!id) {
      return yield* badUsage(usage);
    }
    yield* validId(id);
    const found = yield* joined(id, repo);
    yield* Console.log(view === "--json" ? JSON.stringify(found) : historyText(found, view === "--all"));
  });

// What waits for the person: staged changes, PRs and trail changes. The board
// and the standalone queue share the same snapshot and review budget.
import type { Schema } from "effect";
import { Clock, Effect, FileSystem, Option } from "effect";
import { descChange, mergeHeads, policyAt } from "../describe.ts";
import { git, gitOut, OptionalLocks } from "../git.ts";
import { byBytes, isJsonObject, jsonOf } from "../json.ts";
import type { Env, Proc } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { POLICY_DEFAULTS } from "../policy.ts";
import type { Desk, Records, Repo } from "./context.ts";
import { bd, bdIssue, cut, described, directory, flat, mainOf, quiet, run, short } from "./context.ts";
import { forge } from "./forge.ts";

const rows = (value: Schema.Json | undefined): ReadonlyArray<Schema.JsonObject> =>
  Array.isArray(value) ? value.filter(isJsonObject) : [];
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

// Without an answer from the window, don't guess that any worktree is stale.
const liveSpaces = Effect.gen(function* () {
  const app = (yield* variable("HERDR_APP_BIN")) ?? "herdr-app";
  const window = yield* run(app, ["ls"], undefined, 2000).pipe(Effect.flatMap(jsonOf));
  if (!isJsonObject(window) || !Array.isArray(window.spaces)) {
    return undefined;
  }
  const hc = (yield* variable("HC_BIN")) ?? "hc";
  const terms = yield* run(hc, ["ls", "--json"], undefined, 2000).pipe(
    Effect.flatMap(jsonOf),
    Effect.orElseSucceed(() => undefined),
  );
  const cwd = new Map(rows(isJsonObject(terms) ? terms.terminals : undefined).map((t) => [t.address, t.cwd]));
  const ids = new Set<Schema.Json>();
  const paths = new Set<Schema.Json | undefined>();
  for (const s of rows(window.spaces)) {
    ids.add(s.id);
    if (s.machine !== null && s.machine !== undefined) {
      continue;
    }
    paths.add(s.folder);
    for (const tab of rows(s.tabs)) {
      for (const term of rows(tab.terminals)) {
        paths.add(cwd.get(term.terminal));
      }
    }
  }
  return { ids, paths };
}).pipe(Effect.orElseSucceed(() => undefined));

interface Candidate {
  path: string;
  issue: string | null;
  title: string | null;
  desk: string | null;
  space: string | null;
}

// Merge by checkout before considering the repo: any working desk keeps the
// change off the queue. A gone handoff may supply a field a live desk lacks.
const candidates = (repos: ReadonlyArray<Repo>, desks: ReadonlyArray<Desk>, records: Records) =>
  Effect.gen(function* () {
    const titles = new Map(
      repos.flatMap((r) => (r.issues ?? []).map((i) => [`${r.path}\u001f${i.id}`, i.title] as const)),
    );
    const all = [
      ...desks.flatMap((d) =>
        !d.bg && d.cwd
          ? [{ path: d.cwd, issue: d.issue, title: d.title, desk: d.address, space: d.space, state: d.state }]
          : [],
      ),
      ...[...records.values()].flatMap((r) => (r.path ? [{ ...r, title: null, state: "gone" }] : [])),
    ];
    const groups = Map.groupBy(all, (r) => r.path);
    const result = new Map<string, Array<Candidate>>();
    for (const path of [...groups.keys()].sort(byBytes)) {
      const group = groups.get(path) ?? [];
      if (group.some((r) => r.state === "working")) {
        continue;
      }
      const main = yield* mainOf(path);
      if (!main || !repos.some((r) => r.path === main)) {
        continue;
      }
      const first = (key: keyof Omit<Candidate, "path">) => group.find((r) => r[key])?.[key] ?? null;
      const issue = first("issue");
      const title = first("title") ?? titles.get(`${main}\u001f${issue ?? ""}`) ?? null;
      const list = result.get(main) ?? [];
      list.push({ path, issue, title, desk: first("desk"), space: first("space") });
      result.set(main, list);
    }
    return result;
  });

// One list per repo. Only a successful list missing an id warrants a show:
// bd show accepts unique short ids, bd list --id accepts only complete ones.
const issues = (repo: string, ids: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const found = new Map<string, Schema.JsonObject>();
    if (!ids.length) {
      return found;
    }
    const list = yield* bd(["list", "--all", "--json", "--limit", "0", "--brief", "--id", ids.join(",")], repo).pipe(
      Effect.flatMap(jsonOf),
      Effect.orElseSucceed(() => undefined),
    );
    if (!Array.isArray(list)) {
      return found;
    }
    for (const issue of rows(list)) {
      if (typeof issue.id === "string") {
        found.set(issue.id, issue);
      }
    }
    for (const id of ids) {
      if (found.has(id)) {
        continue;
      }
      const one = yield* bdIssue(repo, id).pipe(Effect.orElseSucceed(() => undefined));
      if (one) {
        found.set(id, one);
      }
    }
    return found;
  });

interface State {
  state: "review" | "lgtm" | "unknown" | "superseded" | "stale";
  why?: string;
  by?: string | null;
}

const top = (cwd: string) => gitOut(["rev-parse", "--show-toplevel"], { cwd, quiet: true });

const stateOf = (
  row: Candidate,
  required: boolean,
  beads: boolean,
  issue: Schema.JsonObject | undefined,
  latest: string | undefined,
) =>
  Effect.gen(function* (): Effect.fn.Return<State, never, Proc | Env> {
    const waiting: State = { state: required ? "lgtm" : "review" };
    if (!row.issue) {
      return waiting;
    }
    if (!issue) {
      return { state: "unknown", why: beads ? `bd does not answer for ${row.issue}` : "the repo has no beads" };
    }
    for (const dep of rows(issue.dependencies)) {
      const type = dep.dependency_type ?? dep.type;
      if (type === "supersedes" || type === "duplicates") {
        const target = dep.depends_on_id ?? dep.id;
        const by = typeof target === "string" ? target : null;
        return {
          state: "superseded",
          by,
          why: type === "supersedes" ? `superseded by ${by}` : `a duplicate of ${by}`,
        };
      }
    }
    if (issue.status === "closed") {
      return { state: "unknown", why: "issue closed but staged changes remain; custody/outcome unproven" };
    }
    if (latest && latest !== row.path) {
      const [here, there] = yield* Effect.all([top(row.path), top(latest)]);
      if (here.ok && there.ok && there.out !== here.out) {
        return { state: "superseded", by: there.out, why: "its job moved to another worktree" };
      }
    }
    return waiting;
  });

const stagedAt = (root: string) =>
  Effect.gen(function* () {
    const index = yield* gitOut(["-C", root, "rev-parse", "--path-format=absolute", "--git-path", "index"], {
      quiet: true,
    });
    if (!index.ok) {
      return null;
    }
    const info = yield* (yield* FileSystem.FileSystem).stat(index.out).pipe(Effect.option);
    const time = Option.flatMap(info, (s) => s.mtime);
    return Option.isSome(time) ? iso(time.value.getTime()) : null;
  });

const staged = (
  repo: string,
  list: ReadonlyArray<Candidate>,
  records: Records,
  live: Effect.Success<typeof liveSpaces>,
) =>
  Effect.gen(function* () {
    const measure = [];
    const ids: Array<string> = [];
    for (const row of list) {
      const diff = yield* git(["-C", row.path, "diff", "--cached", "--quiet"], { quiet: true });
      if (diff.exitCode !== 0 && diff.exitCode !== 1) {
        return yield* Effect.fail("could not read the index");
      }
      // An empty merge still lands a commit.
      if (!diff.exitCode && !(yield* mergeHeads(row.path)).length) {
        continue;
      }
      const stale = live !== undefined && !live.ids.has(row.space ?? "") && !live.paths.has(row.path);
      if (!stale && row.issue) {
        ids.push(row.issue);
      }
      measure.push({ row, stale });
    }
    const beads = ids.length > 0 && (yield* directory(`${repo}/.beads`));
    const found = yield* issues(repo, beads ? ids : []);
    const items = [];
    for (const { row, stale } of measure) {
      const change = yield* descChange(row.path, yield* policyAt(row.path));
      // descChange reads numstat's output, not its status. Losing the files
      // that diff found is an incomplete snapshot, not an empty queue.
      if (!change.files && !(yield* mergeHeads(row.path)).length) {
        return yield* Effect.fail("could not measure the staged change");
      }
      const issue = stale ? undefined : found.get(row.issue ?? "");
      const latest = records.get(`${repo}\u001f${row.issue ?? ""}`)?.path;
      const state: State = stale
        ? { state: "stale", why: "no Herdr space" }
        : yield* stateOf(row, change.review === "required", beads, issue, latest);
      const counts = state.state !== "superseded" && state.state !== "stale";
      items.push({
        kind: "staged" as const,
        repo,
        ...row,
        title: row.title || (typeof issue?.title === "string" ? issue.title : null),
        since: yield* stagedAt(row.path),
        state: state.state,
        why: state.why ?? null,
        by: state.by ?? null,
        change,
        described: counts ? yield* described(row.path, true) : null,
        counts,
      });
    }
    return items;
  });

const summary = (path: string, lines: number, changes: number) =>
  Effect.gen(function* () {
    const policy = yield* policyAt(path);
    const budget = Number(policy.review_budget ?? POLICY_DEFAULTS.review_budget);
    return { path, lines, changes, budget, over: lines > budget };
  });

export const queue = (repos: ReadonlyArray<Repo>, desks: ReadonlyArray<Desk>, records: Records, main: string) =>
  Effect.gen(function* () {
    const live = yield* liveSpaces;
    const groups = yield* candidates(repos, desks, records);
    const [local, remote] = yield* Effect.all(
      [
        Effect.forEach(groups, ([repo, list]) => staged(repo, list, records, live), { concurrency: "unbounded" }),
        forge(repos, records),
      ],
      { concurrency: "unbounded" },
    );
    const items = [...local.flat(), ...remote.map((r) => ({ ...r, counts: true }))].sort(
      (a, b) => Number(b.counts) - Number(a.counts) || byBytes(a.since ?? "~", b.since ?? "~"),
    );
    const byRepo = Map.groupBy(items, (i) => i.repo);
    const budgets = [];
    for (const path of [...byRepo.keys()].sort(byBytes)) {
      const waiting = (byRepo.get(path) ?? []).filter((i) => i.counts);
      const lines = waiting.reduce((n, i) => n + (i.kind === "staged" ? i.change.lines : i.lines), 0);
      budgets.push(yield* summary(path, lines, waiting.length));
    }
    const repo = main ? (budgets.find((r) => r.path === main) ?? (yield* summary(main, 0, 0))) : undefined;
    return {
      schema: "bercail.queue/v1",
      at: iso(yield* Clock.currentTimeMillis),
      items,
      repos: budgets,
      ...(repo ? { repo } : null),
    };
  }).pipe(Effect.provideService(OptionalLocks, false), quiet);

type Queue = Effect.Success<ReturnType<typeof queue>>;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const line = (item: Queue["items"][number], home: string) => {
  const title = cut(flat(item.title ?? ""), 70);
  if (item.kind === "pr") {
    return `PR #${item.number}: ${title} · ${plural(item.lines, "line")} · ${item.url}`;
  }
  if (item.kind === "trail") {
    const { findings } = item;
    const counts = (["high", "medium", "low"] as const).flatMap((k) =>
      findings[k] > 0 ? [`${findings[k]} ${k}`] : [],
    );
    const open =
      findings.open === 0
        ? "no open findings"
        : plural(findings.open, "open finding") + (counts.length ? ` (${counts.join(", ")})` : "");
    return `trail ${item.trail}: ${title} · change ${item.repository}/${item.number} · ${open} · gates: ${item.gates.text} · ${item.url}`;
  }
  const { change, described: check } = item;
  const path = short(item.path, home);
  let text = item.issue ? item.issue + (item.title !== null ? `: ${title}` : "") : path;
  text += ` · ${plural(change.lines, "line")} staged in ${plural(change.files - change.left_out.files, "file")}`;
  if (change.against) {
    text += `, measured against ${change.against}, the trunk side of this merge`;
  }
  text += ` · stakes ${change.stakes}`;
  if (item.counts && change.review === "required") {
    text += ", needs the person's LGTM";
  }
  if (check) {
    text += check.ok ? " · described" : ` · describe check fails: ${cut(flat(check.why), 90)}`;
  }
  if (item.state === "unknown") {
    text += ` · state unknown: ${item.why}`;
  }
  if (item.state === "superseded") {
    text += ` · ${item.why}` + (item.by?.startsWith("/") ? ` (${short(item.by, home)})` : "");
  }
  return text + (item.issue ? ` · ${path}` : "");
};

export const queueText = (q: Queue, home: string) => {
  if (!q.items.length && !q.repo) {
    return "";
  }
  const changes = q.items.filter((i) => i.counts).length;
  const total = q.repos.reduce((n, r) => n + r.lines, 0);
  const out = [
    changes
      ? `Review queue: ${total} lines in ${plural(changes, "change")}`
      : "Review queue: nothing waits on the person.",
  ];
  for (const r of q.repos) {
    const budget = r.changes
      ? `${r.lines} of ${r.budget} lines${r.over ? ", over its review budget" : ""}`
      : "nothing waits";
    out.push(`${short(r.path, home)}: ${budget}`);
    const stale = [];
    for (const item of q.items) {
      if (item.repo !== r.path) {
        continue;
      }
      if (item.state === "stale") {
        stale.push(short(item.path, home));
      } else {
        out.push(`- ${item.counts ? "" : "not counted: "}${line(item, home)}`);
      }
    }
    if (stale.length) {
      out.push(
        `- not counted: ${plural(stale.length, "stale worktree")} with no Herdr space, cleanup candidates: ${stale.join(", ")}`,
      );
    }
  }
  if (q.repo) {
    const { path, lines, budget, over } = q.repo;
    const name = short(path, home);
    out.push(
      over
        ? `${name} is over its review budget: ${lines} lines wait on the person, the budget is ${budget}. Report it; accepted work is not held for review budget.`
        : `${name}: ${lines} of ${budget} lines wait on the person; a new desk fits its review budget.`,
    );
  }
  return out.join("\n");
};

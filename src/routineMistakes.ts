// The mistakes routine's query, run = "mistakes" (docs/routines.md#the-mistakes-routine).
// It only reads: the mistakes ledger, each known repo's beads issues, and the
// trails its entries name. It prints a finding a line for each group that grew
// since the last run with its fix missing or not holding; Shep files the issue
// (shep/SHEP.md). Its one write is routines/<name>/counts.json, each group's
// count, and never on a dry run.
//
// A source that fails fails the run, as in the rules query.
import { Cause, Console, Effect, FileSystem, Option } from "effect";
import { forTrail } from "./commands/job.ts";
import { OptionalLocks } from "./git.ts";
import { job } from "./jobs/show.ts";
import { at, byBytes, compact, isJsonObject, jsonOf } from "./json.ts";
import { fromIso } from "./land.ts";
import { writeWhole } from "./notify/inbox.ts";
import { variable } from "./platform/env.ts";
import { bare, failed, out, routineFiles, shown } from "./routineList.ts";
import { bd, directory } from "./shep/context.ts";
import { repoList } from "./shep/sources.ts";
import { againstText, count, mistakeGroups } from "./shep/store.ts";

const issuesOf = (repo: string) =>
  Effect.gen(function* () {
    const raw = yield* bd(["list", "--all", "--json", "--limit", "0", "--brief"], repo).pipe(
      Effect.mapError((error) => failed(`bd could not list the issues of ${repo} (status ${error.status ?? 1})`)),
    );
    const rows = raw.trim() === "" ? [] : yield* jsonOf(raw);
    if (!Array.isArray(rows) || !rows.every(isJsonObject) || !rows.every(({ id }) => typeof id === "string")) {
      return yield* failed(`bd listed the issues of ${repo} as something other than JSON`);
    }
    return rows.map(({ id, status, labels, closed_at }) => ({
      repo,
      id,
      status,
      labels: Array.isArray(labels) ? labels : [],
      closed_at,
    }));
  });

// A trail Entire could not show may be open, so it fails the run.
const trailOpen = (repo: string, id: string) =>
  forTrail(Option.some(repo), id).pipe(
    Effect.flatMap((main) => job(main, id)),
    Effect.timeout(20_000),
    Effect.map((trail) => trail.status !== "closed" && trail.phase !== "complete"),
    Effect.mapError((error) =>
      failed(
        `could not read ${id} in ${repo} (status ${
          Cause.isTimeoutError(error) ? "124)" : `1): bercail job: ${bare(error.message).split("\n").at(-1)}`
        }`,
      ),
    ),
  );

// An ISO time in whole seconds, as jq read it: its fraction dropped.
const seconds = (time: unknown) => (typeof time === "string" ? fromIso(time.replace(/\.[0-9]+/, "")) : undefined);

export const routineMistakes = (name: string) =>
  Effect.gen(function* () {
    const groups = (yield* mistakeGroups.pipe(
      // An ExitWith has printed its reason already.
      Effect.tapError((error) =>
        error._tag === "ExitWith" ? Effect.void : Console.error(`bercail shep: ${error.message}`),
      ),
      Effect.mapError(() => failed("the mistakes ledger could not be read (bercail shep mistake list --json)")),
    )).flatMap((group) => (group.id === null ? [] : [{ ...group, id: group.id }]));
    const named = groups.flatMap((group) => group.issues);

    // Every issue in each known repo with beads, and in each repo an entry names.
    const repos = new Set([...(yield* repoList()).map(({ path }) => path), ...named.flatMap(({ repo }) => repo ?? [])]);
    const issues: Array<Effect.Success<ReturnType<typeof issuesOf>>[number]> = [];
    for (const repo of [...repos].sort(byBytes)) {
      if (yield* directory(`${repo}/.beads`)) {
        issues.push(...(yield* issuesOf(repo)));
      }
    }
    const trails = new Set(
      named.flatMap(({ id, repo }) => (repo && id.startsWith("trail:") ? [`${id}\t${repo}`] : [])),
    );
    const openTrails = new Set<string>();
    for (const trail of [...trails].sort(byBytes)) {
      const [id, repo] = trail.split("\t");
      if (yield* trailOpen(repo, id)) {
        openTrails.add(trail);
      }
    }
    // A beads id named with no repo is looked up in every repo; a trail with no
    // repo cannot be, so it may be open.
    const open = ({ id, repo }: { readonly id: string; readonly repo?: string }) =>
      id.startsWith("trail:")
        ? !repo || openTrails.has(`${id}\t${repo}`)
        : issues.some((i) => i.id === id && (!repo || i.repo === repo) && (i.status ?? "closed") !== "closed");

    // The counts the last run saw, once the runner kept what that run found: its
    // state.json has that run's id as kept. Otherwise the counts that run started from.
    const files = yield* routineFiles();
    const dir = `${files.dir}/${name}`;
    const fs = yield* FileSystem.FileSystem;
    const was = yield* fs.readFileString(`${dir}/counts.json`).pipe(
      Effect.flatMap(jsonOf),
      Effect.orElseSucceed(() => undefined),
    );
    const state = yield* files.state(name);
    if (state === undefined) {
      yield* Console.error(`error: routine ${name}: ${files.unreadable(name)}`);
      return yield* failed(`could not read the runner's state of ${name}`);
    }
    const kept = shown(state.merged.kept ?? "");
    const before = at(was, kept !== "" && at(was, "run") === kept ? "counts" : "before") ?? {};

    const found: Array<string> = [];
    for (const { id, name: title, against, count: times, keys, issues: entryIssues } of groups) {
      const label = `mistake:${id}`;
      const fixes = issues.filter((issue) => issue.labels.includes(label));
      if (
        times <= Number(at(before, id) ?? 0) ||
        !fixes.every((fix) => fix.status === "closed") ||
        entryIssues.some(open)
      ) {
        continue;
      }
      const head = `${id} ${title} has happened ${count(times, "time")}, counts against ${againstText(against ?? "")}`;
      const detail = keys.map((key) => `${key.key} ${count(key.count, "time")}`).join(", ");
      if (fixes.length === 0) {
        if (times >= 2) {
          found.push(`${compact({ key: label, title: `${head}, and has no open issue`, detail })}\n`);
        }
        continue;
      }
      const closed = (fix: (typeof fixes)[number]) => seconds(fix.closed_at) ?? 0;
      const fix = fixes.reduce((last, next) => (closed(next) >= closed(last) ? next : last));
      let after = 0;
      for (const entry of keys.flatMap((key) => key.entries)) {
        const seen = seconds(entry.at);
        if (seen === undefined) {
          return yield* failed(`the mistakes ledger has an entry of ${id} at ${shown(entry.at)}, which is no time`);
        }
        after += Number(seen > closed(fix));
      }
      if (after > 0) {
        const since = `${count(after, "time")} since its fix ${shown(fix.id)} closed on ${shown(fix.closed_at).slice(0, 10)}`;
        found.push(`${compact({ key: label, title: `${head}: ${since}`, detail, repo: fix.repo, issue: fix.id })}\n`);
      }
    }

    if ((yield* variable("BERCAIL_ROUTINE_DRY_RUN")) !== "1") {
      const counts = Object.fromEntries(groups.map(({ id, count }) => [id, count] as const));
      const run = (yield* variable("BERCAIL_ROUTINE_RUN")) ?? "";
      yield* fs.makeDirectory(dir, { recursive: true }).pipe(
        Effect.andThen(writeWhole(dir, "counts.json.", `${dir}/counts.json`, `${compact({ run, counts, before })}\n`)),
        Effect.mapError(() => failed(`could not write ${dir}/counts.json`)),
      );
    }
    yield* out(found.join(""));
  }).pipe(Effect.provideService(OptionalLocks, false));

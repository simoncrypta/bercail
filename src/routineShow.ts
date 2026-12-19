// bercail routine show NAME [--run ID] (lib/routine.sh's routine_show, before
// the port): a routine's state and its last ten runs, or one run and what it
// found. It reads what src/routineList.ts reads. routine run in Bash still
// says a run and prints findings with its own _routine_said and
// _routine_print_findings: tests/routine_show.test.ts holds them together.
import { Effect, Option } from "effect";
import type { Schema } from "effect";
import { isJsonObject } from "./json.ts";
import { UserConfig } from "./platform/config.ts";
import { routineEntries } from "./routines.ts";
import { bare, failed, out, routineFiles, schedule, shown, values } from "./routineList.ts";

// lib/routine.sh's ROUTINE_KEEP_OUTPUTS: the emitted runs whose findings are kept.
const KEEP_OUTPUTS = 10;

// jq's .KEY: null on null, the field (or null) on an object, an error on anything else.
const field = (file: string, value: Schema.Json | undefined, key: string) =>
  value === null || value === undefined
    ? Effect.succeed(null)
    : isJsonObject(value)
      ? Effect.succeed(value[key] ?? null)
      : Effect.fail(failed(`cannot read ${file}`));

const truthy = (value: unknown) => value !== null && value !== undefined && value !== false;

// _routine_said: what a run's line says happened.
export const said = (file: string, run: Schema.Json) =>
  Effect.gen(function* () {
    const counts = yield* field(file, run, "counts");
    const count = (key: string) => Effect.map(field(file, counts, key), shown);
    const outcome = yield* field(file, run, "outcome");
    if (outcome === "emitted") {
      return `emitted, ${yield* count("found")} found (${yield* count("new")} new, ${yield* count("changed")} changed)`;
    }
    if (outcome === "failed") {
      return `failed: ${shown(yield* field(file, run, "error"))}`;
    }
    const reason = yield* field(file, run, "reason");
    if (reason === "quiet") {
      return `skipped (quiet), ${yield* count("found")} found, nothing new or changed`;
    }
    const detail = yield* field(file, run, "detail");
    // jq's ": " + .detail takes text alone.
    if (truthy(detail) && typeof detail !== "string") {
      return yield* failed(`cannot read ${file}`);
    }
    return `skipped (${shown(reason)})${typeof detail === "string" ? `: ${detail}` : ""}`;
  }).pipe(Effect.map(bare));

// _routine_print_findings: a finding's status, key and title, then its
// detail, repo and issue when it has them.
export const findingLines = (file: string, finding: Schema.Json) =>
  Effect.gen(function* () {
    const status = yield* field(file, finding, "status");
    if (status !== null && typeof status !== "string") {
      return yield* failed(`cannot read ${file}`);
    }
    const column = Array.from(`${status ?? ""}        `)
      .slice(0, 8)
      .join("");
    const lines = [
      `  ${column} ${shown(yield* field(file, finding, "key"))}  ${shown(yield* field(file, finding, "title"))}`,
    ];
    const where = [yield* field(file, finding, "repo"), yield* field(file, finding, "issue")].filter(
      (part) => part !== null,
    );
    const more = [
      yield* field(file, finding, "detail"),
      where.length > 0 ? `(${where.map(shown).join(", ")})` : null,
    ].filter((part) => part !== null);
    if (more.length > 0) {
      lines.push(`           ${more.map(shown).join(" ")}`);
    }
    return lines.map((line) => `${line}\n`).join("");
  });

export const routineShow = (name: string, run: string) =>
  Effect.gen(function* () {
    const user = yield* UserConfig;
    const files = yield* routineFiles();
    const entry = routineEntries(Option.getOrElse(user.records, () => [])).find((e) => e.name === name);
    if (entry === undefined) {
      return yield* failed(
        `no routine ${name} in ${user.file}; declare [routine.${name}] with command or run, and at or every (docs/routines.md)`,
      );
    }
    const runs = `${files.dir}/${name}/runs.jsonl`;
    if (run === "") {
      const read = yield* files.state(name);
      if (read === undefined) {
        return yield* failed(`routine ${name}: ${files.unreadable(name)}`);
      }
      const { paused, failures, next_due } = read.merged;
      yield* out(
        `${name}: ${schedule(entry)}, ${bare(`${truthy(paused) ? "paused" : "active"}, ${shown(failures)} failures in a row${truthy(next_due) ? "" : ", never run"}`)}\n`,
      );
      const runsText = yield* files.text(runs);
      if (runsText === undefined) {
        return;
      }
      // tail -n 10: the last ten lines, newest first.
      const last = runsText.replace(/\n$/, "").split("\n").slice(-10).join("\n");
      for (const line of (yield* values(runs, last)).reverse()) {
        yield* out(`  ${bare(shown(yield* field(runs, line, "id")))}  ${yield* said(runs, line)}\n`);
      }
      return;
    }
    if (!/^[0-9]{8}T[0-9]{6}Z-[0-9]+$/.test(run)) {
      return yield* failed(`no run ${run}; bercail routine show ${name} lists the last runs`);
    }
    const output = `${files.dir}/${name}/outputs/${run}.jsonl`;
    const runsText = yield* files.text(runs);
    let line: Schema.Json | undefined;
    for (const value of runsText === undefined ? [] : yield* values(runs, runsText)) {
      if ((yield* field(runs, value, "id")) === run) {
        line = value;
      }
    }
    const found = yield* files.text(output);
    if (line === undefined && found === undefined) {
      return yield* failed(`no run ${run} in ${name}'s last runs; bercail routine show ${name} lists them`);
    }
    yield* out(
      `run ${run}: ${line === undefined ? "emitted (its line is no longer kept)" : yield* said(runs, line)}\n`,
    );
    if (found !== undefined) {
      for (const finding of yield* values(output, found)) {
        yield* out(yield* findingLines(output, finding));
      }
    } else if ((yield* field(runs, line ?? null, "outcome")) === "emitted") {
      yield* out(`  (what it found is no longer kept: only the last ${KEEP_OUTPUTS} emitted runs' findings are)\n`);
    }
  });

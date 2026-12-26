import { Effect, Schema } from "effect";
import { OptionalLocks } from "./git.ts";
import { byBytes, compact, jsonOf, loose, nullable } from "./json.ts";
import { variable } from "./platform/env.ts";
import { failed, out } from "./routineList.ts";
import { epoch, LEDGER, readyCards, readyHanded, readyQueue, readyRepo, source } from "./routineReady.ts";
import { now as wallClock, validEntry } from "./routineRun.ts";
import { bd, run } from "./shep/context.ts";

const SHOWN = 10;

// Use the host's local time (GNU or BSD date). Node ignores POSIX TZ rules.
const local = (seconds: number) =>
  run("date", ["-d", `@${seconds}`, "+%F %H"], undefined, 2000).pipe(
    Effect.catch(() => run("date", ["-r", String(seconds), "+%F %H"], undefined, 2000)),
    Effect.filterOrFail((stamp) => /^\d{4}-\d\d-\d\d (?:[01]\d|2[0-3])$/.test(stamp)),
    source("cannot read the clock"),
  );

const Issues = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    title: Schema.String,
    status: Schema.String,
    priority: nullable(Schema.Finite),
    issue_type: nullable(Schema.String),
    created_at: loose(Schema.String),
    metadata: nullable(Schema.Record(Schema.String, Schema.Unknown)),
  }),
);
const PLAN = /^\p{White_Space}*plan(?![\p{Alphabetic}\p{M}\p{Nd}\p{Pc}])/iu;
const count = (n: number, thing: string) => `${n} ${thing}${n === 1 ? "" : "s"}`;

export const routineNight = (name: string) =>
  Effect.gen(function* () {
    const { entry, file } = yield* validEntry(name);
    if (typeof entry.hours !== "string") {
      return yield* failed(`[routine.${name}] in ${file} does not run night`);
    }
    const [from, until] = entry.hours === "all" ? [0, 24] : entry.hours.split("-").map(Number);
    const now = yield* wallClock;
    const [today, hh] = (yield* local(now)).split(" ");
    const hour = Number(hh);
    if (from < until ? hour < from || hour >= until : hour < from && hour >= until) {
      return;
    }
    // Aim for yesterday's noon so an overnight clock change can't shift the key.
    const night = hour >= from ? today : (yield* local(now - (hour + 12) * 3600)).slice(0, 10);
    const { main, common, live, room } = yield* readyRepo(name, entry, file);
    const over = yield* readyQueue(main, entry);

    const held = new Set<string>();
    for (const { issue, kind, status, topic, answer } of yield* readyCards(common)) {
      const said = kind === "planning" && topic.startsWith("routine:") && status === "answered" ? answer : undefined;
      if (status === "pending" || said?.choice === "Skip this issue") {
        held.add(issue);
      } else if (said?.choice === "Not now") {
        const at = yield* Effect.fromNullishOr(epoch(said.at)).pipe(source(LEDGER));
        if (at + 7 * 86_400 > now) {
          held.add(issue);
        }
      }
    }

    const listed = yield* bd(["ready", "--json", "--limit", "0", "--brief"], main).pipe(
      source(`bd could not list the ready issues of ${main} (bd ready --json)`),
    );
    const ready = yield* jsonOf(listed).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Issues)),
      source(`bd listed the ready issues of ${main} as something other than a JSON array of issues`),
    );
    const handed = yield* readyHanded(main, new Set(ready.map(({ id }) => id)));
    // Epics and plans are the person's to split.
    const issues = ready
      .filter(
        ({ id, title, status, issue_type, metadata }) =>
          status === "open" &&
          (metadata?.bercail_task ?? null) === null &&
          issue_type !== "epic" &&
          !PLAN.test(title) &&
          !live.some(({ issue, repo }) => issue === id && (repo === main || repo === "")) &&
          !handed.has(id) &&
          !held.has(id),
      )
      .map((i) => ({ ...i, rank: i.priority ?? Infinity, at: epoch(i.created_at ?? "") ?? Infinity }))
      .sort((a, b) => a.rank - b.rank || a.at - b.at || byBytes(a.id, b.id));
    if (issues.length === 0) {
      return;
    }
    const shown = issues.slice(0, SHOWN);
    const names = shown.map(({ id, title, priority }) => {
      const label = typeof priority === "number" ? `P${priority}` : "no priority";
      return `${id} (${label}): ${title.replaceAll(/\p{White_Space}+/gu, " ")}`;
    });
    const rest = issues.length > SHOWN ? [`and ${issues.length - SHOWN} more`] : [];
    const warning = over ? ["the review queue is over its budget"] : [];
    const detail = [...names, ...rest, ...warning].join("; ");
    const title = `${count(issues.length, "ready issue")} at ${hh}:00, room for ${count(room.desks, "desk")} (${room.by})`;
    // Only the runner needs the comparison inputs. Keep the public query as it was.
    const finding = { key: `night:${night}`, title, detail, repo: main };
    const working = live.some((desk) => !desk.bg && desk.repo === main && desk.state === "working");
    const offer = { ids: shown.map(({ id }) => id), working };
    yield* out(`${compact((yield* variable("BERCAIL_ROUTINE_RUN")) ? { ...finding, offer } : finding)}\n`);
  }).pipe(Effect.provideService(OptionalLocks, false));

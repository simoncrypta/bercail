// bercail routine list [--json] (src/routineList.ts), compiled, in this process
// with a fixed clock and a private state dir; and its next-due time held to the
// scheduler's own in lib/routine.sh, which still runs in Bash.
// tests/routine.bats drives the same command through bin/bercail.
import { spawnSync } from "node:child_process";
import { expect, vi } from "@effect/vitest";
import { Effect } from "effect";
import { pretty, savedJson } from "../src/json.ts";
import { nextDue } from "../src/routineList.ts";
import { ROOT, USAGE, config, home, posixEffect, posixOnly, put, routine, tools } from "./routine_fixture.ts";

const list = (now: string, ...words: Array<string>) => routine(now, "list", ...words);

// lib/routine.sh's _routine_next_due for each ENTRY FROM line, in zone TZ.
const bashNextDue = (tz: string, rows: ReadonlyArray<readonly [object, number]>) =>
  spawnSync(
    "bash",
    [
      "-c",
      'source "$0/lib/routine.sh"; while IFS=$\'\\t\' read -r e f; do _routine_next_due "$e" "$f"; echo; done',
      ROOT,
    ],
    {
      input: rows.map(([entry, from]) => `${JSON.stringify(entry)}\t${from}\n`).join(""),
      env: { PATH: tools, HOME: home.dir, TZ: tz },
      encoding: "utf8",
    },
  );

posixOnly(
  "next due is the scheduler's: every, at and a weekday, across clock changes and Lord Howe's half hour",
  () => {
    const entries = [
      { at: null, every: "30m" },
      { at: null, every: "2h" },
      { at: null, every: "1d" },
      { at: "07:30", every: null },
      { at: "02:30", every: null },
      { at: "01:30", every: null },
      { at: "00:00", every: null },
      { at: "23:59", every: null },
      { at: "Mon 08:00", every: null },
      { at: "Sun 02:15", every: null },
    ];
    // Around the 2026 clock changes in each zone, and an ordinary day.
    const froms = [
      "2026-03-08T06:00:00Z",
      "2026-03-08T07:30:00Z",
      "2026-11-01T05:00:00Z",
      "2026-11-01T06:30:00Z",
      "2026-10-03T14:00:00Z",
      "2026-10-03T15:45:00Z",
      "2026-04-04T14:00:00Z",
      "2026-12-19T12:00:00Z",
    ].map((at) => Date.parse(at) / 1000);
    const rows = entries.flatMap((entry) => froms.map((from) => [entry, from] as const));
    for (const tz of ["America/Toronto", "Australia/Lord_Howe", "UTC"]) {
      const ran = bashNextDue(tz, rows);
      expect(ran.stderr, tz).toBe("");
      vi.stubEnv("TZ", tz);
      expect(
        rows.map(([entry, from]) => String(nextDue(entry, from))),
        tz,
      ).toEqual(ran.stdout.trimEnd().split("\n"));
    }
  },
);

posixOnly("pretty writes what jq writes: two spaces a level, empty lists and objects, DEL and 1.0 as written", () =>
  Effect.gen(function* () {
    const text = '{"a":[],"b":{},"c":[1.0,-0,{"d":"\u007f é \\u0001"}],"e":{"f":[[]]},"g":null}';
    const value = yield* savedJson(text);
    const jq = spawnSync("jq", ["."], { input: text, env: { PATH: tools }, encoding: "utf8" });
    expect(`${pretty(value)}\n`).toBe(jq.stdout);
  }).pipe(Effect.runSync),
);

posixEffect("text: each routine's schedule, next due, last outcome and pause in columns padded as printf pads", () =>
  Effect.gen(function* () {
    vi.stubEnv("TZ", "UTC");
    config(
      '[routine.daily]\ncommand = ["q"]\nat = "07:30"\n\n[routine."é"]\ncommand = ["q"]\nevery = "2h"\n\n' +
        '[routine.weekly]\nrun = "mistakes"\nat = "Mon 08:00"\n\n[routine.broken]\nevery = "30s"\n',
    );
    put("daily/state.json", '{"next_due":1797670800,"failures":2,"paused":true}\n');
    put("daily/runs.jsonl", '{"id":"1","outcome":"skipped","reason":"été"}\n');
    put("weekly/runs.jsonl", '{"id":"1","outcome":"emitted"}\n{"id":"2","outcome":"failed"}');
    const ran = yield* list("2026-12-19T12:00:00Z");
    expect(ran).toEqual({
      status: 0,
      stderr: "",
      stdout:
        "daily   at 07:30      next 2026-12-19 09:00  skipped (été)    paused\n" +
        "é      invalid: a name is letters, digits, - and _, at most 64 of them\n" +
        "weekly  at Mon 08:00  next 2026-12-21 08:00  failed             active\n" +
        "broken  invalid: no run or command; every must be <n>m, <n>h or <n>d, at least 1m, not 30s\n",
    });
  }),
);

posixEffect("text: no routines says where to declare one; a state it cannot read stops it, naming the file", () =>
  Effect.gen(function* () {
    expect((yield* list("2026-12-19T12:00:00Z")).stdout).toBe(
      `No routines. Declare one as [routine.<name>] in ${home.dir}/.config/bercail/config.toml (docs/routines.md).\n`,
    );
    config('[routine.a]\ncommand = ["q"]\nevery = "1h"\n\n[routine.b]\ncommand = ["q"]\nevery = "1h"\n');
    put("b/state.json", "[]\n");
    const ran = yield* list("2026-12-19T12:00:00Z");
    expect(ran.status).toBe(1);
    expect(ran.stdout).toMatch(/^a +every 1h +next 2026-12-19 12:00 +never run +active\n$/);
    expect(ran.stderr).toBe(
      `error: routine b: cannot read ${home.state}/b/state.json; fix it, or move it aside to start the routine over\n`,
    );
  }),
);

posixEffect(
  "json: the document jq printed, with the loop's last tick and a never-run routine due now or at its slot",
  () =>
    Effect.gen(function* () {
      config('[routine.often]\ncommand = ["q"]\nevery = "4h"\n\n[routine.daily]\ncommand = ["q"]\nat = "07:30"\n');
      put("tick.json", '{"at":1797670000}\n');
      const ran = yield* list("2026-12-19T12:00:00Z", "--json");
      const row = (name: string, every: string | null, at: string | null, schedule: string, next: string) => ({
        name,
        run: null,
        command: ["q"],
        at,
        every,
        errors: [],
        schedule,
        state_error: null,
        paused: false,
        failures: 0,
        running: false,
        next_due: next,
        last: null,
        found: null,
      });
      const doc = {
        at: "2026-12-19T12:00:00Z",
        loop: { running: false, last_tick: "2026-12-19T08:46:40Z" },
        routines: [
          row("often", "4h", null, "every 4h", "2026-12-19T12:00:00Z"),
          row("daily", null, "07:30", "at 07:30", "2026-12-20T07:30:00Z"),
        ],
      };
      expect(ran).toEqual({ status: 0, stderr: "", stdout: `${JSON.stringify(doc, null, 2)}\n` });
    }),
);

posixEffect("json: a state.json it cannot read, or a next_due that is no time, is that routine's state_error", () =>
  Effect.gen(function* () {
    config('[routine.a]\ncommand = ["q"]\nevery = "1h"\n\n[routine.b]\ncommand = ["q"]\nevery = "1h"\n');
    put("a/state.json", '{"next_due":"soon"}\n');
    put("b/state.json", '{"x":1}\n{"y":2}\n');
    const ran = yield* list("2026-12-19T12:00:00Z", "--json");
    expect(ran.status).toBe(0);
    const errors = (JSON.parse(ran.stdout) as { routines: Array<{ state_error: string; next_due: null }> }).routines;
    expect(errors.map((r) => [r.state_error, r.next_due])).toEqual(
      ["a", "b"].map((name) => [
        `cannot read ${home.state}/${name}/state.json; fix it, or move it aside to start the routine over`,
        null,
      ]),
    );
  }),
);

posixEffect(
  "json: a tick that is no whole number shows none; a state from before outputs finds them by id; outputs that is no list fails",
  () =>
    Effect.gen(function* () {
      config('[routine.a]\ncommand = ["q"]\nevery = "1h"\n');
      put("tick.json", '{"at":1.5}\n');
      put("a/state.json", '{"next_due":1797670800}\n');
      put("a/outputs/20261218T000000Z-1.jsonl", '{"key":"old","status":"same"}\n');
      put("a/outputs/20261218T120000Z-2.jsonl", '{"key":"k","status":"new"}\n{"key":"j","status":"changed"}\n');
      const doc = JSON.parse((yield* list("2026-12-19T12:00:00Z", "--json")).stdout) as {
        loop: { last_tick: unknown };
        routines: Array<{ found: unknown }>;
      };
      expect(doc.loop.last_tick).toBeNull();
      expect(doc.routines[0]?.found).toEqual({
        run: "20261218T120000Z-2",
        end: null,
        findings: [
          { key: "k", status: "new" },
          { key: "j", status: "changed" },
        ],
        counts: { found: 2, new: 1, changed: 1 },
      });
      put("a/state.json", '{"outputs":{"0":"20261218T120000Z-2"}}\n');
      expect(yield* list("2026-12-19T12:00:00Z", "--json")).toEqual({
        status: 1,
        stdout: "",
        stderr: `error: cannot read ${home.state}/a/state.json: outputs is no list\n`,
      });
    }),
);

posixEffect("json: a last run line or a findings file it cannot read fails the list, naming the file", () =>
  Effect.gen(function* () {
    config('[routine.a]\ncommand = ["q"]\nevery = "1h"\n');
    put("a/runs.jsonl", '{"id":"1"}\nnot json\n');
    expect(yield* list("2026-12-19T12:00:00Z", "--json")).toEqual({
      status: 1,
      stdout: "",
      stderr: `error: cannot read the last line of ${home.state}/a/runs.jsonl\n`,
    });
    put("a/runs.jsonl", '{"id":"1"}\n');
    put("a/state.json", '{"outputs":["1"]}\n');
    put("a/outputs/1.jsonl", '{"key":"k"}\n{"key":\n');
    expect(yield* list("2026-12-19T12:00:00Z", "--json")).toEqual({
      status: 1,
      stdout: "",
      stderr: `error: cannot read ${home.state}/a/outputs/1.jsonl\n`,
    });
  }),
);

posixEffect("list takes no word but --json: anything else is bash's usage error", () =>
  Effect.gen(function* () {
    for (const words of [["--json", "--json"], ["--yaml"], ["a"]]) {
      expect(yield* list("2026-12-19T12:00:00Z", ...words), words.join(" ")).toEqual({
        status: 2,
        stdout: "",
        stderr: USAGE,
      });
    }
  }),
);

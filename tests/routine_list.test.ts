// bercail routine list [--json] (src/routineList.ts), compiled, in this process
// with a fixed clock and a private state dir. Tick and list share nextDue.
// tests/routine.bats drives the same command through bin/bercail.
import { spawnSync } from "node:child_process";
import { expect, vi } from "@effect/vitest";
import { Effect } from "effect";
import { pretty, savedJson } from "../src/json.ts";
import { holdFlock } from "../src/platform/flock.ts";
import { nextDue } from "../src/routineList.ts";
import { USAGE, config, home, posixEffect, posixOnly, put, routine, tools } from "./routine_fixture.ts";

const list = (now: string, ...words: Array<string>) => routine(now, "list", ...words);
const board = () => routine("2026-12-19T12:00:00Z", "board");
const loopStatus = () => routine("2026-12-19T12:00:00Z", "loop-status");
const stopped = (last: string) => ({
  status: 1,
  stderr: "",
  stdout: `routine loop: not running (${last}); the desk mod starts it while Herdr is open, or run bercail routine start\n`,
});

posixEffect("loop status: stopped with no heartbeat or an unreadable one", () =>
  Effect.gen(function* () {
    expect(yield* loopStatus()).toEqual(stopped("never ticked"));
    for (const tick of ["not json", "{}", '{"at":false}', '{"at":"soon"}']) {
      put("tick.json", tick);
      expect(yield* loopStatus(), tick).toEqual(stopped("never ticked"));
    }
  }),
);

posixEffect("loop status: a held lock means running, and the local last tick survives a stop", () =>
  Effect.gen(function* () {
    vi.stubEnv("TZ", "Asia/Kolkata");
    put("tick.json", '{"at":1765000000}\n');
    const running = yield* Effect.scoped(
      holdFlock(`${tools}/flock`, `${home.state}/.loop.lock`).pipe(Effect.andThen(loopStatus())),
    );
    expect(running).toEqual({ status: 0, stderr: "", stdout: "routine loop: running, last tick 2025-12-06 11:16\n" });
    expect(yield* loopStatus()).toEqual(stopped("last tick 2025-12-06 11:16"));
  }),
);

posixEffect("board: no warnings for an empty config, invalid entries or healthy routines", () =>
  Effect.gen(function* () {
    const quiet = { status: 0, stderr: "", stdout: "" };
    expect(yield* board()).toEqual(quiet);
    config(
      '[routine.bad]\nevery = "1h"\n[routine.new]\nrun = "deps"\nevery = "1h"\n[routine.ok]\nrun = "rules"\nat = "12:30"\n',
    );
    put("bad/state.json", '{"paused":true}\n');
    put("ok/state.json", '{"paused":false,"failures":0}\n');
    expect(yield* board()).toEqual(quiet);
  }),
);

posixEffect("board: one line in config order, with the right remedy for each pause, failure or unreadable state", () =>
  Effect.gen(function* () {
    config(
      ["z", "bad", "a", "manual", "two"].map((name) => `[routine.${name}]\ncommand = ["q"]\nevery = "1h"\n`).join(""),
    );
    put("z/state.json", '{"paused":true,"failures":3}\n');
    put("bad/state.json", "not json\n");
    put("a/state.json", '{"paused":null,"failures":1,"next_due":"soon"}\n');
    put("a/runs.jsonl", "not json\n");
    put("a/outputs/1.jsonl", "not json\n");
    put("manual/state.json", '{"paused":0}\n');
    put("two/state.json", '{"failures":"2"}\n');
    expect(yield* board()).toEqual({
      status: 0,
      stderr: "",
      stdout:
        "Routines: z is paused after 3 failures in a row (bercail routine resume z once it is fixed); " +
        "bad's state cannot be read (bercail routine show bad); " +
        "a failed 1 time in a row (bercail routine show a); " +
        "manual is paused (bercail routine resume manual); " +
        "two failed 2 times in a row (bercail routine show two)\n",
    });
  }),
);

posixEffect("board: keep the spelling of integer counts without treating expressions as counts", () =>
  Effect.gen(function* () {
    config(["one", "two", "paused", "bad"].map((name) => `[routine.${name}]\nrun = "rules"\nevery = "1h"\n`).join(""));
    put("one/state.json", '{"failures":"001"}\n');
    put("two/state.json", '{"failures":"02"}\n');
    put("paused/state.json", '{"paused":true,"failures":"+2"}\n');
    put("bad/state.json", '{"failures":"1+2"}\n');
    expect(yield* board()).toEqual({
      status: 0,
      stderr: "",
      stdout:
        "Routines: one failed 001 time in a row (bercail routine show one); " +
        "two failed 02 times in a row (bercail routine show two); " +
        "paused is paused after +2 failures in a row (bercail routine resume paused once it is fixed); " +
        "bad's state cannot be read (bercail routine show bad)\n",
    });
  }),
);

// Minutes to the next local slot from each instant below, recorded from
// _routine_next_due before its removal. Includes missing and repeated times.
const minutes = {
  "America/Toronto": {
    "07:30": [330, 240, 450, 360, 1290, 1185, 1290, 30],
    "02:30": [90, 1380, 150, 60, 990, 885, 990, 1170],
    "01:30": [30, 1320, 30, 1440, 930, 825, 930, 1110],
    "00:00": [1320, 1230, 1440, 1350, 840, 735, 840, 1020],
    "23:59": [1319, 1229, 1439, 1349, 839, 734, 839, 1019],
    "Mon 08:00": [1800, 1710, 1920, 1830, 2760, 2655, 2760, 2940],
    "Sun 02:15": [75, 10005, 135, 45, 975, 870, 975, 1155],
  },
  "Australia/Lord_Howe": {
    "07:30": [870, 780, 930, 840, 390, 285, 420, 510],
    "02:30": [570, 480, 630, 540, 90, 1425, 120, 210],
    "01:30": [510, 420, 570, 480, 60, 1365, 30, 150],
    "00:00": [420, 330, 480, 390, 1380, 1275, 1410, 60],
    "23:59": [419, 329, 479, 389, 1379, 1274, 1409, 59],
    "Mon 08:00": [900, 810, 960, 870, 1860, 1755, 1890, 1980],
    "Sun 02:15": [9195, 9105, 9255, 9165, 105, 10050, 105, 195],
  },
  UTC: {
    "07:30": [90, 1440, 150, 60, 1050, 945, 1050, 1170],
    "02:30": [1230, 1140, 1290, 1200, 750, 645, 750, 870],
    "01:30": [1170, 1080, 1230, 1140, 690, 585, 690, 810],
    "00:00": [1080, 990, 1140, 1050, 600, 495, 600, 720],
    "23:59": [1079, 989, 1139, 1049, 599, 494, 599, 719],
    "Mon 08:00": [1560, 1470, 1620, 1530, 2520, 2415, 2520, 2640],
    "Sun 02:15": [9855, 9765, 9915, 9825, 735, 630, 735, 855],
  },
};

posixOnly("next due: every, at and a weekday, across clock changes and Lord Howe's half hour", () => {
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
  for (const [tz, slots] of Object.entries(minutes)) {
    vi.stubEnv("TZ", tz);
    for (const [at, expected] of Object.entries(slots)) {
      expect(
        froms.map((from) => (nextDue({ at, every: null }, from) - from) / 60),
        `${tz} ${at}`,
      ).toEqual(expected);
    }
    for (const from of [1000, ...froms]) {
      for (const [every, seconds] of Object.entries({ "30m": 1800, "2h": 7200, "1d": 86400 })) {
        expect(nextDue({ at: null, every }, from)).toBe(from + seconds);
      }
    }
  }
});

posixOnly("at chooses the next local slot strictly after the start, including the named weekday", () => {
  const due = (at: string, from: string) => new Date(nextDue({ at, every: null }, Date.parse(from) / 1000) * 1000);
  vi.stubEnv("TZ", "America/Toronto");
  expect(due("07:30", "2026-10-31T12:00")).toEqual(new Date("2026-11-01T07:30"));
  expect(due("07:30", "2026-10-31T03:00")).toEqual(new Date("2026-10-31T07:30"));
  for (const from of ["2026-11-24T12:00", "2026-11-30T07:59"]) {
    expect(due("Mon 08:00", from)).toEqual(new Date("2026-11-30T08:00"));
  }
  expect(due("Mon 08:00", "2026-11-30T08:00")).toEqual(new Date("2026-12-07T08:00"));
  expect(due("Mon 08:00", "2026-10-27T12:00")).toEqual(new Date("2026-11-02T08:00"));
  vi.stubEnv("TZ", "Australia/Lord_Howe");
  expect(due("07:30", "2026-10-03T12:00")).toEqual(new Date("2026-10-04T07:30"));
});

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

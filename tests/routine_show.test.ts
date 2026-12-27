// bercail routine show NAME [--run ID] (src/routineShow.ts), compiled, in this
// process; and what it says of a run and prints of a finding, which routine
// run prints too, as lib/routine.sh's _routine_said and _routine_print_findings
// printed them before the port.
// tests/routine_run.test.ts drives the same command through bin/bercail.
import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { savedJson } from "../src/json.ts";
import { findingLines, said } from "../src/routineShow.ts";
import { USAGE, config, home, posixEffect, put, routine } from "./routine_fixture.ts";

const show = (...words: Array<string>) => routine("2026-12-19T12:00:00Z", "show", ...words);

const runs = [
  '{"id":"1","outcome":"emitted","counts":{"found":3,"new":2,"changed":1}}',
  '{"id":"2","outcome":"emitted","counts":null}',
  '{"id":"3","outcome":"failed","error":"exit 3: no such file"}',
  '{"id":"4","outcome":"failed"}',
  '{"id":"5","outcome":"skipped","reason":"quiet","counts":{"found":4,"new":0,"changed":0}}',
  '{"id":"6","outcome":"skipped","reason":"done","detail":"its run is done"}',
  '{"id":"7","outcome":"skipped","reason":"early","detail":false}',
  '{"id":"8","outcome":"skipped","reason":null}',
  '{"id":"9","outcome":"skipped","reason":"tried\\n\\n"}',
];
const findings = [
  '{"key":"a","title":"A","detail":null,"repo":null,"issue":null,"status":"new"}',
  '{"key":"b","title":"B é","detail":"why","repo":"~/r","issue":7,"status":"changed"}',
  '{"key":"c","title":"C","detail":"only detail","repo":null,"issue":"x-1","status":"élongated-status"}',
  '{"key":"d","title":"D","status":null}',
  '{"key":"e","title":"E","repo":"~/e","status":"same"}',
];

posixEffect(
  "a run's line and a finding read as lib/routine.sh's _routine_said and _routine_print_findings had them",
  () =>
    Effect.gen(function* () {
      const ours = yield* Effect.forEach(runs, (line) =>
        Effect.flatMap(savedJson(line), (value) => said("runs.jsonl", value ?? null)),
      );
      expect(ours).toEqual([
        "emitted, 3 found (2 new, 1 changed)",
        "emitted, null found (null new, null changed)",
        "failed: exit 3: no such file",
        "failed: null",
        "skipped (quiet), 4 found, nothing new or changed",
        "skipped (done): its run is done",
        "skipped (early)",
        "skipped (null)",
        "skipped (tried\n\n)",
      ]);
      const lines = yield* Effect.forEach(findings, (line) =>
        Effect.flatMap(savedJson(line), (value) => findingLines("f.jsonl", value ?? null)),
      );
      expect(lines.join("")).toBe(
        [
          "  new      a  A",
          "  changed  b  B é",
          "           why (~/r, 7)",
          "  élongate c  C",
          "           only detail (x-1)",
          "           d  D",
          "  same     e  E",
          "           (~/e)",
          "",
        ].join("\n"),
      );
    }),
);

posixEffect("show: the routine's state, then its last ten runs newest first; a routine that never ran has none", () =>
  Effect.gen(function* () {
    config('[routine.check]\ncommand = ["q"]\nevery = "4h"\n\n[routine.fresh]\nrun = "mistakes"\nat = "Mon 08:00"\n');
    put("check/state.json", '{"next_due":0,"failures":3,"paused":true}\n');
    const lines = Array.from({ length: 11 }, (_, i) => `{"id":"r${i}","outcome":"skipped","reason":"r${i}"}`);
    put("check/runs.jsonl", `${lines.slice(0, 9).join("\n")}\n\n${lines.slice(9).join("\n")}\n`);
    expect(yield* show("check")).toEqual({
      status: 0,
      stderr: "",
      stdout: `check: every 4h, paused, 3 failures in a row\n${[10, 9, 8, 7, 6, 5, 4, 3, 2]
        .map((i) => `  r${i}  skipped (r${i})\n`)
        .join("")}`,
    });
    expect(yield* show("fresh")).toEqual({
      status: 0,
      stderr: "",
      stdout: "fresh: at Mon 08:00, active, 0 failures in a row, never run\n",
    });
  }),
);

posixEffect("show --run: its line and findings; once its line or its findings are gone, it says so", () =>
  Effect.gen(function* () {
    config('[routine.check]\ncommand = ["q"]\nevery = "4h"\n');
    const id = (n: number) => `20261219T1${n}0000Z-${n}`;
    put(
      "check/runs.jsonl",
      [
        `{"id":"${id(1)}","outcome":"emitted","counts":{"found":2,"new":1,"changed":1}}`,
        `{"id":"${id(3)}","outcome":"emitted","counts":{"found":1,"new":1,"changed":0}}`,
        `{"id":"${id(4)}","outcome":"failed","error":"boom"}`,
        "",
      ].join("\n"),
    );
    put(`check/outputs/${id(1)}.jsonl`, `${findings[1]}\n${findings[3]}\n`);
    put(`check/outputs/${id(2)}.jsonl`, `${findings[0]}\n`);
    expect((yield* show("check", "--run", id(1))).stdout).toBe(
      `run ${id(1)}: emitted, 2 found (1 new, 1 changed)\n  changed  b  B é\n           why (~/r, 7)\n           d  D\n`,
    );
    expect((yield* show("check", "--run", id(2))).stdout).toBe(
      `run ${id(2)}: emitted (its line is no longer kept)\n  new      a  A\n`,
    );
    expect((yield* show("check", "--run", id(3))).stdout).toBe(
      `run ${id(3)}: emitted, 1 found (1 new, 0 changed)\n  (what it found is no longer kept: only the last 10 emitted runs' findings are)\n`,
    );
    expect((yield* show("check", "--run", id(4))).stdout).toBe(`run ${id(4)}: failed: boom\n`);
  }),
);

posixEffect("show refuses a routine, a run or a run id it does not know, and words it does not take", () =>
  Effect.gen(function* () {
    config('[routine.check]\ncommand = ["q"]\nevery = "4h"\n');
    const file = `${home.dir}/.config/bercail/config.toml`;
    const failed = (message: string) => ({ status: 1, stdout: "", stderr: `error: ${message}\n` });
    expect(yield* show("nope")).toEqual(
      failed(
        `no routine nope in ${file}; declare [routine.nope] with command or run, and at or every (docs/routines.md)`,
      ),
    );
    expect(yield* show("check", "--run", "20261219T999999Z-9")).toEqual(
      failed("no run 20261219T999999Z-9 in check's last runs; bercail routine show check lists them"),
    );
    expect(yield* show("check", "--run", "bad")).toEqual(
      failed("no run bad; bercail routine show check lists the last runs"),
    );
    for (const words of [[], ["check", "--run"], ["check", "--json", "x"], ["check", "--run", "x", "y"]]) {
      expect(yield* show(...words), words.join(" ")).toEqual({ status: 2, stdout: "", stderr: USAGE });
    }
  }),
);

posixEffect("show stops at a state or a runs line it cannot read, naming the file", () =>
  Effect.gen(function* () {
    config('[routine.check]\ncommand = ["q"]\nevery = "4h"\n');
    put("check/runs.jsonl", '{"id":"1","outcome":"failed"}\nnot json\n');
    expect(yield* show("check")).toEqual({
      status: 1,
      stdout: "check: every 4h, active, 0 failures in a row, never run\n",
      stderr: `error: cannot read ${home.state}/check/runs.jsonl\n`,
    });
    put("check/state.json", "[]\n");
    expect((yield* show("check")).stderr).toBe(
      `error: routine check: cannot read ${home.state}/check/state.json; fix it, or move it aside to start the routine over\n`,
    );
  }),
);

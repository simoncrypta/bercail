// bercail routine pause, resume and ask (src/routineWrite.ts), compiled, in
// this process: state.json written whole under the Bash runner's state.lock,
// and the person's request as one event in Shep's inbox.
// tests/routine_run.test.ts drives the same commands through bin/bercail.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { USAGE, config, home, posixEffect, put, routine, routineIn, tools } from "./routine_fixture.ts";

const now = "2026-12-19T12:00:00Z";
const checkOnly = '[routine.check]\ncommand = ["q"]\nevery = "4h"\n';
const stateOf = (name: string) => readFileSync(join(home.state, name, "state.json"), "utf8");
const inbox = () => join(home.dir, "state/bercail/shep/inbox");
const failed = (message: string) => ({ status: 1, stdout: "", stderr: `error: ${message}\n` });

posixEffect("pause writes state.json whole, keeping what it does not set; resume clears the failures in a row", () =>
  Effect.gen(function* () {
    config(`${checkOnly}\n[routine.fresh]\nrun = "mistakes"\nat = "Mon 08:00"\n`);
    put("check/state.json", '{"next_due":1797670800,"failures":3,"paused":false,"outbox":[{"a":1.0}],"x":"kept"}\n');
    put("check/outputs/20261218T000000Z-1.jsonl", "");
    expect(yield* routine(now, "pause", "check")).toEqual({ status: 0, stdout: "check: paused\n", stderr: "" });
    expect(stateOf("check")).toBe(
      '{"next_due":1797670800,"failures":3,"paused":true,"sent":{},"outbox":[{"a":1.0}],"outputs":["20261218T000000Z-1"],"x":"kept"}\n',
    );
    expect(yield* routine(now, "resume", "check")).toEqual({ status: 0, stdout: "check: resumed\n", stderr: "" });
    expect(JSON.parse(stateOf("check"))).toMatchObject({ paused: false, failures: 0, x: "kept" });
    expect(readdirSync(join(home.state, "check")).sort(), "no temp file left").toEqual([
      "outputs",
      "state.json",
      "state.lock",
    ]);
    expect((yield* routine(now, "pause", "fresh")).stdout).toBe("fresh: paused\n");
    expect(stateOf("fresh")).toBe('{"next_due":null,"failures":0,"paused":true,"sent":{},"outbox":[],"outputs":[]}\n');
  }),
);

posixEffect("pause waits for the state.lock a Bash run holds, then writes", () =>
  Effect.gen(function* () {
    config(checkOnly);
    mkdirSync(join(home.state, "check"), { recursive: true });
    const lock = join(home.state, "check/state.lock");
    const holder = spawn(join(tools, "flock"), [lock, join(tools, "bash"), "-c", ': >"$0.held"; sleep 1.5', lock]);
    for (let i = 0; i < 100 && !existsSync(`${lock}.held`); i++) {
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 50)));
    }
    const t0 = Date.now();
    const ran = yield* routine(now, "pause", "check");
    const waited = Date.now() - t0;
    holder.kill();
    expect(ran).toEqual({ status: 0, stdout: "check: paused\n", stderr: "" });
    expect(waited, "it waited for the holder").toBeGreaterThan(500);
    expect(JSON.parse(stateOf("check")).paused).toBe(true);
  }),
);

posixEffect("pause refuses a routine it does not know and a state it cannot read, and writes nothing", () =>
  Effect.gen(function* () {
    config(checkOnly);
    const file = `${home.dir}/.config/bercail/config.toml`;
    expect(yield* routine(now, "pause", "nope")).toEqual(
      failed(
        `no routine nope in ${file}; declare [routine.nope] with command or run, and at or every (docs/routines.md)`,
      ),
    );
    put("check/state.json", "[]\n");
    expect(yield* routine(now, "resume", "check")).toEqual(
      failed(
        `routine check: cannot read ${home.state}/check/state.json; fix it, or move it aside to start the routine over`,
      ),
    );
    expect(stateOf("check")).toBe("[]\n");
    for (const [verb, words] of [
      ["pause", []],
      ["resume", ["check", "x"]],
      ["ask", []],
      ["ask", ["check", "a", "b"]],
    ] as const) {
      expect(yield* routine(now, verb, ...words), `${verb} ${words.join(" ")}`).toEqual({
        status: 2,
        stdout: "",
        stderr: USAGE,
      });
    }
  }),
);

posixEffect("ask puts one private event in Shep's inbox, the request trimmed as bash trims [[:space:]]", () =>
  Effect.gen(function* () {
    config(checkOnly);
    mkdirSync(inbox(), { recursive: true });
    const asked = ['  　run it at 08:00 "now" \n\t', "  keep the nbsp"];
    const trimmed = spawnSync(
      join(tools, "bash"),
      [
        "-c",
        'for t; do t="${t#"${t%%[![:space:]]*}"}"; printf "%s\\0" "${t%"${t##*[![:space:]]}"}"; done',
        "_",
        ...asked,
      ],
      { env: { LC_ALL: "C.UTF-8" }, encoding: "utf8" },
    ).stdout.split("\0");
    for (const [i, text] of asked.entries()) {
      expect(yield* routine(now, "ask", "check", text)).toEqual({
        status: 0,
        stdout: "check: your request is in Shep's inbox\n",
        stderr: "",
      });
      const [name = ""] = readdirSync(inbox()).sort().reverse();
      const id = `routine-ask:check:20261219T120000Z-${process.pid}`;
      expect(name).toBe(`${id.replaceAll(":", "_")}.json`);
      expect(statSync(join(inbox(), name)).mode & 0o777).toBe(0o600);
      expect(readFileSync(join(inbox(), name), "utf8")).toBe(
        `${JSON.stringify({ source: "bercail", schema: "bercail.routine_ask/v1", kind: "routine_ask", sink: "shep", at: "2026-12-19T12:00:00Z", event_id: id, routine: "check", text: trimmed[i] })}\n`,
      );
      expect(readdirSync(inbox())).toHaveLength(1);
      spawnSync("rm", ["-f", join(inbox(), name)]);
    }
    expect((yield* routineIn(now, "  from stdin\n", "ask", "check")).status).toBe(0);
    expect(JSON.parse(readFileSync(join(inbox(), readdirSync(inbox())[0] ?? ""), "utf8")).text).toBe("from stdin");
  }),
);

posixEffect("ask refuses an empty or long request, a name Shep's inbox cannot take, and no inbox yet", () =>
  Effect.gen(function* () {
    config(`${checkOnly}\n[routine."é-bad"]\ncommand = ["q"]\nevery = "2h"\n`);
    const file = `${home.dir}/.config/bercail/config.toml`;
    const shep = join(home.dir, "state/bercail/shep");
    expect(yield* routine(now, "ask", "check", "hi")).toEqual(
      failed(`no Shep inbox in ${shep} yet; start Shep once (bercail shep), then ask again`),
    );
    mkdirSync(inbox(), { recursive: true });
    expect(yield* routine(now, "ask", "check", " \n ")).toEqual(
      failed("say what should change on check: its schedule, what it runs, pause or resume"),
    );
    expect(yield* routine(now, "ask", "check", "é".repeat(501))).toEqual(
      failed("a request is at most 500 characters; this one has 501"),
    );
    expect(yield* routine(now, "ask", "é-bad", "hi")).toEqual(
      failed(
        `routine "é-bad": a name is letters, digits, - and _, at most 64 of them, so Shep's inbox cannot take it; rename [routine.é-bad] in ${file}`,
      ),
    );
    expect(readdirSync(inbox())).toEqual([]);
    expect((yield* routine(now, "ask", "check", "é".repeat(500))).status).toBe(0);
  }),
);

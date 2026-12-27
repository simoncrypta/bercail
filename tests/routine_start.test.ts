// bercail routine start and restart (src/routineLoop.ts), compiled, in this
// process, on a stand-in hc and a private HOME: never the real loop.
// tests/routine_loop.test.ts drives start through bin/bercail.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, vi } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { config, home, posixEffect, routine } from "./routine_fixture.ts";

const COMMAND =
  'command -v bercail >/dev/null || PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"; exec bercail routine loop';
const STARTED = "the routine loop runs as hc terminal bercail-routines\n";
const live = (address: string, state = "live") => ({ address, name: "bercail-routines", state });
const file = (name: string) => join(home.dir, name);
const terminals = (...all: ReadonlyArray<object>) => writeFileSync(file("ls.json"), JSON.stringify({ terminals: all }));
const calls = () => (existsSync(file("calls")) ? readFileSync(file("calls"), "utf8").trim().split("\n") : []);
const ran = () => calls().filter((call) => /^(run|kill) /.test(call));
const run = (flags = "") =>
  `run --bg --no-parent --no-notify --rm ${flags}--name bercail-routines --label bercail.role=routines bash -lc ${COMMAND}`;

// hc logs its argv. After a kill, ls lists the loop as many times more as the
// file "lasts" says. A call exits with the status in <verb>.exit.
beforeEach(() => {
  writeFileSync(
    file("hc"),
    `#!/bin/sh
cd '${home.dir}' || exit 9
echo "$*" >>calls
case "$1" in
  ls)
    if [ -e killed ]; then
      n=$(cat lasts 2>/dev/null || echo 0)
      [ "$n" -gt 0 ] || { echo '{"terminals":[]}'; exit 0; }
      echo $((n - 1)) >lasts
    fi
    cat ls.json ;;
  server | machine) cat core.json ;;
  run) echo "from hc run"; echo "\${BERCAIL_ROOT-unset}" >root ;;
  kill) touch killed ;;
esac
exit "$(cat "$1.exit" 2>/dev/null || echo 0)"
`,
    { mode: 0o755 },
  );
  vi.stubEnv("HC_BIN", file("hc"));
  vi.stubEnv("BERCAIL_ROOT", "/this/bercail");
  terminals();
  writeFileSync(file("core.json"), '{"version":"0.1.23"}');
});

const start = () => routine("2026-12-25T12:00:00Z", "start");
// The clock moves whenever the restart waits on it.
const restart = () =>
  Effect.raceFirst(
    routine("2026-12-25T12:00:00Z", "restart"),
    TestClock.adjust("200 millis").pipe(
      Effect.andThen(Effect.promise(() => new Promise((next) => setImmediate(next)))),
      Effect.forever,
    ),
  );

posixEffect("start: no --keep on a core whose version cannot be told", () =>
  Effect.gen(function* () {
    const onBox = '[herdr]\nbackend = "box"\n';
    const machine = (fields: object) => JSON.stringify({ machines: [{ name: "box", state: "connected", ...fields }] });
    const cases: ReadonlyArray<[backend: string, said: string, exit: string]> = [
      ["", "", "0"],
      ["", "not json", "0"],
      ["", "{}", "0"],
      ["", '{"version":"0.1.23-dev"}', "0"],
      ["", '{"version":"0.1.23"}', "1"],
      [onBox, "{}", "0"],
      [onBox, machine({}), "0"],
      [onBox, machine({ version: "0.1.23", state: "lost" }), "0"],
      [onBox, machine({ version: "0.1.23", name: "other" }), "0"],
      [onBox, machine({ version: "0.1.23" }), "1"],
    ];
    for (const [backend, said, exit] of cases) {
      config(backend);
      writeFileSync(file("calls"), "");
      writeFileSync(file("core.json"), said);
      writeFileSync(file(backend ? "machine.exit" : "server.exit"), exit);
      expect(yield* start(), said).toEqual({ status: 0, stderr: "", stdout: STARTED });
      expect(ran(), said).toEqual([run(backend ? "--on box " : "")]);
    }
  }),
);

posixEffect("start: only a live loop on the machine it runs on counts, and then none is started", () =>
  Effect.gen(function* () {
    const cases: ReadonlyArray<[backend: string, loop: object, starts: boolean]> = [
      ["", live("t9"), false],
      ["", live("box/t9"), true],
      ["", live("t9", "exited"), true],
      ["", { ...live("t9"), name: "bercail-notify" }, true],
      ["box", live("box/t9"), false],
      ["box", live("t9"), true],
      ["box", live("boxer/t9"), true],
    ];
    writeFileSync(file("core.json"), "{}");
    for (const [backend, loop, starts] of cases) {
      const what = `${backend || "here"}: ${JSON.stringify(loop)}`;
      config(backend && `[herdr]\nbackend = "${backend}"\n`);
      writeFileSync(file("calls"), "");
      terminals({ address: "t1", state: "live" }, loop);
      expect(yield* start(), what).toEqual({ status: 0, stderr: "", stdout: STARTED });
      expect(ran(), what).toEqual(starts ? [run(backend ? "--on box " : "")] : []);
    }
  }),
);

posixEffect("start: hc's own exit status when it cannot run the loop, and 127 with no hc", () =>
  Effect.gen(function* () {
    writeFileSync(file("run.exit"), "3");
    expect(yield* start()).toEqual({ status: 3, stderr: "", stdout: "" });
    expect(readFileSync(file("root"), "utf8"), "the loop must not get this bercail's own root").toBe("unset\n");
    vi.stubEnv("HC_BIN", file("absent"));
    expect(yield* start()).toEqual({
      status: 127,
      stderr: `error: ${file("absent")}: command not found\n`,
      stdout: "",
    });
  }),
);

posixEffect("restart: waits for the old loop to end before it starts the new one", () =>
  Effect.gen(function* () {
    terminals(live("t9"));
    writeFileSync(file("lasts"), "3");
    expect(yield* restart()).toEqual({
      status: 0,
      stderr: "",
      stdout: "restarted the routine loop (hc terminal bercail-routines)\n",
    });
    const all = calls();
    const [kill, started] = [all.indexOf("kill t9"), all.indexOf(run("--keep "))];
    expect(ran()).toEqual(["kill t9", run("--keep ")]);
    expect(all.slice(kill, started).filter((call) => call === "ls --json").length).toBeGreaterThan(3);
  }),
);

posixEffect("restart: a loop that will not end, or a new one hc cannot run, is said with what to do", () =>
  Effect.gen(function* () {
    const failed = {
      status: 0,
      stderr: "could not restart the routine loop; run: hc kill box/t9, then bercail routine start\n",
      stdout: "",
    };
    config('[herdr]\nbackend = "box"\n');
    terminals(live("box/t9"));
    writeFileSync(file("kill.exit"), "1");
    writeFileSync(file("lasts"), "1000");
    expect(yield* restart()).toEqual(failed);
    expect(ran(), "a second loop beside the live one").toEqual(["kill box/t9"]);
    // One look before the kill, 25 waits of 200 ms, one look after them.
    expect(calls().filter((call) => call === "ls --json").length).toBe(27);
    writeFileSync(file("lasts"), "1");
    writeFileSync(file("run.exit"), "3");
    expect(yield* restart()).toEqual(failed);
    expect(ran()).toEqual(["kill box/t9", "kill box/t9", run("--on box ")]);
  }),
);

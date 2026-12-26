// Which live Pi processes run older bercail code than is installed. Pi loads its
// -e extensions, and the files they import, once at start: bercail update
// replaces the files, not the code in memory (bercail-wslq). The deploy leaves a
// file whose content is the same in place (copy_file, prune_for_deploy), so a Pi
// may run older code when a file it loaded is not older than its start. That is
// a hint, not proof: a change and a change back count too. Linux only: the
// processes come from /proc (BERCAIL_PROC_DIR in tests).
import { Console, Effect, FileSystem, Option } from "effect";
import { readDirectory, readText } from "../files.ts";
import { at, byBytes, jsonOf } from "../json.ts";
import { Host, Paths } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { run, state } from "./context.ts";

interface StalePi {
  readonly pid: number;
  readonly ppid: number;
  // HC_TERMINAL_ID, or "".
  readonly terminal: string;
  // Epoch seconds.
  readonly started: number;
  readonly changed: ReadonlyArray<string>;
}

// A process can exit between two reads: what is gone reads as empty.
const textOf = (path: string) => readText(path).pipe(Effect.orElseSucceed(() => ""));
const infoOf = (path: string) =>
  FileSystem.FileSystem.use((fs) => fs.stat(path)).pipe(Effect.orElseSucceed(() => undefined));
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

// Pi is the pi command, or node running it; the bash wrappers that start Pi
// (bercail-desk-agent, scratch run) carry the same argv and are not Pi.
const isPi = ([program = "", script = ""]: ReadonlyArray<string>) =>
  nameOf(program) === "pi" || (nameOf(program).startsWith("node") && nameOf(script) === "pi");

const extensionsOf = (argv: ReadonlyArray<string>) =>
  argv.flatMap((arg, i) =>
    arg === "-e" || arg === "--extension"
      ? [argv[i + 1] ?? ""]
      : arg.startsWith("--extension=")
        ? [arg.slice("--extension=".length)]
        : [],
  );

// FILES and what they import from their own folder ("./x.ts") that changed in or
// after the second STARTED: the times are whole seconds. A file that is gone has
// changed. The time is that of the file Pi reads: a symlink's target.
const changedSince = (files: ReadonlyArray<string>, started: number) =>
  Effect.gen(function* () {
    const loaded = new Set(files);
    const changed: Array<string> = [];
    // The set grows as it is walked.
    for (const file of loaded) {
      const info = yield* infoOf(file);
      const mtime = info?.type === "File" ? Option.getOrUndefined(info.mtime) : undefined;
      if (mtime === undefined || Math.floor(mtime.getTime() / 1000) >= started) {
        changed.push(file);
      }
      if (info?.type === "File") {
        for (const [, name] of (yield* textOf(file)).matchAll(/from "\.\/([^"\n]+)"/g)) {
          loaded.add(`${file.slice(0, file.lastIndexOf("/"))}/${name}`);
        }
      }
    }
    return changed;
  });

const staleAt = (proc: string, pid: string, btime: number) =>
  Effect.gen(function* () {
    const dir = `${proc}/${pid}`;
    const share = `${(yield* Paths).data}/`;
    const argv = (yield* textOf(`${dir}/cmdline`)).replace(/\0$/, "").split("\0");
    const files = isPi(argv) ? extensionsOf(argv).filter((file) => file.startsWith(share)) : [];
    if (files.length === 0 || Option.getOrUndefined((yield* infoOf(dir))?.uid ?? Option.none()) !== (yield* Host).uid) {
      return [];
    }
    // The fields after the command, whose name may hold spaces and parentheses:
    // the state is field 3, the parent 4 and the start 22, in ticks since boot,
    // 100 a second on every Linux that bercail runs on.
    const stat = yield* textOf(`${dir}/stat`);
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (stat === "") {
      return [];
    }
    const started = btime + Math.floor(Number(fields[19]) / 100);
    const changed = yield* changedSince(files, started);
    const environ = changed.length > 0 ? (yield* textOf(`${dir}/environ`)).split("\0") : [];
    const terminal = environ.find((entry) => entry.startsWith("HC_TERMINAL_ID="))?.slice("HC_TERMINAL_ID=".length);
    const row: StalePi = { pid: Number(pid), ppid: Number(fields[1]), terminal: terminal ?? "", started, changed };
    return changed.length > 0 ? [row] : [];
  });

// Pi in an explore session (an agent the person opened on a main checkout), by its
// record: theirs to restart, so it is on no list.
const explores = ({ terminal }: StalePi) =>
  Effect.gen(function* () {
    const record = terminal
      ? yield* jsonOf(yield* textOf(`${yield* state}/desk-sessions/${terminal}.json`))
      : undefined;
    return at(record, "explore") === true;
  });

// The live Pi processes whose loaded bercail code changed since they started.
export const stalePis = Effect.gen(function* () {
  const proc = (yield* variable("BERCAIL_PROC_DIR")) ?? "/proc";
  const btime = /^btime (\d+)$/m.exec(yield* textOf(`${proc}/stat`))?.[1];
  if (btime === undefined) {
    return [];
  }
  const pids = (yield* readDirectory(proc)).filter((name) => /^\d+$/.test(name)).sort(byBytes);
  const rows = yield* Effect.forEach(pids, (pid) => staleAt(proc, pid, Number(btime)), { concurrency: 8 });
  return yield* Effect.filter(rows.flat(), (row) => Effect.map(explores(row), (explore) => !explore));
});

const field = (value: unknown, key: string) => {
  const got = at(value, key);
  return typeof got === "string" ? got : undefined;
};

// How to restart PI, from what hc says of its terminal, if it answered. A Pi
// counts as a terminal's own when it is the terminal's process or its child
// (Shep's Pi under bercail shep run); any other only inherited its env.
const restart = ({ pid, ppid, terminal }: StalePi, detail: unknown) => {
  const label = (key: string) => field(at(detail, "labels"), `bercail.${key}`);
  const owner = at(detail, "pid");
  if (owner !== pid && owner !== ppid) {
    return `pid ${pid}${terminal ? ` (started from ${terminal})` : ""}: quit it and start it again`;
  }
  const name = field(detail, "name") ?? terminal;
  const issue = label("issue");
  if (label("role") === "shep") {
    return `Shep (${terminal}): quit the Shep terminal, then Start Shep; it continues its session`;
  }
  if (label("shep") === "bg") {
    return `background Shep ${name} (${terminal}): let it report, then start a new one if ${issue ?? "its job"} still needs it: bercail shep bg --issue ${issue ?? "ID"} --cwd ${field(detail, "cwd") ?? "DIR"}`;
  }
  if (label("role") === "agent") {
    const job = issue === undefined ? "" : ` (${issue}: ${label("issue_title") ?? ""})`;
    const state = field(at(detail, "status"), "state") ?? "in an unknown state";
    return `desk ${terminal}${job} is ${state}; bercail desk restart ${terminal} restarts it once it is idle`;
  }
  return `${label("role") ?? "terminal"} ${name} (${terminal}): let it finish, then start it again`;
};

// guard.ts, or for .../mdream/index.ts, mdream.
const shown = (file: string) => file.split("/").at(file.endsWith("/index.ts") ? -2 : -1) ?? file;

// For bercail update: each live Pi that may run code older than what is
// installed, and how to restart it. Nothing when there is none.
export const staleReport = Effect.gen(function* () {
  const stale = yield* stalePis;
  if (stale.length === 0) {
    return;
  }
  yield* Console.log("\nPi that may still run bercail code older than what is installed (restart each to load it):");
  const hc = (yield* variable("HC_BIN")) ?? "hc";
  let answers = true;
  for (const pi of stale) {
    let detail: unknown;
    if (pi.terminal && answers) {
      const asked = yield* run(hc, ["get", pi.terminal, "--json"], undefined, 3000).pipe(Effect.result);
      if (asked._tag === "Success") {
        detail = yield* jsonOf(asked.success);
      } else {
        // A Herdr core that does not answer names no terminal; it must not hold up the update.
        answers = asked.failure.status !== 124;
      }
    }
    const files = [...new Set(pi.changed.map(shown))].sort(byBytes);
    yield* Console.log(`  - ${restart(pi, detail)} · changed: ${files.join(", ")}`);
  }
});

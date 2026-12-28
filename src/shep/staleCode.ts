// Which live Pi processes run older bercail code than is installed. Pi loads its
// -e extensions, and the files they import, once at start: bercail update
// replaces the files, not the code in memory (bercail-wslq). The deploy leaves a
// file whose content is the same in place (copy_file, prune_for_deploy), so a Pi
// may run older code when a file it loaded is not older than its start, or a
// desk lacks an extension it would load today. That is a hint, not proof:
// a change and a change back count too. Linux only: the processes come from
// /proc (BERCAIL_PROC_DIR in tests).
import { Console, Effect, FileSystem, Option, Schema } from "effect";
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
  // The subset absent from the command line, not just older in memory.
  readonly missing?: ReadonlyArray<string>;
}

// A process can exit between two reads: what is gone reads as empty.
const textOf = (path: string) => readText(path).pipe(Effect.orElseSucceed(() => ""));
const infoOf = (path: string) =>
  FileSystem.FileSystem.use((fs) => fs.stat(path)).pipe(Effect.orElseSucceed(() => undefined));
const jsonFile = (path: string) =>
  Effect.gen(function* () {
    return (yield* infoOf(path))?.type === "File" ? yield* jsonOf(yield* textOf(path)) : undefined;
  });
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

// Pi is the pi command, or node running it; the bash wrappers that start Pi
// (bercail-desk-agent, scratch run) carry the same argv and are not Pi.
const isPi = ([program = "", script = ""]: ReadonlyArray<string>) =>
  nameOf(program) === "pi" || (nameOf(program).startsWith("node") && nameOf(script) === "pi");

// As in desk/resume.ts, a flag value or a word after -- is not an option.
const takesValue = new Set(
  `--provider --model --api-key --system-prompt --append-system-prompt --mode --session --session-id --fork --export
   --session-dir --name -n --models --tools -t --exclude-tools -xt --thinking --skill --prompt-template
   --theme --use-theme --tui-mode --agent-dir`.split(/\s+/),
);
const extensionsOf = (argv: ReadonlyArray<string>) => {
  const paths: Array<string> = [];
  for (let i = 0; i < argv.length && argv[i] !== "--"; i++) {
    const arg = argv[i];
    if (arg === "-e" || arg === "--extension") {
      paths.push(argv[++i] ?? "");
    } else if (arg.startsWith("--extension=")) {
      paths.push(arg.slice("--extension=".length));
    } else if (takesValue.has(arg)) {
      i++;
    }
  }
  return paths;
};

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

const staleAt = (proc: string, pid: string, btime: number, expected: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const dir = `${proc}/${pid}`;
    const share = `${(yield* Paths).data}/`;
    const argv = (yield* textOf(`${dir}/cmdline`)).replace(/\0$/, "").split("\0");
    if (!isPi(argv) || Option.getOrUndefined((yield* infoOf(dir))?.uid ?? Option.none()) !== (yield* Host).uid) {
      return [];
    }
    const files = extensionsOf(argv).filter((file) => file.startsWith(share));
    if (files.length === 0 && expected.length === 0) {
      return [];
    }
    // The fields after the command, whose name may hold spaces and parentheses:
    // the state is field 3, the parent 4 and the start 22, in ticks since boot,
    // 100 a second on every Linux that bercail runs on.
    const stat = (yield* textOf(`${dir}/stat`)).trimEnd();
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (stat === "") {
      return [];
    }
    const started = btime + Math.floor(Number(fields[19]) / 100);
    const changed = yield* changedSince(files, started);
    const missing = expected.filter((file) => !files.includes(file));
    if (!changed.length && !missing.length) {
      return [];
    }
    const environ = (yield* textOf(`${dir}/environ`)).split("\0");
    const terminal =
      environ.find((entry) => entry.startsWith("HC_TERMINAL_ID="))?.slice("HC_TERMINAL_ID=".length) ?? "";
    const record =
      terminal && !terminal.includes("/")
        ? yield* jsonFile(`${yield* state}/desk-sessions/${terminal}.json`)
        : undefined;
    // An explore session is the person's own to restart, so it is on no list.
    if (at(record, "explore") === true) {
      return [];
    }
    // Other Pi processes can inherit the terminal. Reviewers and background
    // Shep can run through the desk wrapper but have their own profiles.
    const ticks = at(record, "start_ticks");
    const desk =
      at(record, "pid") === Number(pid) &&
      (!ticks || ticks === fields[19]) &&
      !files.includes(`${share}pi/extensions/review.ts`) &&
      !files.some((file) => file.startsWith(`${share}shep/pi/`));
    const row: StalePi = { pid: Number(pid), ppid: Number(fields[1]), terminal, started, changed };
    if (desk && missing.length) {
      return [{ ...row, changed: [...new Set([...changed, ...missing])], missing }];
    }
    return changed.length > 0 ? [row] : [];
  });

// The live Pi processes that may run older bercail code.
export const stalePis = Effect.gen(function* () {
  const proc = (yield* variable("BERCAIL_PROC_DIR")) ?? "/proc";
  const btime = /^btime (\d+)$/m.exec(yield* textOf(`${proc}/stat`))?.[1];
  if (btime === undefined) {
    return [];
  }
  const { data } = yield* Paths;
  const profile = yield* jsonFile(`${data}/pi/lead.json`);
  const expected =
    Schema.is(Schema.Array(Schema.String))(profile) && isPi(profile)
      ? extensionsOf(profile).filter((file) => file.startsWith(`${data}/pi/extensions/`))
      : [];
  // bercail-desk-agent adds this last, outside the lead profile.
  const wrapper = `${data}/pi-extensions/bercail-desk.ts`;
  if ((yield* infoOf(wrapper))?.type === "File") {
    expected.push(wrapper);
  }
  const pids = (yield* readDirectory(proc)).filter((name) => /^\d+$/.test(name)).sort(byBytes);
  const rows = yield* Effect.forEach(pids, (pid) => staleAt(proc, pid, Number(btime), expected), { concurrency: 8 });
  return rows.flat();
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

const names = (paths: ReadonlyArray<string>) => [...new Set(paths.map(shown))].sort(byBytes).join(", ");

// For bercail update: each live Pi that may run code older than what is
// installed, and how to restart it. Nothing when there is none.
export const staleReport = Effect.gen(function* () {
  const stale = yield* stalePis;
  if (stale.length === 0) {
    return;
  }
  const advice = stale.some((pi) => pi.missing)
    ? "restart can reuse the saved extension list"
    : "restart each to load it";
  yield* Console.log(`\nPi that may still run bercail code older than what is installed (${advice}):`);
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
    const changed = pi.changed.filter((file) => !pi.missing?.includes(file));
    const changes = changed.length ? ` · changed: ${names(changed)}` : "";
    const missing = pi.missing ? ` · missing: ${names(pi.missing)}` : "";
    yield* Console.log(`  - ${restart(pi, detail)}${changes}${missing}`);
  }
});

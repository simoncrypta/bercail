// bercail root --issue ID --why TEXT -- PROGRAM ARG...: one command as root,
// which the person approves in Omarchy's polkit dialog. bercail gives the dialog
// its reason and pkexec its command from one array, so an agent cannot show one
// and run another. A desk waits for it; Shep's runs in an hc worker and comes
// back as one event. The dialog is the approval, so nothing here runs without
// one, and what it cannot show whole and plainly is refused.
import { randomBytes } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { basename, dirname } from "node:path";
import { Clock, Console, Deferred, Effect, FileSystem, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { compact } from "../json.ts";
import { inboxDir, isoNow, writeWhole } from "../notify/inbox.ts";
import { Paths, Proc, Which } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { holdFlock } from "../platform/flock.ts";
import { ExitWith, failAs } from "./failed.ts";

class RootError extends Schema.TaggedError<RootError>()("RootError", { message: Schema.String }) {}
const fail = (message: string) => Effect.fail(new RootError({ message }));

// How long the dialog waits for the person, and how long after a no, or no
// answer, no agent may put another one up.
const ANSWER_MS = 5 * 60_000;
const QUIET_MS = 10 * 60_000;
// pkexec cuts a longer command line in the middle of its dialog.
const SHOWN = 80;

// Programs that run what they are given, so the dialog would not show what runs
// as root: shells and interpreters, programs that start another, and editors and
// pagers, which open a shell. No such list is complete: the dialog is the boundary.
const RUNS_OTHERS = new Set(
  (
    "sh bash dash zsh fish ksh mksh tcsh csh busybox toybox nu pwsh " +
    "python perl ruby node nodejs bun deno lua luajit php awk gawk mawk nawk tclsh expect make gmake just " +
    "env sudo sudoedit doas pkexec run0 su runuser setpriv capsh systemd-run machinectl nsenter unshare chroot " +
    "arch-chroot bwrap ssh nohup setsid nice ionice chrt taskset timeout stdbuf xargs parallel find fd watch " +
    "entr flock script time strace ltrace gdb screen tmux git newgrp sg prlimit choom uclampset coresched " +
    "setarch linux32 linux64 i386 x86_64 uname26 dbus-run-session dbus-launch uwsm uwsm-app systemd-inhibit " +
    "systemd-nspawn pivot_root switch_root run-parts start-stop-daemon " +
    "ed ex vi vim nvim nano emacs micro less more man visudo"
  ).split(" "),
);
// python3.14 is python, and the dynamic loader (ld.so, ld-linux-x86-64.so.2) runs any file.
const runsOthers = (path: string) => {
  const name = basename(path);
  return RUNS_OTHERS.has(name) || RUNS_OTHERS.has(name.replace(/[\d.]+$/, "")) || /^ld[-.]/.test(name);
};

// PROGRAM as PATH finds it, when it and every folder above it are root's alone:
// a file the user can write could change between the dialog and the run.
const systemProgram = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const found = yield* (yield* Which).find(name);
    if (Option.isNone(found) || !found.value.startsWith("/")) {
      return yield* fail(`no program ${name} on PATH`);
    }
    const real = yield* fs.realPath(found.value);
    if (runsOthers(found.value) || runsOthers(real)) {
      return yield* fail(
        `${name} runs what it is given, as a root shell would, so the dialog could not show what runs: name the program itself, one command at a time`,
      );
    }
    for (const start of [found.value, real]) {
      for (let path = start; ; path = dirname(path)) {
        const { uid, mode } = yield* fs.stat(path);
        if (Option.getOrUndefined(uid) !== 0 || (mode & 0o022) !== 0) {
          return yield* fail(
            `${path} is not root's alone, so ${name} could change between the dialog and the run: only a system program runs as root here`,
          );
        }
        if (path === "/") {
          break;
        }
      }
    }
    return found.value;
  });

// The argv, once the dialog can show it whole and it reads only one way.
const checked = (issue: string, why: string, [name, ...args]: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (!/^[A-Za-z][\w.:-]{0,59}$/.test(issue)) {
      return yield* fail("--issue is the job this is for: a beads id or trail:<n>");
    }
    if (why.trim() === "" || why.length > 100 || /[\p{C}\p{Zl}\p{Zp}]/u.test(why)) {
      return yield* fail("--why says in plain words what this is for, on one line of at most 100 characters");
    }
    if (name === undefined) {
      return yield* fail("name the command after --");
    }
    if ([name, ...args].some((word) => !/^[!-~]+$/.test(word))) {
      return yield* fail(
        "a word is empty or holds a space, a control character or one that is not ASCII: the dialog could not show it as it is",
      );
    }
    const argv = [yield* systemProgram(name), ...args];
    const line = argv.join(" ");
    if (line.length > SHOWN) {
      return yield* fail(
        `the command is ${line.length} characters, and the dialog cuts the middle out of one over ${SHOWN}: split it, or use shorter paths`,
      );
    }
    return { argv, line };
  }).pipe(Effect.catchTags({ PlatformError: (error) => fail(error.message) }));

// The folder with the lock, the logs and, in declined, when the last dialog got no yes.
const asksDir = Effect.map(Paths, (paths) => `${paths.state}/root-asks`);

// Fails while a dialog the person did not approve is recent.
const quiet = Effect.gen(function* () {
  const at = yield* FileSystem.FileSystem.use((fs) =>
    Effect.flatMap(asksDir, (dir) => fs.readFileString(`${dir}/declined`)),
  ).pipe(Effect.orElseSucceed(() => ""));
  const until = Date.parse(at.trim()) + QUIET_MS;
  if ((yield* Clock.currentTimeMillis) < until) {
    return yield* fail(
      `a root prompt was refused, not answered or cut off at ${at.trim()}: no new one before ${new Date(until).toISOString()}. Do not wait for it; leave them the command`,
    );
  }
});

// The lock, held until the scope closes, when no other root command has it and no dialog the
// person did not approve is recent.
const turn = Effect.gen(function* () {
  const dir = yield* asksDir;
  yield* FileSystem.FileSystem.use((fs) => fs.makeDirectory(dir, { recursive: true, mode: 0o700 }));
  const flock = yield* (yield* Which).find("flock");
  if (Option.isNone(flock)) {
    return yield* fail("no flock here (util-linux), and two root prompts must never cross");
  }
  const lock = yield* holdFlock(flock.value, `${dir}/lock`, "-n").pipe(
    Effect.catchTags({
      FlockOpen: (error) => fail(error.message),
      FlockFailed: () => fail("another root command waits for the person or runs: ask once it is done"),
    }),
  );
  yield* quiet;
  return lock;
}).pipe(Effect.catchTags({ PlatformError: (error) => fail(error.message) }));

interface Outcome {
  readonly outcome: "ran" | "refused" | "unanswered" | "failed" | "unknown";
  readonly exit?: number;
  readonly why?: string;
  readonly log?: string;
}

// What pkexec's end means. It exits 126 on a dismissed dialog and 127 when it
// could not authorize, statuses a program may use too, so its own words decide.
const outcomeOf = (exitCode: number, signal: string | undefined, said: string): Outcome => {
  if (signal !== undefined) {
    return { outcome: "unknown", why: `${signal} ended it` };
  }
  if (exitCode !== 126 && exitCode !== 127) {
    return { outcome: "ran", exit: exitCode };
  }
  if (/^Error executing command as another user: (Request dismissed|Not authorized)/m.test(said)) {
    return { outcome: "refused" };
  }
  return said.includes("Error executing command as another user: No authentication agent found")
    ? { outcome: "failed", why: "polkit found no agent for this session, so no dialog came up" }
    : { outcome: "unknown", why: `pkexec exited ${exitCode}: it or the command did not start` };
};

// One dialog, and the command once the person approves it.
const askAndRun = (id: string, reason: string, argv: ReadonlyArray<string>, line: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const proc = yield* Proc;
    const dir = yield* asksDir;
    const lock = yield* turn;
    // Its status 2: polkit would ask. 0 is a rule that lets this user be root with no dialog.
    const asks = yield* proc
      .run("pkcheck", ["--action-id", "org.freedesktop.policykit.exec", "--process", String(process.pid)], {
        timeout: 10_000,
      })
      .pipe(Effect.orElseSucceed(() => ({ exitCode: -1 })));
    if (asks.exitCode !== 2) {
      return yield* fail(
        asks.exitCode === 0
          ? "polkit would run this with no dialog here, so nobody would approve it"
          : "polkit does not offer to ask the person here",
      );
    }
    // A program with a polkit action of its own gets that action's rules and words: maybe no
    // dialog, and not the command.
    const real = yield* fs.realPath(argv[0] ?? "");
    const actions = yield* proc
      .run("pkaction", ["--verbose"], { timeout: 10_000 })
      .pipe(Effect.orElseSucceed(() => ({ exitCode: -1, stdout: "" })));
    if (actions.exitCode !== 0) {
      return yield* fail("pkaction could not list polkit's actions, so nobody can say what the dialog would show");
    }
    if (actions.stdout.split("\n").some((row) => row.trim().endsWith(`policykit.exec.path -> ${real}`))) {
      return yield* fail(`polkit has its own rules for ${real}, which may not ask or show the command`);
    }
    // Without -q it says ok only when the shell with the polkit agent took the reason.
    const told = yield* proc
      .run("omarchy-shell", ["omarchy.polkit", "expect", line, reason], { timeout: 10_000 })
      .pipe(Effect.orElseSucceed(() => ({ exitCode: -1, stdout: "" })));
    if (told.exitCode !== 0 || told.stdout.trim() !== "ok") {
      return yield* fail("no Omarchy polkit agent answers here, so there is no dialog to approve it in");
    }
    const log = `${dir}/${id}.log`;
    const fd = yield* Effect.acquireRelease(
      Effect.try({
        try: () => openSync(log, "wx", 0o600),
        catch: (cause) => new RootError({ message: `cannot write ${log}: ${String(cause)}` }),
      }),
      (open) => Effect.sync(() => closeSync(open)),
    );
    const wait = Number(yield* variable("BERCAIL_ROOT_WAIT_MS")) || ANSWER_MS;
    const declined = Effect.flatMap(isoNow, (at) => fs.writeFileString(`${dir}/declined`, `${at}\n`, { mode: 0o600 }));
    // Before the dialog, so a wait that is cut off (a tool's timeout, Escape) counts too.
    yield* declined;
    const started = yield* Deferred.make<number>();
    let unanswered = false;
    // The kernel lets this user signal pkexec only until it is root, which is once the
    // person approved: a signal that lands means nobody had, and the dialog goes with it.
    yield* Deferred.await(started).pipe(
      Effect.tap(() => Effect.sleep(wait)),
      Effect.andThen((pid) =>
        Effect.sync(() => {
          try {
            unanswered = process.kill(pid, "SIGTERM");
          } catch {
            // Approved, and running as root, or done.
          }
        }),
      ),
      Effect.forkScoped,
    );
    const ended = yield* proc
      .run("pkexec", ["--disable-internal-agent", ...argv], {
        stdoutFd: fd,
        stderrFd: fd,
        keepOutputOnSignal: true,
        // While its dialog waits, pkexec holds the lock too, should this process be killed.
        inheritFd: lock,
        started: (pid) => {
          Deferred.doneUnsafe(started, Effect.succeed(pid));
        },
      })
      .pipe(Effect.catch((error) => fail(`pkexec did not run: ${error.message}`)));
    const result =
      unanswered && ended.signal === "SIGTERM"
        ? { outcome: "unanswered" as const }
        : outcomeOf(ended.exitCode, ended.signal, yield* fs.readFileString(log));
    if (result.outcome === "unanswered" || result.outcome === "refused") {
      yield* declined;
      yield* fs.remove(log);
      return result;
    }
    if (result.outcome !== "unknown") {
      yield* fs.remove(`${dir}/declined`);
    }
    return { ...result, log };
  }).pipe(Effect.scoped, Effect.catchTags({ PlatformError: (error) => fail(error.message) }));

const SAID: Record<Exclude<Outcome["outcome"], "ran">, string> = {
  refused: "the person refused it; nothing ran. Do not ask again: leave them the command",
  unanswered: "nobody answered the dialog, so it is gone; nothing ran. Do not ask again: leave them the command",
  failed: "nothing ran",
  unknown: "it is not known whether it ran: check what it acts on",
};

// Shep's worker: whatever comes of it is one event in Shep's inbox.
const report = (id: string, issue: string, line: string, result: Outcome) =>
  Effect.gen(function* () {
    const inbox = yield* inboxDir;
    if (inbox === undefined) {
      return yield* fail("no Shep inbox to report to");
    }
    const event = {
      source: "bercail",
      schema: "bercail.root/v1",
      kind: "root",
      sink: "shep",
      at: yield* isoNow,
      event_id: `root:${id}`,
      terminal: `root-ask-${id}`,
      issue,
      command: line,
      ...result,
    };
    yield* writeWhole(inbox, ".event.", `${inbox}/root-${id}.json`, `${compact(event)}\n`);
  });

export const rootCommand = Command.make(
  "root",
  {
    issue: Flag.String("issue").pipe(Flag.withDescription("the job it is for: a beads id or trail:<n>")),
    why: Flag.String("why").pipe(Flag.withDescription("what it is for, in plain words: the dialog shows it")),
    worker: Flag.String("worker").pipe(
      Flag.optional,
      Flag.withDescription("bercail's own: the ask this hc worker reports to Shep"),
    ),
    command: Argument.String("command").pipe(
      Argument.variadic(),
      Argument.withDescription("after --: one system program and its arguments, no shell or script"),
    ),
  },
  ({ issue, why, worker, command }) =>
    Effect.gen(function* () {
      const id = Option.getOrElse(worker, () => randomBytes(6).toString("hex"));
      const shep = (yield* variable("BERCAIL_ROLE")) === "shep";
      const terminal = yield* variable("HC_TERMINAL_ID");
      const who = shep ? "Shep" : terminal === undefined ? "Someone at a terminal" : `Desk ${terminal}`;
      const reason = `${who}, for ${issue}: ${why}`;
      const ask = Effect.flatMap(checked(issue, why, command), ({ argv, line }) => askAndRun(id, reason, argv, line));

      if (Option.isSome(worker)) {
        const result = yield* ask.pipe(
          Effect.catch((error) => Effect.succeed<Outcome>({ outcome: "failed", why: error.message })),
        );
        return yield* report(id, issue, command.join(" "), result);
      }

      if (shep) {
        // What can be refused now is, before a worker starts.
        yield* checked(issue, why, command);
        yield* Effect.scoped(turn);
        const name = `root-ask-${id}`;
        // hc starts it from the Herdr server, so only this env prefix reaches it.
        const env = ["BERCAIL_ROLE=shep"];
        for (const key of ["PATH", "XDG_STATE_HOME", "OMARCHY_PATH"]) {
          const value = yield* variable(key);
          if (value !== undefined) {
            env.push(`${key}=${value}`);
          }
        }
        const self = (yield* variable("BERCAIL_SELF")) ?? "bercail";
        const words = [self, "root", "--worker", id, "--issue", issue, "--why", why, "--", ...command];
        const run = ["run", "--bg", "--name", name, "--outlive-parent", "--no-notify", "--rm", "--", "env", ...env];
        const started = yield* (yield* Proc).run((yield* variable("HC_BIN")) ?? "hc", [...run, ...words], {
          timeout: 30_000,
        });
        if (started.exitCode !== 0) {
          return yield* fail(`hc could not start ${name}: ${started.stderr.trim()}`);
        }
        return yield* Console.log(
          `Asked, not run: ${name} puts the dialog on the person's screen, and runs the command only if they approve it there. Tell them in one line. Do not wait for it, retry it or run it another way: its outcome comes back as a root event.`,
        );
      }

      const result = yield* ask;
      if (result.outcome !== "ran") {
        return yield* fail([result.why, SAID[result.outcome], result.log].filter(Boolean).join("; "));
      }
      const output = yield* FileSystem.FileSystem.use((fs) => fs.readFileString(result.log ?? ""));
      if (output !== "") {
        yield* Console.log(output.replace(/\n$/, ""));
      }
      if (result.exit !== undefined && result.exit !== 0) {
        return yield* new ExitWith({ code: result.exit });
      }
    }).pipe((effect) =>
      Effect.catchIf(
        effect,
        (error) => error._tag !== "ExitWith",
        (error) => failAs("bercail root")(Effect.fail(error)),
      ),
    ),
).pipe(Command.withDescription("Run as root after approval in Omarchy's polkit dialog. Allow five minutes to answer."));

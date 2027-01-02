// Cleanup once its checks passed and .bercail/ is archived: ends the space's terminals,
// stops what still runs in the worktree, removes it, then retires the branch, records the
// retirement and closes the space.
import { Clock, Console, Effect } from "effect";
import { leftoverHow, recordRetired, retire } from "./cleanup.ts";
import type { Look } from "./cleanupLook.ts";
import { laterLook, Unread } from "./cleanupLook.ts";
import { lookThenStop } from "./cleanupStop.ts";
import { ExitWith } from "./commands/failed.ts";
import { entryAt } from "./files.ts";
import { git } from "./git.ts";
import { focusedSpace, hc, hcQuiet, herdr, herdrQuiet, keepFocus } from "./herdr.ts";
import { at, isJsonObject, jsonOf } from "./json.ts";
import { Proc } from "./platform/capabilities.ts";

type FirstLook = typeof Look.Type;

export interface Checked {
  readonly wt: string;
  readonly main: string;
  readonly common: string;
  readonly branch: string;
  readonly tip: string;
  readonly look: FirstLook;
  // Where .bercail/ is archived, or "" with none.
  readonly dest: string;
}

export const stop = (code: number, why: string) =>
  Console.error(`error: ${why}`).pipe(Effect.andThen(Effect.fail(new ExitWith({ code }))));

const info = (line: string) => Console.log(`→ ${line}`);
const warn = (line: string) => Console.error(`warning: ${line}`);

// Those that die with terminal ADDRESS end a moment after its kill, and hc clears their
// status first. Waits up to 10 seconds for them to finish, so the next look does not read
// one on its way out as gone silent. One still live then is the next look's to judge.
const waitDying = (address: string, { terminals }: FirstLook) =>
  Effect.gen(function* () {
    const end = (yield* Clock.currentTimeMillis) + 10_000;
    const dying = new Set([address]);
    // A Set's loop also visits what it gains on the way.
    for (const parent of dying) {
      for (const t of terminals.filter((one) => one.live && one.dies && one.parent === parent)) {
        dying.add(t.address);
      }
    }
    dying.delete(address);
    for (const one of dying) {
      while ((yield* Clock.currentTimeMillis) < end) {
        const { exitCode, stdout } = yield* hcQuiet(["get", one, "--json"]);
        if (exitCode !== 0 || at(yield* jsonOf(stdout), "state") !== "live") {
          break;
        }
        yield* Effect.sleep("100 millis");
      }
    }
  });

// What LOOK found, or how cleanup ends: PREFIX and why, with exit 2 when it could not
// read (WHAT names a look that broke), 1 when something changed.
const unchanged = <A extends { readonly problems: ReadonlyArray<string> }, R>(
  look: Effect.Effect<A, Unread, R>,
  what: string,
  unread: (why: string) => string,
  changed: (why: string) => string,
) =>
  look.pipe(
    Effect.catchDefect((defect) =>
      Console.error(String(defect)).pipe(
        Effect.andThen(Effect.fail(new Unread({ message: `${what} did not finish` }))),
      ),
    ),
    Effect.catchTag("Unread", ({ message }) => stop(2, unread(message))),
    Effect.tap(({ problems }) => (problems.length ? stop(1, changed(problems.join("; "))) : Effect.void)),
  );
const LOOK = "its look at what Herdr shows";

const removeWorktree = ({ wt, main, common, branch, tip, look, dest }: Checked) =>
  Effect.gen(function* () {
    const ending = look.tree.end.join(" ");
    // git drops the worktree even when a file written there meanwhile keeps its
    // folder, and a rerun finds no checkout: say how to finish.
    const removed = yield* git([`--git-dir=${common}`, "worktree", "remove", wt]);
    if (removed.exitCode !== 0) {
      return yield* stop(
        1,
        `could not remove the worktree ${wt}${ending && ` after ending ${ending}`}; its space stays${dest && `, and .bercail/ is archived in ${dest}`}; if git removed it partway, ${leftoverHow(wt)}`,
      );
    }
    if (yield* entryAt(wt).pipe(Effect.orElseSucceed(() => true))) {
      return yield* stop(
        1,
        `git removed the worktree ${wt}, but something wrote its folder again; its space stays; ${leftoverHow(wt)}`,
      );
    }
    yield* info(`removed worktree ${wt}`);
    if (branch) {
      yield* retire(main, branch, tip).pipe(
        Effect.flatMap(Console.log),
        Effect.catchDefect((defect) => Console.error(String(defect)).pipe(Effect.andThen(Effect.fail(defect)))),
        Effect.catch(() => warn(`branch ${branch} stays: cannot check it`)),
      );
    }
    // It is retired either way; unrecorded, its job's next dispatch asks for --gone.
    yield* recordRetired(wt, main, branch).pipe(
      Effect.catch(({ message }) =>
        Console.error(`error: ${message}`).pipe(
          Effect.andThen(
            warn(
              `could not record ${wt} in retired.jsonl; a dispatch of its job will ask you to run bercail cleanup --gone ${wt}`,
            ),
          ),
        ),
      ),
    );
  });

const closeSpace = ({ wt, look }: Checked) =>
  Effect.gen(function* () {
    const { space, window } = look;
    if (!space) {
      return yield* info(`no Herdr space was open on ${wt}`);
    }
    if (window) {
      // Closing a space can change which one the person sees.
      const keep = yield* focusedSpace;
      yield* unchanged(
        laterLook(wt, look),
        LOOK,
        (why) => `removed worktree ${wt}, but did not close Herdr space ${space}: ${why}; close it by hand`,
        (why) =>
          `removed worktree ${wt}, but left Herdr space ${space} open: ${why}; close it by hand once that is done`,
      );
      const closed = yield* herdr(["do", "space.close", "--id", space, "--confirmed", "true"]);
      if (closed.exitCode !== 0) {
        return yield* stop(1, `herdr-app did not close space ${space}; close it by hand`);
      }
      if (keep !== space) {
        yield* keepFocus(keep);
      }
    }
    yield* info(`closed Herdr space ${space}`);
  });

const count = (value: unknown) => (Array.isArray(value) ? value.length : 0);

const lostOutput = (error: NodeJS.ErrnoException) => {
  process.exitCode = error.code === "EPIPE" ? 141 : 1;
};

export const remove = (checked: Checked) =>
  Effect.gen(function* () {
    // Bash execs cleanup. Keep these listeners through its last buffered write:
    // main.ts leaves stdout to us, and a lost reader changes only the exit code.
    process.stdout.on("error", lostOutput);
    process.stderr.on("error", lostOutput);
    const { wt, look, dest } = checked;
    yield* info(dest ? `archived .bercail/ to ${dest}/.bercail` : `no .bercail/ in ${wt} to archive`);
    const ended = new Set<string>();
    const killed: Array<string> = [];
    // What a cleanup that stops partway leaves.
    const left = () =>
      `${killed.length ? `it ended ${killed.join(" ")}; ` : ""}the worktree and its space stay${dest && `, and .bercail/ is archived in ${dest}`}`;
    const stopped = (why: string) => `cleanup stopped: ${why}; ${left()}`;
    const note = (addresses: ReadonlyArray<string>) =>
      Effect.forEach(
        addresses.filter((address) => !ended.has(address)),
        (address) => {
          ended.add(address);
          return info(`terminal ${address} had ended already`);
        },
      );

    // Each kill, the removal and the close wait on a fresh look at the whole
    // tree: an end wakes a parent outside it, hc brings one back, an agent
    // starts another. A member that ended with its parent is not ended again.
    for (const address of look.tree.end) {
      if (ended.has(address)) {
        continue;
      }
      const now = yield* unchanged(laterLook(wt, look), LOOK, stopped, stopped);
      yield* note(now.ended);
      if (ended.has(address)) {
        continue;
      }
      if ((yield* hc(["kill", address])).exitCode !== 0) {
        return yield* stop(1, `could not end terminal ${address}; ${left()}`);
      }
      ended.add(address);
      killed.push(address);
      yield* hcQuiet(["rm", address]);
      yield* info(`ended terminal ${address}`);
      yield* waitDying(address, look);
    }
    const last = yield* unchanged(
      lookThenStop(wt, look),
      `its last look, and its stop of what runs in ${wt},`,
      stopped,
      stopped,
    );
    yield* note(last.ended);
    if (last.left) {
      return yield* stop(
        1,
        stopped(`${last.left} still runs in ${wt}${last.stopped && ` after it sent TERM to ${last.stopped}`}`),
      );
    }
    if (last.stopped) {
      yield* info(`stopped ${last.stopped}, which ran in ${wt}`);
    }
    // Off the worktree before it goes; cleanup may run from inside it.
    yield* Effect.sync(() => process.chdir("/"));
    // A terminal that came since the last look, spared or not, keeps the worktree.
    yield* unchanged(laterLook(wt, look), LOOK, stopped, stopped);
    // A signal to this process would end git partway, or skip the ledger once it is gone.
    yield* Effect.uninterruptible(removeWorktree(checked));
    yield* closeSpace(checked);
    // The records of those that ended with their parent, once nothing else waits.
    for (const address of ended) {
      if (!killed.includes(address)) {
        yield* hcQuiet(["rm", address]);
      }
    }
    // What the person sees, not only the space it closed.
    const sidebar = look.window ? yield* jsonOf((yield* herdrQuiet(["ls"])).stdout) : undefined;
    if (isJsonObject(sidebar)) {
      yield* Console.log(`Herdr sidebar: ${count(sidebar.spaces)} open, ${count(sidebar.recent)} recent`);
    }
  }).pipe(
    // hc and herdr-app would otherwise inherit the closed pipe and die on SIGPIPE.
    Effect.updateService(Proc, (proc) =>
      Proc.of({
        ...proc,
        run: (cmd, args, options) =>
          options?.stderrFd === 2
            ? proc
                .run(cmd, args, { ...options, stderrFd: undefined })
                .pipe(Effect.tap(({ stderr }) => (stderr ? Console.error(stderr.replace(/\n$/, "")) : Effect.void)))
            : proc.run(cmd, args, options),
      }),
    ),
  );

import { isUtf8 } from "node:buffer";
import { fstatSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { Clock, Console, Effect, FileSystem, Schema } from "effect";
import { ExitWith, failAs } from "./commands/failed.ts";
import { isoNow, writeWhole } from "./notify/inbox.ts";
import { Host, Paths, Proc, Processes } from "./platform/capabilities.ts";
import { lockFd, openLock } from "./platform/flock.ts";

// The pids whose run in ROOT has ended (ps sees a process kill -0 may not
// signal) and whose folder no process has as TMPDIR: every lease's, or ONLY's.
// CALLER is the Bash that asks. Asking about its own folder, it is at its end.
export const ended = (root: string, caller: number, only: string | undefined) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const proc = yield* Proc;
    const names = only === undefined ? yield* fs.readDirectory(root) : [`.${only}`];
    const leases = yield* Effect.filter(names.filter((name) => /^\.[0-9]+$/.test(name)).sort(), (name) =>
      fs.lstat(`${root}/${name}`).pipe(
        Effect.map((info) => info.type === "File"),
        Effect.orElseSucceed(() => false),
      ),
    );
    const gone = yield* Effect.filter(
      leases.map((name) => name.slice(1)),
      (pid) =>
        only === `${caller}`
          ? Effect.succeed(true)
          : proc.run("ps", ["-p", pid]).pipe(
              Effect.map(({ exitCode }) => exitCode === 1),
              Effect.mapError(({ message }) => ({ message: message || "ps did not run" })),
            ),
    );
    const folder = (pid: string) => `${root}/${pid}`;
    // No /proc to read (macOS): the lease lock alone says who holds a folder.
    const held = yield* (yield* Processes)
      .tmpdirs(gone.map(folder), caller)
      .pipe(Effect.catchTag("Unsupported", () => Effect.succeed(new Set<string>())));
    return gone.filter((pid) => !held.has(folder(pid)));
  }).pipe(failAs(`error: cannot tell which scratch folders under ${root} have ended`));

// Names that belong to a session or a service, whatever their age: the
// desktop's sockets and locks, tmux's and ssh's folders, a JVM's perf data.
const KEPT = /^(dbus-|systemd-|\.X|tmux-|ssh-|hsperfdata_)/;

// Device, root and mount point, then the file system's type and its own options,
// the last field. Paths here are a character a byte: a name need not be UTF-8.
// Not \S: a byte of a letter such as à reads as a space.
const MOUNT = /^[^ ]+ [^ ]+ ([^ ]+) ([^ ]+) ([^ ]+) .* - ([^ ]+) .*?([^ ]+)$/s;
// mountinfo writes a space, tab, newline or backslash in a path as \NNN.
const unescaped = (path: string) =>
  path.replaceAll(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)));
const bare = (path: string) => path.replace(/\/$/, "");
// The first name of PATH below FOLDER, if it is in there.
const top = (path: string, folder: string) =>
  path.startsWith(`${folder}/`) ? path.slice(folder.length + 1).split("/", 1) : [];

// The top-level names under ROOT, a resolved path, that a mount in MOUNTINFO is
// on or in, or shows somewhere else (a bind of a folder in there). rm
// --one-file-system goes into a bind mount of the same file system. A mount that
// shows all of ROOT elsewhere, besides the one it sits in, shows every name: "/".
// A btrfs top level (root /) does not count while ROOT's mount is a subvolume
// mounted at its own root: tools mount the top level to manage subvolumes and
// snapshots, as Omarchy does at /run/omarchy-boot/top. Only this process's mount
// namespace is read; a mount in another one (a container, a sandbox) counts only
// through what its processes hold.
export const mountedNames = (mountinfo: string, root: string): ReadonlySet<string> => {
  const mounts = mountinfo
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [, device, from, point, type, options] = MOUNT.exec(line)?.map(unescaped) ?? [];
      if (device === undefined || from === undefined || point === undefined) {
        throw new Error(`a line of the mount table has another form: ${line}`);
      }
      return { device, from, point, subvolume: type === "btrfs" && `,${options},`.includes(`,subvol=${from},`) };
    });
  // The mount ROOT sits in: the deepest that holds it, the last of those stacked
  // on one point. Its device is not stat's on btrfs.
  const [home] = mounts
    .filter(({ point }) => `${root}/`.startsWith(`${bare(point)}/`))
    .reverse()
    .sort((a, b) => b.point.length - a.point.length);
  if (home === undefined) {
    throw new Error(`no mount in the mount table holds ${root}`);
  }
  // ROOT's path in that file system.
  const inside = bare(bare(home.from) + root.slice(bare(home.point).length));
  return new Set(
    mounts.flatMap(({ device, from, point }) => {
      const on = top(point, bare(root));
      if (device !== home.device) {
        return on;
      }
      const shown = from === "/" ? [] : top(from, inside);
      const all =
        point !== home.point &&
        `${inside}/`.startsWith(`${bare(from)}/`) &&
        !(from === "/" && home.from !== "/" && home.subvolume);
      return [...on, ...shown, ...(all ? ["/"] : [])];
    }),
  );
};

// Whether everything in ENTRY is UID's, unchanged since CUTOFF, a file in it
// unread since then too, and nothing HELD names. Not with a socket, a newline in
// a name, or another file system (a mount, a btrfs subvolume) in there. Throws
// when it cannot read all of ENTRY.
const unused = (entry: string, uid: bigint, cutoff: bigint, held: ReadonlySet<string>) => {
  let device: bigint | undefined;
  const left = [entry];
  for (let path = left.pop(); path !== undefined; path = left.pop()) {
    const bytes = Buffer.from(path, "latin1");
    const info = lstatSync(bytes, { bigint: true });
    device ??= info.dev;
    // Unsigned, as Processes.held has it.
    const inode = BigInt.asUintN(64, info.ino);
    if (
      path.includes("\n", entry.lastIndexOf("/")) ||
      info.isSocket() ||
      info.uid !== uid ||
      info.dev !== device ||
      info.mtimeNs >= cutoff ||
      (!info.isDirectory() && info.atimeNs >= cutoff) ||
      held.has(`${info.dev}:${inode}`) ||
      held.has(`${inode}`)
    ) {
      return false;
    }
    if (info.isDirectory()) {
      for (const name of readdirSync(bytes, "latin1")) {
        left.push(`${path}/${name}`);
      }
    }
  }
  return true;
};

export class LookFailed extends Schema.TaggedError<LookFailed>()("LookFailed", { message: Schema.String }) {}

const looked = <A>(read: () => A) =>
  Effect.try({
    try: read,
    catch: (error) => new LookFailed({ message: error instanceof Error ? error.message : String(error) }),
  });

// du reads bytes from stdin: Node's argv would change non-UTF-8 names.
export const size = (path: string) =>
  Effect.gen(function* () {
    const proc = yield* Proc;
    const du = yield* proc.run("du", ["-sk", "--one-file-system", "--files0-from=-"], {
      stdin: Buffer.from(`${path}\0`, "latin1"),
    });
    const kb = du.stdout.split("\t", 1)[0] || "0";
    return (yield* proc.run("numfmt", ["--to=iec", "--from-unit=1024", kb])).stdout.trim();
  }).pipe(Effect.orElseSucceed(() => ""));

// Calls EACH with the path, a character a byte, of each top-level entry in the
// temp dir GIVEN that may go: this user's own, unused for DAYS days, not a kept
// name, and touched by no mount. An entry it cannot read all of stays. EACH ends
// before the next look. HELD is Processes.held's.
export const eachOld = <E, R>(
  given: string,
  days: number,
  held: ReadonlySet<string>,
  each: (path: string, checkRoot: Effect.Effect<void, LookFailed>) => Effect.Effect<unknown, E, R>,
) =>
  Effect.gen(function* () {
    const uid = BigInt((yield* Host).uid ?? -1);
    const cutoff = BigInt((yield* Clock.currentTimeMillis) - days * 86_400_000) * 1_000_000n;
    const original = yield* looked(() =>
      lstatSync(given.replace(/\/+$/, "") || "/", { bigint: true, throwIfNoEntry: false }),
    );
    if (!original?.isDirectory()) {
      return;
    }
    const root = yield* looked(() => realpathSync.native(given, "latin1"));
    const bytes = Buffer.from(root, "latin1");
    // A link put in the resolved root's place would redirect chmod and rm.
    const checkRoot = looked(() => {
      const now = lstatSync(bytes, { bigint: true });
      if (now.dev !== original.dev || now.ino !== original.ino) {
        throw new Error(`the temp dir changed: ${given}`);
      }
    });
    const mounts = looked(() => mountedNames(readFileSync("/proc/self/mountinfo", "latin1"), root));
    // Keep what a mount showed at the start, even if it goes away during a removal.
    const initial = yield* mounts;
    if (initial.has("/")) {
      return;
    }
    yield* checkRoot;
    for (const name of yield* looked(() => readdirSync(bytes, "latin1"))) {
      if (initial.has(name) || KEPT.test(name)) {
        continue;
      }
      const path = `${bare(root)}/${name}`;
      if (yield* looked(() => unused(path, uid, cutoff, held)).pipe(Effect.orElseSucceed(() => false))) {
        // Read again for each one, last: a mount can come at any time.
        const mounted = yield* mounts;
        if (!mounted.has("/") && !mounted.has(name)) {
          yield* checkRoot;
          yield* each(path, checkRoot);
        }
      }
    }
  });

// A scanner can outlive the wrapper. Check the parent *after* taking a
// share, so even if Bash exits now, a new sweep cannot pass its exclusive
// check until this write and any children that inherited the share finish.
export const writer =
  (parent: number, lock: string | undefined) =>
  <A, E, R>(write: (fd: number | undefined) => Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      let fd: number | undefined;
      if (lock !== undefined) {
        // A stalled look that resumes after Bash has gone need not even contend.
        if (process.ppid !== parent) {
          return yield* new ExitWith({ code: 1 });
        }
        fd = yield* openLock(lock, "r");
        yield* lockFd("flock", fd, lock, ["-n", "-s"]);
      }
      if (process.ppid !== parent) {
        return yield* new ExitWith({ code: 1 });
      }
      return yield* write(fd);
    }).pipe(Effect.scoped);

// Node decodes argv as UTF-8. For other names pass one complete path on
// stdin. exec preserves rm's exit code where xargs would substitute 123.
export const removeEntry = <R = never>(
  bytes: Buffer,
  check: Effect.Effect<void, LookFailed>,
  write: ReturnType<typeof writer>,
  beforeRemove: Effect.Effect<void, LookFailed, R> = check,
) =>
  Effect.gen(function* () {
    const proc = yield* Proc;
    const raw = !isUtf8(bytes);
    const stdin = raw ? Buffer.concat([bytes, Buffer.of(0)]) : undefined;
    const from = raw ? ["-files0-from", "-"] : [bytes.toString()];
    // Check again inside each write: even taking the share can take time.
    // Only chmod directories: a file may have hard links outside.
    const find = [...from, "-xdev", "-type", "d", "!", "-perm", "-u+w", "-exec", "chmod", "u+w", "{}", "+"];
    yield* write((inheritFd) =>
      check.pipe(Effect.andThen(proc.run("find", find, { stdin, inheritFd }).pipe(Effect.ignore))),
    );
    const args = ["-rf", "--one-file-system", "--"];
    const read = 'LC_ALL=C IFS= read -r -d "" name && exec "$@" "$name"';
    const { exitCode } = yield* write((inheritFd) => {
      const options = { stdin, inheritFd, inheritOutput: true, keepOutputOnSignal: true };
      const rm = raw
        ? proc.run("bash", ["-c", read, "_", "rm", ...args], options)
        : proc.run("rm", [...args, bytes.toString()], options);
      return beforeRemove.pipe(
        Effect.andThen(
          rm.pipe(
            Effect.tapError(({ command }) =>
              Console.error(`error: could not run ${command} to remove ${bytes.toString()}`),
            ),
            Effect.mapError(() => new ExitWith({ code: 127 })),
          ),
        ),
      );
    });
    if (exitCode !== 0) {
      return yield* new ExitWith({ code: exitCode });
    }
    return yield* looked(() => lstatSync(bytes, { throwIfNoEntry: false }) === undefined);
  });

// Fails at once while any process shares LEASE's lock.
const lockLease = (fd: number, lease: string, stderr: "inherit" | "ignore") =>
  lockFd("flock", fd, lease, ["-n", "-x"], stderr);

// Whether a process still shares LEASE's lock. Lets go at once: doctor only looks.
export const leaseHeld = (lease: string) =>
  openLock(lease, "r").pipe(
    Effect.flatMap((fd) => lockLease(fd, lease, "ignore")),
    Effect.scoped,
    Effect.as(false),
    Effect.catch((error) => Effect.succeed(error._tag === "FlockFailed" && error.busy)),
  );

// Don't stop the sweep itself, its caller or their ancestors. A match there
// keeps the lease instead. A fresh list before rm also catches late arrivals.
const programsIn = (folder: string) =>
  Effect.gen(function* () {
    const all = yield* (yield* Processes).running;
    const parents = new Map(all.map(({ pid, parent }) => [pid, parent]));
    const ours = new Set<number>();
    for (let pid: number | undefined = process.pid; pid && !ours.has(pid); pid = parents.get(pid)) {
      ours.add(pid);
    }
    return yield* looked(() =>
      all.filter((one) => {
        if (!one.scratch(folder)) {
          return false;
        }
        if (ours.has(one.pid)) {
          throw new Error(`process ${one.pid} is running this cleanup`);
        }
        return true;
      }),
    );
  }).pipe(Effect.catchDefect((error) => Effect.fail(new LookFailed({ message: String(error) }))));

// Only the first list may receive a signal. A process can change folders in
// its TERM handler. Name it only after it exits, never from its arguments.
const stopPrograms = (folder: string, check: () => void) =>
  Effect.gen(function* () {
    let targets = yield* programsIn(folder);
    for (const [signal, seconds] of [
      ["SIGTERM", 5n],
      ["SIGKILL", 2n],
    ] as const) {
      const pending = new Map<(typeof targets)[number], Uint8Array>();
      for (const one of targets) {
        const name = yield* looked(() => {
          check();
          return one.scratch(folder, signal);
        });
        if (name) {
          pending.set(one, name);
        }
      }
      const end = (yield* Clock.monotonicTimeNanos) + seconds * 1_000_000_000n;
      while (pending.size) {
        for (const [one, bytes] of pending) {
          if (!(yield* one.still)) {
            const name = Buffer.from(bytes)
              .toString()
              .trimEnd()
              .replaceAll(/[^\p{L}\p{N}._+:@-]/gu, "?");
            yield* Console.error(`ended process ${one.pid} (${name})`);
            pending.delete(one);
          }
        }
        if (!pending.size || (yield* Clock.monotonicTimeNanos) >= end) {
          break;
        }
        yield* Effect.sleep("100 millis");
      }
      targets = [...pending.keys()];
    }
  });

// A run already holds this descriptor exclusively. A sweep takes the
// same lock here, including for a dry run, before looking at holders again.
export const checkLease = (root: string, caller: number, pid: string, fd: number, mode: "run" | "sweep" | "dry") =>
  Effect.gen(function* () {
    const lease = `${root}/.${pid}`;
    const uid = BigInt((yield* Host).uid ?? -1);
    const base = root.replace(/\/+$/, "") || "/";
    const original = yield* looked(() => lstatSync(base, { bigint: true }));
    const locked = yield* looked(() => fstatSync(fd, { bigint: true }));
    const checkLeaseFile = () => {
      const now = lstatSync(base, { bigint: true });
      const file = lstatSync(lease, { bigint: true });
      // A wrapper can exit during the holder check or a previous write.
      if (
        process.ppid !== caller ||
        !now.isDirectory() ||
        now.uid !== uid ||
        (now.mode & 0o022n) !== 0n ||
        now.dev !== original.dev ||
        now.ino !== original.ino ||
        !file.isFile() ||
        file.dev !== locked.dev ||
        file.ino !== locked.ino
      ) {
        throw new Error(`not a private, locked lease: ${lease}`);
      }
    };
    const current = looked(checkLeaseFile);
    yield* current;
    // The first attempt can lose to another holder. A run already owns the lock.
    yield* lockLease(fd, lease, mode === "run" ? "inherit" : "ignore");
    yield* current;
    const dir = `${root}/${pid}`;
    const folder = () => lstatSync(dir, { bigint: true, throwIfNoEntry: false });
    const before = yield* looked(folder);
    if (!(yield* ended(root, caller, pid)).includes(pid)) {
      return false;
    }
    if (mode === "dry") {
      yield* current;
      return true;
    }
    // A missing folder leaves just its lease. Never follow a link or take a
    // replacement that appeared during the holder check or chmod.
    if (before !== undefined) {
      const physical = () => realpathSync.native(dir, "latin1");
      const path = yield* looked(physical);
      const checkFolder = () => {
        checkLeaseFile();
        const now = folder();
        if (
          !now?.isDirectory() ||
          now.uid !== uid ||
          now.dev !== before.dev ||
          now.ino !== before.ino ||
          physical() !== path
        ) {
          throw new Error(`the scratch folder changed: ${dir}`);
        }
      };
      const check = looked(checkFolder);
      yield* check;
      yield* stopPrograms(path, checkFolder);
      const clear = Effect.gen(function* () {
        const [left] = yield* programsIn(path);
        if (left) {
          return yield* new LookFailed({ message: `process ${left.pid} still runs in ${dir}` });
        }
        yield* check;
      });
      const removed = yield* removeEntry(Buffer.from(dir), check, (write) => Effect.scoped(write(fd)), clear);
      if (!removed) {
        return false;
      }
    }
    yield* current;
    if ((yield* looked(folder)) !== undefined) {
      return false;
    }
    const proc = yield* Proc;
    const rm = yield* proc
      .run("rm", ["-f", "--", lease], { inheritFd: fd, inheritOutput: true })
      .pipe(Effect.tapError(() => Console.error(`error: could not run rm to remove ${lease}`)));
    return rm.exitCode === 0;
  });

// A busy, changed or unreadable lease stays without stopping the sweep.
export const sweepLease = (root: string, caller: number, pid: string, dry: boolean) =>
  Effect.gen(function* () {
    const lease = `${root}/.${pid}`;
    if (!(yield* looked(() => lstatSync(lease).isFile()))) {
      return false;
    }
    const fd = yield* openLock(lease, "r").pipe(Effect.tapError((e) => Console.error(e.message)));
    return yield* checkLease(root, caller, pid, fd, dry ? "dry" : "sweep");
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(() => false),
  );

export const recordSweep = (root: string, days: number, removed: number) =>
  Effect.gen(function* () {
    const paths = yield* Paths;
    const dir = paths.bstackState ?? paths.state;
    const data = JSON.stringify({ at: yield* isoNow, root, days, removed }, null, 2);
    yield* (yield* FileSystem.FileSystem).makeDirectory(dir, { recursive: true });
    yield* writeWhole(dir, "tmp-sweep.json.", `${dir}/tmp-sweep.json`, `${data}\n`);
  }).pipe(Effect.catch((error) => Console.error(error.message)));

import { lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { Config, Effect, FileSystem, Layer, Option } from "effect";
import type { Running } from "../capabilities.ts";
import { HeldUnknown, Processes } from "../capabilities.ts";
import { alive } from "../posix/alive.ts";

// /proc/<pid>/stat's fields after the command, whose name may hold spaces and
// parentheses: the state is field 3, so field n is at n - 3.
const fields = (stat: string) => stat.slice(stat.lastIndexOf(")") + 2).split(/\s+/);
const field = (stat: string, n: number) => fields(stat)[n - 3];
export const parentPid = (stat: string) => Number(field(stat, 4));

// What LOOK finds, or nothing when a path or its process is gone (a closed fd, a
// zombie) or not readable (a non-dumpable process). Any other error is thrown.
const look = <A>(read: () => A, gone = /^(ENOENT|ESRCH|EACCES)$/) => {
  try {
    return read();
  } catch (error) {
    if (error instanceof Error && "code" in error && gone.test(`${error.code}`)) {
      return undefined;
    }
    throw error;
  }
};

// Paths below are a character a byte, as a path need not be UTF-8. bigint: an
// inode past 2^53 would be rounded to another file's. Node's is signed, and maps
// has it unsigned.
const fileId = (path: string) => {
  const info = look(() => statSync(Buffer.from(path, "latin1"), { bigint: true }));
  return info && `${info.dev}:${BigInt.asUintN(64, info.ino)}`;
};

// The file TMPDIR names to the process at PROC: through its mounts and from its
// cwd, each link followed from its root, not from ours. A .. stops at that root
// (a chroot). None past 40 links: the process cannot use it either.
const tmpdirId = (proc: string, tmpdir: string) => {
  const root = `${proc}/root`;
  let base = tmpdir.startsWith("/") ? root : `${proc}/cwd`;
  let done = "";
  let links = 0;
  const rest = tmpdir.split("/");
  for (let part = rest.shift(); part !== undefined; part = rest.shift()) {
    const path = Buffer.from(`${base}${done}/${part}`, "latin1");
    if (part === "" || part === ".") {
      continue;
    } else if (part === ".." && done !== "") {
      // done has no links in it, so dropping its last part is its parent.
      done = done.slice(0, done.lastIndexOf("/"));
    } else if (part === "..") {
      base = fileId(base) === fileId(root) ? base : `${base}/..`;
    } else if (look(() => lstatSync(path))?.isSymbolicLink()) {
      if (++links > 40) {
        return undefined;
      }
      const target = readlinkSync(path, "latin1");
      rest.unshift(...target.split("/"));
      [base, done] = target.startsWith("/") ? [root, ""] : [base, done];
    } else {
      done = `${done}/${part}`;
    }
  }
  return fileId(`${base}${done}`);
};

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

// What the process at PROC holds. maps names a device as mountinfo does, which
// differs from stat's on btrfs, so a mapped file is its inode alone: a stray
// match only keeps more.
const heldBy = (proc: string) => {
  const fds = look(() => readdirSync(`${proc}/fd`)) ?? [];
  const maps = look(() => readFileSync(`${proc}/maps`, "latin1")) ?? "";
  const environ = look(() => readFileSync(`${proc}/environ`, "latin1")) ?? "";
  const tmpdirs = environ.split("\0").filter((entry) => entry.startsWith("TMPDIR=") && entry !== "TMPDIR=");
  return [
    ...[...fds.map((fd) => `fd/${fd}`), "cwd", "exe"].map((link) => fileId(`${proc}/${link}`)),
    ...maps
      .split("\n")
      .map((line) => line.split(/ +/)[4])
      .filter((inode) => inode !== "0"),
    ...tmpdirs.map((entry) => tmpdirId(proc, entry.slice("TMPDIR=".length))),
  ].filter((id) => id !== undefined);
};

const ended = /^(ENOENT|ESRCH)$/;

// /proc/<pid>/stat's fields for a process that has not ended. EPERM: a /proc mounted
// hidepid=1 refuses another user's.
const statOf = (proc: string, pid: number, strict = false) => {
  const stat = look(
    () => readFileSync(`${proc}/${pid}/stat`, "latin1"),
    strict ? ended : /^(ENOENT|ESRCH|EACCES|EPERM)$/,
  );
  if (stat === undefined) {
    return undefined;
  }
  const f = fields(stat);
  // While Linux reaps a process, its session can already read as -1.
  if (f[0] === "Z" || f[0] === "X") {
    return undefined;
  }
  const start = f[19];
  if (!stat.startsWith(`${pid} (`) || !start || ![f[1], f[3], start].every((n) => /^\d+$/.test(n ?? ""))) {
    throw new Error(`cannot read process ${pid}'s stat`);
  }
  return { start, parent: Number(f[1]), session: Number(f[3]) };
};

// Herdr may have unlinked its socket already. Require a whole entry and a
// path below the lease with no link (even a dangling one) or .. on the way.
const socketIn = (environ: string, folder: string, root: string) => {
  const prefix = `HC_TERMINAL_SOCKET=${folder}/`;
  return environ
    .split("\0")
    .slice(0, -1)
    .some((entry) => {
      if (!entry.startsWith(prefix)) {
        return false;
      }
      // The same spelling can name another folder in a container.
      let path = `${root}${folder}`;
      const id = fileId(path);
      if (!id) {
        throw new Error("cannot identify the scratch folder of a Herdr socket");
      }
      if (id !== fileId(folder)) {
        return false;
      }
      for (const part of entry.slice(prefix.length).split("/")) {
        path += `/${part}`;
        if (
          !part ||
          part === "." ||
          part === ".." ||
          lstatSync(Buffer.from(path, "latin1"), { throwIfNoEntry: false })?.isSymbolicLink()
        ) {
          return false;
        }
      }
      return true;
    });
};

const runningIn = (proc: string): ReadonlyArray<Running> =>
  readdirSync(proc)
    .filter((name) => /^[1-9][0-9]*$/.test(name))
    .map(Number)
    .sort((a, b) => a - b)
    .flatMap((pid) => {
      const stat = statOf(proc, pid);
      if (!stat) {
        return [];
      }
      const isStill = () => statOf(proc, pid)?.start === stat.start;
      return {
        pid,
        ...stat,
        at: Effect.sync(() =>
          look(() => {
            const cwd = `${proc}/${pid}/cwd`;
            return lstatSync(cwd).uid === process.geteuid?.()
              ? { folder: readlinkSync(cwd, "latin1"), name: readFileSync(`${proc}/${pid}/comm`) }
              : undefined;
          }),
        ),
        still: Effect.sync(isStill),
        scratch: (folder, signal) => {
          if (signal && proc !== "/proc") {
            throw new Error("cannot signal a scratch process from a test listing");
          }
          const dir = `${proc}/${pid}`;
          return look(() => {
            const mine = () => statSync(dir).uid === process.geteuid?.();
            if (!mine()) {
              if (signal) {
                throw new Error(`process ${pid} changed owner`);
              }
              return undefined;
            }
            // Skip non-dumpable processes only on discovery. Losing access to a
            // previous match is not evidence that it left the lease.
            const cwd = look(() => readlinkSync(`${dir}/cwd`, "latin1"), signal ? ended : undefined);
            const inside = cwd === folder || cwd?.startsWith(`${folder}/`);
            const env = inside ? "" : look(() => readFileSync(`${dir}/environ`, "latin1"), signal ? ended : undefined);
            const matches = inside || (env && socketIn(env, folder, proc === "/proc" ? `${dir}/root` : ""));
            if (!matches && !signal) {
              return undefined;
            }
            const name = readFileSync(`${dir}/comm`);
            const own = mine();
            const now = statOf(proc, pid, true);
            if (!now) {
              return undefined;
            }
            if (!own || now.start !== stat.start || (!matches && (cwd === undefined || env === undefined))) {
              throw new Error(`process ${pid} changed during scratch cleanup`);
            }
            return matches && (!signal || process.kill(pid, signal)) ? name : undefined;
          }, ended);
        },
        // No pidfd in Node. Keep the final start check and kill synchronous.
        signal: (name) =>
          Effect.sync(() => {
            if (!isStill()) {
              return false;
            }
            try {
              return process.kill(pid, name);
            } catch {
              return false;
            }
          }),
      };
    });

export const ProcessesLinux = Layer.effect(
  Processes,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stat = (pid: number) => fs.readFileString(`/proc/${pid}/stat`);
    // PID's environment, when test -O calls its file yours.
    const environ = (pid: string) =>
      Effect.gen(function* () {
        const yours = Option.getOrUndefined((yield* fs.stat(`/proc/${pid}/environ`)).uid) === process.geteuid?.();
        return yours ? yield* fs.readFile(`/proc/${pid}/environ`) : new Uint8Array();
      }).pipe(Effect.orElseSucceed(() => new Uint8Array()));
    // The entries of PID's environment, a character a byte, and whether they are
    // all of them: an exec can deny the read or cut it short.
    const entries = (pid: string) =>
      Effect.gen(function* () {
        const line = yield* stat(Number(pid));
        // Linux sets startstack (28) after building the environment. Until then
        // even env_start == env_end (50, 51) need not mean empty.
        const [vsize, startcode, startstack, start, end] = [23, 26, 28, 50, 51].map((n) => field(line, n));
        // No address space, or a process Linux hides from us (startcode reads
        // as 1, even outside exec): the lease lock covers a managed one.
        if (end !== undefined && (vsize === "0" || startcode === "1")) {
          return { all: true, found: [] };
        }
        const text = Buffer.from(yield* fs.readFile(`/proc/${pid}/environ`)).toString("latin1");
        const all = startstack !== "0" && text.length === Number(end) - Number(start) && /(^|\0)$/.test(text);
        return { all, found: text.split("\0") };
      }).pipe(Effect.orElseSucceed(() => ({ all: false, found: [] })));
    return Processes.of({
      startTicks: (pid) => Effect.map(stat(pid), (text) => field(text, 22)),
      parent: (pid) => Effect.map(stat(pid), parentPid),
      // An upgrade that removes the binary under a running process leaves its
      // exe link reading "…/pi (deleted)"; it is still that program.
      exe: (pid) => Effect.map(fs.readLink(`/proc/${pid}/exe`), (path) => path.replace(/ \(deleted\)$/, "")),
      cwd: (pid) => fs.realPath(`/proc/${pid}/cwd`),
      // For doctor's scratch check, this process left out, each entry
      // compared whole. One that no NUL ends is none, as for read -d ''.
      inEnvironment: (entry) =>
        Effect.gen(function* () {
          for (const pid of yield* fs.readDirectory("/proc")) {
            const mine = /^[0-9]/.test(pid) && pid !== `${process.pid}` ? yield* environ(pid) : new Uint8Array();
            if (Buffer.concat([Buffer.of(0), mine]).includes(`\0${entry}\0`)) {
              return true;
            }
          }
          return false;
        }).pipe(Effect.orElseSucceed(() => false)),
      tmpdirs: (dirs, except) =>
        Effect.gen(function* () {
          const held = new Set<string>();
          if (!(yield* fs.exists("/proc/self"))) {
            return held;
          }
          const wanted = new Map(dirs.map((dir) => [Buffer.from(`TMPDIR=${dir}`).toString("latin1"), dir]));
          // The pid directory's owner: environ's can change during an exec.
          let unread = yield* Effect.filter(yield* fs.readDirectory("/proc"), (pid) =>
            /^[0-9]/.test(pid) && pid !== `${process.pid}` && pid !== `${except}`
              ? fs.stat(`/proc/${pid}`).pipe(
                  Effect.map((info) => Option.getOrUndefined(info.uid) === process.geteuid?.()),
                  Effect.orElseSucceed(() => false),
                )
              : Effect.succeed(false),
          );
          // Only the unread ones again, so an unrelated exec can finish. One
          // that still runs and stays unread may hold any of them.
          for (let attempt = 0; attempt < 3 && unread.length > 0; attempt++) {
            if (attempt > 0) {
              yield* Effect.sleep("20 millis");
            }
            unread = yield* Effect.filter(unread, (pid) =>
              Effect.gen(function* () {
                const { all, found } = yield* entries(pid);
                for (const entry of found) {
                  const dir = wanted.get(entry);
                  if (dir !== undefined) {
                    held.add(dir);
                  }
                }
                return !all && (yield* fs.exists(`/proc/${pid}`));
              }),
            );
          }
          return unread.length > 0 ? new Set(dirs) : held;
        }).pipe(Effect.orElseSucceed(() => new Set(dirs))),
      held: Effect.try({
        try: () => {
          const mine = readdirSync("/proc").filter(
            (pid) => /^[0-9]+$/.test(pid) && look(() => statSync(`/proc/${pid}`))?.uid === process.geteuid?.(),
          );
          if (mine.length === 0) {
            throw new Error("/proc shows no process of yours");
          }
          const held = new Set<string>();
          for (const pid of mine) {
            const proc = `/proc/${pid}`;
            try {
              heldBy(proc).forEach((id) => held.add(id));
            } catch (error) {
              // One that ended during the look holds nothing any more.
              if (look(() => statSync(proc))) {
                const name = look(() => readFileSync(`${proc}/comm`, "utf8"))?.trim();
                throw new Error(`process ${pid} (${name}): ${reason(error)}`, { cause: error });
              }
            }
          }
          // This process holds files itself.
          if (held.size === 0) {
            throw new Error("/proc shows nothing a process of yours holds");
          }
          return held;
        },
        catch: (error) => new HeldUnknown({ message: reason(error) }),
      }),
      // BERCAIL_PROC_DIR is a test's own /proc.
      running: Config.String("BERCAIL_PROC_DIR").pipe(
        Config.withDefault("/proc"),
        Effect.orDie,
        Effect.map((dir) => {
          const proc = dir || "/proc";
          const all = runningIn(proc);
          // The mount point alone can be an empty folder. Only a fixture can omit us.
          if (proc === "/proc" && !all.some(({ pid }) => pid === process.pid)) {
            throw new Error("/proc does not show cleanup itself");
          }
          return all;
        }),
      ),
      alive,
    });
  }),
);

// source-path is a POSIX pathname. Keep the bytes:
// decoding can strip a BOM or turn two different names into the same string.
import { Buffer, isUtf8 } from "node:buffer";
import type { Stats } from "node:fs";
import { constants } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { open, readFile, stat } from "node:fs/promises";
import { Effect } from "effect";
import { entryAt } from "../../files.ts";
import { readBoundedFile } from "../../runtime.ts";

// test -f and -d: links followed, any failure false.
const is = (path: Buffer, kind: (info: Stats) => boolean) => Effect.promise(() => stat(path).then(kind, () => false));
export const isFile = (path: Buffer) => is(path, (info) => info.isFile());
export const isDir = (path: Buffer) => is(path, (info) => info.isDirectory());
const read = (path: Buffer) => Effect.promise(() => readFile(path).catch(() => undefined));
// "$src/rel" as bash builds it: as written, not normalized.
const under = (dir: Buffer, rel: string) => Buffer.concat([dir, Buffer.from(`/${rel}`)]);

// test -e "$dir/rel".
export const exists = (dir: Buffer, rel: string) => is(under(dir, rel), () => true);
// A tree install.sh deploys from: its install.sh and config/.
export const sourceTree = Effect.fn(function* (dir: Buffer) {
  return dir.length > 0 && (yield* isFile(under(dir, "install.sh"))) && (yield* isDir(under(dir, "config")));
});

// The installer accepts relative paths. Leave ambiguous argv and records we
// cannot read losslessly to Bash, rather than selecting another source.
export const selectSource = Effect.fn(function* (given: string, running: string, record: string, release: string) {
  if ([given, running, record, release].some((path) => path.includes("\uFFFD"))) {
    return undefined;
  }
  let dir = given || running;
  let valid = yield* sourceTree(Buffer.from(dir));
  if (!given && !valid && (yield* isFile(Buffer.from(record)))) {
    const bytes = yield* readBoundedFile(record);
    if (!bytes || !isUtf8(bytes) || bytes.includes(0)) {
      return undefined;
    }
    dir = bytes.toString().replace(/\n$/, "");
    valid = yield* sourceTree(Buffer.from(dir));
  }
  if (!given && !valid) {
    dir = release;
    valid = yield* sourceTree(Buffer.from(dir));
  }
  if (!valid) {
    return { dir, kind: "missing" };
  }
  // Bash -ef follows links and compares device and inode without rounding.
  const sameRelease = yield* Effect.tryPromise(async () => {
    const a = await stat(dir, { bigint: true });
    const b = await stat(release, { bigint: true });
    return a.dev === b.dev && a.ino === b.ino;
  }).pipe(Effect.orElseSucceed(() => false));
  return { dir, kind: sameRelease ? "release" : "tree" };
});

const CHUNK = 64 * 1024;

// A short read is not necessarily EOF. Compare equal-sized blocks until it is.
const fill = async (file: FileHandle, buf: Buffer) => {
  let filled = 0;
  while (filled < buf.length) {
    const { bytesRead } = await file.read(buf, filled, buf.length - filled, null);
    if (bytesRead === 0) {
      break;
    }
    filled += bytesRead;
  }
  return filled;
};

// Compare the open files, not a previous stat of their names. O_NONBLOCK
// prevents a hang if a regular file is replaced with a FIFO before open.
const same = async (a: Buffer, b: Buffer) => {
  let x: FileHandle | undefined;
  let y: FileHandle | undefined;
  try {
    x = await open(a, constants.O_RDONLY | constants.O_NONBLOCK);
    y = await open(b, constants.O_RDONLY | constants.O_NONBLOCK);
    const [sx, sy] = [await x.stat({ bigint: true }), await y.stat({ bigint: true })];
    if (!sx.isFile() || !sy.isFile()) {
      return false;
    }
    if (sx.dev === sy.dev && sx.ino === sy.ino) {
      return true;
    }
    const [bx, by] = [Buffer.alloc(CHUNK), Buffer.alloc(CHUNK)];
    for (;;) {
      const [nx, ny] = [await fill(x, bx), await fill(y, by)];
      if (!bx.subarray(0, nx).equals(by.subarray(0, ny))) {
        return false;
      }
      if (nx < CHUNK) {
        return true;
      }
    }
  } finally {
    await Promise.all([x?.close(), y?.close()]);
  }
};

// $(<PATH) == TEXT, TEXT holding no NUL and not ending in a line break: the
// file's bytes less NULs must be TEXT and then only line breaks. Read a block
// at a time, so a huge file costs no more memory.
const reads = async (path: Buffer, text: Buffer) => {
  let file: FileHandle | undefined;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    if (!(await file.stat()).isFile()) {
      return false;
    }
    const buf = Buffer.alloc(CHUNK);
    let at = 0;
    for (;;) {
      const n = await fill(file, buf);
      for (let i = 0; i < n; i++) {
        const byte = buf[i];
        if (byte === 0) {
          continue;
        }
        if (byte !== (at < text.length ? text[at] : 0x0a)) {
          return false;
        }
        at++;
      }
      if (n < CHUNK) {
        return at >= text.length;
      }
    }
  } finally {
    await file?.close();
  }
};

// Bash's `read -r` drops NULs and stops at the first LF. Don't read the rest
// of a deployment file or block on a regular file replaced by a FIFO.
export const firstLineBuildId = (path: string) =>
  Effect.promise(async () => {
    let file: FileHandle | undefined;
    try {
      if (!(await stat(path)).isFile()) {
        return undefined;
      }
      file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
      if (!(await file.stat()).isFile()) {
        return undefined;
      }
      const buf = Buffer.alloc(4096);
      let line = "";
      while (line.length <= 64) {
        const { bytesRead } = await file.read(buf);
        const part = buf.toString("latin1", 0, bytesRead);
        const end = part.indexOf("\n");
        line += (end < 0 ? part : part.slice(0, end)).replaceAll("\0", "");
        if (end >= 0 || bytesRead === 0) {
          return /^(?:[0-9a-f]{40}|[0-9a-f]{64}|dirty)$/.test(line) ? line : undefined;
        }
      }
      return undefined;
    } catch {
      return undefined;
    } finally {
      await file?.close().catch(() => undefined);
    }
  });

// Doctor can compare commits, never two dirty trees.
export const firstLineSha = (path: string) =>
  firstLineBuildId(path).pipe(Effect.map((id) => (id === "dirty" ? undefined : id)));

// A file that cannot be opened, read or closed reads as something else.
export const readsAs = (path: string, text: Buffer) =>
  Effect.promise(() => reads(Buffer.from(path), text).catch(() => false));

// Only an absent record lets a curl install use its release. A dangling
// link or an unreadable record is a broken install, not a release.
export const installSource = Effect.fn(function* (data: string) {
  const record = `${data}/source-path`;
  const recorded = yield* entryAt(record).pipe(Effect.orElseSucceed(() => true));
  let src = Buffer.from(`${data}/release`);
  if (recorded) {
    // $(<file): drop NUL bytes and the line breaks at the end.
    const bytes = ((yield* readBoundedFile(record)) ?? Buffer.alloc(0)).filter((byte) => byte !== 0);
    let end = bytes.length;
    while (end > 0 && bytes[end - 1] === 0x0a) {
      end--;
    }
    src = Buffer.from(bytes.buffer, bytes.byteOffset, end);
  }
  const valid = src[0] === 0x2f && (yield* sourceTree(src));
  return { src: valid ? src : undefined, invalid: recorded && !valid ? record : undefined };
});

// bercail's copy of SHIPPED: the source tree SRC's
// when it is a regular file, else SAVED. Its bytes, or none.
export const shippedBytes = Effect.fn(function* (src: Buffer | undefined, shipped: string, saved: string) {
  const copy = src === undefined ? undefined : under(src, shipped);
  if (copy !== undefined && (yield* isFile(copy))) {
    return yield* read(copy);
  }
  const fallback = Buffer.from(saved);
  return (yield* isFile(fallback)) ? yield* read(fallback) : undefined;
});

// INSTALLED against SHIPPED, its copy in the source tree SRC, byte for byte.
export const installedState = Effect.fn(function* (installed: string, src: Buffer | undefined, shipped: string) {
  const path = Buffer.from(installed);
  if (!(yield* isFile(path))) {
    return "missing";
  }
  if (src === undefined) {
    return "ok";
  }
  const copy = under(src, shipped);
  if (!(yield* isFile(copy))) {
    return "ok";
  }
  // cmp -s: a file that cannot be opened, read or closed differs.
  return (yield* Effect.promise(() => same(copy, path).catch(() => false))) ? "ok" : "stale";
});

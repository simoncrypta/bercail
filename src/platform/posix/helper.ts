// Bash's doctor_helper reads source-path as a POSIX pathname. Keep the bytes:
// decoding can strip a BOM or turn two different names into the same string.
import { Buffer } from "node:buffer";
import type { Stats } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { Effect } from "effect";

// test -f and -d: links followed, any failure false.
const is = (path: Buffer, kind: (info: Stats) => boolean) => Effect.promise(() => stat(path).then(kind, () => false));
const isFile = (path: Buffer) => is(path, (info) => info.isFile());
const isDir = (path: Buffer) => is(path, (info) => info.isDirectory());
const read = (path: Buffer) => Effect.promise(() => readFile(path).catch(() => undefined));
// "$src/rel" as bash builds it: as written, not normalized.
const under = (dir: Buffer, rel: string) => Buffer.concat([dir, Buffer.from(`/${rel}`)]);

// The tree the installed files came from, or none.
const installSource = Effect.fn(function* (data: string) {
  const record = Buffer.from(`${data}/source-path`);
  // $(<file): NUL bytes and the line breaks at the end dropped; empty when it
  // cannot be read.
  let src = Buffer.from(`${data}/release`);
  if (yield* isFile(record)) {
    const bytes = Buffer.from(((yield* read(record)) ?? Buffer.alloc(0)).filter((byte) => byte !== 0));
    let end = bytes.length;
    while (end > 0 && bytes[end - 1] === 0x0a) {
      end--;
    }
    src = bytes.subarray(0, end);
  }
  const tree = src.length > 0 && (yield* isFile(under(src, "install.sh"))) && (yield* isDir(under(src, "config")));
  return tree ? src : undefined;
});

// INSTALLED against its source's copy, byte for byte. DATA is bercail's share
// folder, where source-path and a curl install's release are.
export const helperState = Effect.fn(function* (installed: string, data: string) {
  const path = Buffer.from(installed);
  if (!(yield* isFile(path))) {
    return { state: "missing" } as const;
  }
  const src = yield* installSource(data);
  if (src === undefined) {
    return { state: "uncompared" } as const;
  }
  const shipped = under(src, "config/worktrunk/herdr-layout.sh");
  if (!(yield* isFile(shipped))) {
    return { state: "current" } as const;
  }
  // cmp -s: a file that cannot be read differs.
  const [a, b] = [yield* read(shipped), yield* read(path)];
  return a !== undefined && b !== undefined && a.equals(b)
    ? ({ state: "current" } as const)
    : ({ state: "stale", source: src } as const);
});

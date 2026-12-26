// The file reads and writes of the old bercail, through Effect's FileSystem,
// failing with the message Node's own call gave.
import { dirname } from "node:path";
import { Effect, FileSystem, Predicate, Schema } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { parseJson } from "./json.ts";

export class FileError extends Schema.TaggedError<FileError>()("FileError", {
  message: Schema.String,
}) {}

// Node's message ("ENOENT: no such file or directory, open '…'"), which
// Effect keeps as the cause.
export const nodeMessage = (error: PlatformError): string =>
  Predicate.hasProperty(error.cause, "message") ? String(error.cause.message) : error.message;

const attempt = <A>(effect: Effect.Effect<A, PlatformError, FileSystem.FileSystem>) =>
  Effect.mapError(effect, (error) => new FileError({ message: nodeMessage(error) }));

const fs = FileSystem.FileSystem;

// existsSync: any failure is no file.
export const exists = (path: string) => fs.use((f) => f.exists(path)).pipe(Effect.orElseSucceed(() => false));

// Whether anything is at path, a dangling link too: lstat, not stat.
export const entryAt = (path: string) =>
  fs
    .use((f) => f.lstat(path))
    .pipe(
      Effect.as(true),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(false),
      ),
      attempt,
    );

export const readText = (path: string) => attempt(fs.use((f) => f.readFileString(path)));

export const readJson = (path: string) => Effect.flatMap(readText(path), parseJson);

export const writeText = (
  path: string,
  data: string,
  options?: { readonly mode?: number; readonly flag?: "wx" | "a" },
) => attempt(fs.use((f) => f.writeFileString(path, data, options)));

export const makeDirectory = (path: string, options: { readonly recursive?: boolean; readonly mode?: number }) =>
  attempt(fs.use((f) => f.makeDirectory(path, options)));

export const rename = (from: string, to: string) => attempt(fs.use((f) => f.rename(from, to)));

export const remove = (path: string, options?: { readonly recursive?: boolean }) =>
  attempt(fs.use((f) => f.remove(path, options)));

export const readDirectory = (path: string) => attempt(fs.use((f) => f.readDirectory(path)));

export const directoryEntries = (path: string) => attempt(fs.use((f) => f.readDirectoryEntries(path)));

export const realPath = (path: string) => attempt(fs.use((f) => f.realPath(path)));

// An optional source can be absent, but not behind a broken link. Both give ENOENT.
export const sourceExists = (path: string) =>
  Effect.gen(function* () {
    let at = path;
    while (!(yield* entryAt(at))) {
      at = dirname(at);
    }
    yield* realPath(at);
    return at === path;
  });

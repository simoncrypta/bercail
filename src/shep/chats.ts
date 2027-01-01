// A Pi session can span several conversations, and a rollover can split one.
import { basename } from "node:path";
import { Effect, FileSystem, Stream } from "effect";
import { FileError, nodeMessage } from "../files.ts";
import { byBytes, isJsonObject, jsonLine } from "../json.ts";
import { cut, flat, stateDir } from "./context.ts";

const GAP = 30 * 60_000;
const safeId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9](?:[\w.-]*[A-Za-z0-9])?$/.test(id);
type Entry = { ms: number; id: string; topic: string; parent: string | undefined };

const userText = (content: unknown) => {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .flatMap((block) =>
      isJsonObject(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : [],
    )
    .join("\n");
};

// Keep only a short preview per typed entry, never the tools or replies.
const readSession = (path: string, entries: Map<string, Entry>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    let session: string | undefined;
    let parent: string | undefined;
    yield* fs.stream(path).pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.zipWithIndex,
      Stream.runForEach(([line, index]) =>
        Effect.gen(function* () {
          const row = yield* jsonLine(line);
          if (!isJsonObject(row) || !safeId(row.id)) {
            return;
          }
          if (index === 0 && row.type === "session") {
            session = row.id;
            if (typeof row.parentSession === "string") {
              parent = basename(row.parentSession);
            }
            return;
          }
          if (!session || row.type !== "message" || typeof row.timestamp !== "string") {
            return;
          }
          const message = row.message;
          if (!isJsonObject(message) || message.role !== "user") {
            return;
          }
          const ms = Date.parse(row.timestamp);
          const text = flat(userText(message.content).replaceAll(/[\p{Cf}\p{Cs}]/gu, ""));
          // Like conversation() in shep/pi/compaction.ts, skip seeds and desk messages in the user role.
          if (!Number.isFinite(ms) || !text || /^(?:bercail rollover \(|<hc from=)/.test(text)) {
            return;
          }
          entries.set(`${basename(path)}:${row.id}`, {
            ms,
            id: `${session}:${row.id}`,
            topic: cut(text, 72),
            parent: parent && `${parent}:${row.id}`,
          });
        }),
      ),
    );
  });

export const shepChats = Effect.gen(function* () {
  const dir = `${yield* stateDir}/pi-sessions`;
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.lstat(dir).pipe(
    Effect.catchIf(
      (e) => e.reason._tag === "NotFound",
      () => Effect.undefined,
    ),
  );
  const entries = new Map<string, Entry>();
  if (root) {
    if (root.type !== "Directory") {
      return yield* new FileError({ message: `expected a directory at ${dir}, not a link or file` });
    }
    // Discuss forks live elsewhere. Never follow links, including parentSession in a rollover header.
    const files = (yield* fs.readDirectoryEntries(dir)).filter((f) => f.type === "File" && f.name.endsWith(".jsonl"));
    for (const { name } of files.sort((a, b) => byBytes(a.name, b.name))) {
      yield* readSession(`${dir}/${name}`, entries);
    }
  }
  // Pi forks copy entries with the same ID and timestamp. Check after the scan
  // so a fork listed before its parent still keeps the original conversation ID.
  const typed = Array.from(entries.values()).filter((e) => !e.parent || entries.get(e.parent)?.ms !== e.ms);
  if (!typed.length) {
    return "No Shep conversations.";
  }

  const groups: Array<{ first: Entry; last: number; count: number }> = [];
  for (const entry of typed.sort((a, b) => a.ms - b.ms)) {
    const current = groups.at(-1);
    if (!current || entry.ms - current.last > GAP) {
      groups.push({ first: entry, last: entry.ms, count: 1 });
    } else {
      current.last = entry.ms;
      current.count++;
    }
  }
  return groups
    .toReversed()
    .map(({ first, count }) => {
      const date = new Date(first.ms).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
      return `${date}  ${first.id}  ${count} message${count === 1 ? "" : "s"}  ${first.topic}`;
    })
    .join("\n");
}).pipe(Effect.catchTag("PlatformError", (error) => Effect.fail(new FileError({ message: nodeMessage(error) }))));

// A Pi session can span several conversations, and a rollover can split one.
import { basename } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { Effect, FileSystem, Stream } from "effect";
import { FileError, nodeMessage } from "../files.ts";
import { byBytes, isJsonObject, jsonLine } from "../json.ts";
import { cut, flat, stateDir } from "./context.ts";

const GAP = 30 * 60_000;
const safeId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9](?:[\w.-]*[A-Za-z0-9])?$/.test(id);
type Turn = { replies: Map<string, { ms: number; text: string }>; working: boolean };
type Entry = { ms: number; id: string; text: string; parent: string | undefined; turn: Turn | undefined };

const messageText = (content: unknown) => {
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

const printable = (text: string) =>
  stripVTControlCharacters(text)
    .replaceAll(/(?![\n\t])[\p{Cc}\p{Cf}\p{Cs}]/gu, "")
    .trimEnd();

// Keep replies with the typed message they answer, and only a short preview when listing.
const readSession = (path: string, entries: Map<string, Entry>, transcript: boolean) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    let session: string | undefined;
    let parent: string | undefined;
    const turns = new Map<string, Turn>();
    let turn: Turn | undefined;
    yield* fs.stream(path).pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.zipWithIndex,
      Stream.runForEach(([line, index]) =>
        Effect.gen(function* () {
          const row = yield* jsonLine(line);
          if (!isJsonObject(row)) {
            return;
          }
          if (index === 0 && row.type === "session" && safeId(row.id)) {
            session = row.id;
            if (typeof row.parentSession === "string") {
              parent = basename(row.parentSession);
            }
            return;
          }
          // /tree can append a reply to an earlier branch. Only linear logs omit parentId.
          if (transcript && row.parentId !== undefined) {
            turn = typeof row.parentId === "string" ? turns.get(row.parentId) : undefined;
          }
          const message = row.type === "message" && isJsonObject(row.message) ? row.message : undefined;
          const custom = row.type === "custom_message" ? row : message;
          if (custom?.customType === "bercail-desk-event") {
            turn = undefined;
          } else if (turn && message?.role === "assistant") {
            turn = { replies: turn.replies, working: message.stopReason === "toolUse" };
            const reply = printable(messageText(message.content));
            if (reply && safeId(row.id) && typeof row.timestamp === "string") {
              turn.replies.set(`${row.id}:${row.timestamp}`, { ms: Date.parse(row.timestamp), text: reply });
            }
          } else if (session && message?.role === "user") {
            const raw = messageText(message.content);
            const text = flat(raw.replaceAll(/[\p{Cf}\p{Cs}]/gu, ""));
            const ms = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : Number.NaN;
            // As in compaction.ts, desk messages mid-run don't end a turn.
            if (/^(?:bercail rollover \(|<hc from=)/.test(text)) {
              turn = turn?.working ? turn : undefined;
            } else if (safeId(row.id) && Number.isFinite(ms) && text) {
              turn = transcript ? { replies: new Map(), working: false } : undefined;
              entries.set(`${basename(path)}:${row.id}`, {
                ms,
                id: `${session}:${row.id}`,
                text: transcript ? printable(raw) : cut(text, 72),
                parent: parent && `${parent}:${row.id}`,
                turn,
              });
            } else {
              turn = undefined;
            }
          }
          if (turn && typeof row.id === "string") {
            turns.set(row.id, turn);
          }
        }),
      ),
    );
  });

const chats = Effect.fn(function* (id: string | undefined) {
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
      yield* readSession(`${dir}/${name}`, entries, id !== undefined);
    }
  }
  // Pi forks copy entries with the same ID and timestamp. Check after the scan
  // so a fork listed before its parent still keeps the original conversation ID.
  const typed: Array<Entry> = [];
  const parentOf = (entry: Entry) => (entry.parent ? entries.get(entry.parent) : undefined);
  for (const entry of entries.values()) {
    const parent = parentOf(entry);
    if (parent?.ms !== entry.ms) {
      typed.push(entry);
    } else if (entry.turn) {
      // A fork can add a new reply to a copied question, even several forks deep.
      for (const [key, reply] of entry.turn.replies) {
        let copy: Entry | undefined = parent;
        while (copy?.ms === entry.ms && copy.turn && !copy.turn.replies.has(key)) {
          copy.turn.replies.set(key, reply);
          copy = parentOf(copy);
        }
      }
    }
  }
  if (!typed.length && id === undefined) {
    return "No Shep conversations.";
  }

  const lines: Array<string> = [];
  const groups: Array<{ first: Entry; last: number; count: number }> = [];
  for (const entry of typed.sort((a, b) => a.ms - b.ms)) {
    const current = groups.at(-1);
    if (!current || entry.ms - current.last > GAP) {
      groups.push({ first: entry, last: entry.ms, count: 1 });
    } else {
      current.last = entry.ms;
      current.count++;
    }
    if (entry.turn && groups.at(-1)?.first.id === id) {
      const replies = Array.from(entry.turn.replies.values()).sort((a, b) => a.ms - b.ms);
      lines.push(`You: ${entry.text}`, ...replies.map((reply) => `Shep: ${reply.text}`));
    }
  }
  if (id !== undefined) {
    if (!lines.length) {
      return yield* new FileError({ message: "Conversation not found. Run bercail shep chats to list conversations." });
    }
    return lines.join("\n\n");
  }
  return groups
    .toReversed()
    .map(({ first, count }) => {
      const date = new Date(first.ms).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
      return `${date}  ${first.id}  ${count} message${count === 1 ? "" : "s"}  ${first.text}`;
    })
    .join("\n");
});

export const shepChats = (id: string | undefined) =>
  chats(id).pipe(
    Effect.catchTag("PlatformError", (error) => Effect.fail(new FileError({ message: nodeMessage(error) }))),
  );

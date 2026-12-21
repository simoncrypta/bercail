// Shep's inbox: each desk event is a file there, whole (a temp file, then a
// rename), never read half done. Shep's Pi extension hands them to the running
// session (shep/pi/inbox.ts), and they wait there while Shep is not running.
// Beside it, source-state.json: the desks as last seen, a current projection
// Shep reconciles from, never an event.
import { randomBytes } from "node:crypto";
import { posix } from "node:path";
import { Clock, Console, Effect, FileSystem } from "effect";
import { Paths } from "../platform/capabilities.ts";
import type { DeskInfo, Json, SpaceInfo } from "./lookups.ts";
import { text } from "./lookups.ts";

const SCHEMA = "bercail.agent_status/v2";

export type Kind = "finished" | "blocked" | "cut";

export interface Agent {
  readonly address: string;
  readonly app: string | null;
  readonly status: string;
  readonly previous_status: string | null;
  readonly title: string | null;
  readonly role: "desk" | "shep-bg";
  // hc's turn, which goes up each time the status leaves working: it tells a
  // desk's finishes apart when Shep reconciles.
  readonly turn: number;
  // The name of a block's prompt (blockedPrompt): it tells a desk's blocks
  // apart when Shep reconciles. Only on a block that has one.
  readonly block?: string;
}

// The inbox, once Shep has made it on its first start; before that, none.
export const inboxDir = Effect.gen(function* () {
  const paths = yield* Paths;
  const inbox = paths.join(paths.bstackState ?? paths.state, "shep", "inbox");
  const isDir = yield* FileSystem.FileSystem.use((fs) => fs.stat(inbox)).pipe(
    Effect.map((info) => info.type === "Directory"),
    Effect.orElseSucceed(() => false),
  );
  return isDir ? inbox : undefined;
});

// date -u +%Y-%m-%dT%H:%M:%SZ
export const isoNow = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z"));

// The line Shep reads first: the issue and its title, then who finished.
export const eventText = (kind: Kind, agent: Agent, space: SpaceInfo, desk: DeskInfo): string => {
  const rawTitle = text(desk.issue_title ?? "");
  const title = rawTitle.endsWith(".") ? rawTitle.slice(0, -1) : rawTitle;
  const issue = text(desk.issue ?? "");
  const where =
    (agent.role === "shep-bg" ? "Background Shep " : "Desk ") +
    agent.address +
    (space.name === null ? "" : ` (${space.name})`);
  const lead =
    issue === "" ? "" : title === "" ? `${issue}. ` : `${issue}: ${title}${title.endsWith("…") ? " " : ". "}`;
  return (
    lead + where + (kind === "blocked" ? " is blocked." : kind === "cut" ? " had its turn cut mid-tool." : " finished.")
  );
};

// The event Shep reads. `sink` is always "shep", kept so the schema is unchanged.
const payload = (kind: Kind, agent: Agent, space: SpaceInfo, desk: DeskInfo, eventId: string) =>
  Effect.map(isoNow, (at) => ({
    source: "bercail",
    schema: SCHEMA,
    kind,
    sink: "shep",
    at,
    event_id: eventId,
    agent,
    space,
    desk,
    text: eventText(kind, agent, space, desk),
  }));

// tr -c 'A-Za-z0-9._-' '_', byte by byte as tr reads UTF-8.
export const fileSafe = (name: string) =>
  Array.from(Buffer.from(name, "utf8"), (byte) =>
    /[A-Za-z0-9._-]/.test(String.fromCharCode(byte)) ? String.fromCharCode(byte) : "_",
  ).join("");

// A file written whole into dir as name: a private temp file beside it, then a
// rename. Its name is appended to dir as written: a .. after a link is the kernel's.
export const writeWhole = (dir: string, prefix: string, target: string, data: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const tmp = `${dir}/${prefix}${randomBytes(6).toString("hex")}`;
    yield* fs.writeFileString(tmp, data, { mode: 0o600, flag: "wx" });
    yield* fs.rename(tmp, target).pipe(Effect.tapError(() => fs.remove(tmp).pipe(Effect.ignore)));
  });

// Queue one event. Its file is named after the event id less the follower's
// pid, so two followers that see the same change in the same second write one
// file, and one already delivered is not queued again.
export const enqueue = (kind: Kind, agent: Agent, space: SpaceInfo, desk: DeskInfo, eventId: string) =>
  Effect.gen(function* () {
    const inbox = yield* inboxDir;
    if (inbox === undefined) {
      return;
    }
    const fs = yield* FileSystem.FileSystem;
    const cut = eventId.lastIndexOf(":");
    const name = `${fileSafe(cut < 0 ? eventId : eventId.slice(0, cut))}.json`;
    const target = `${inbox}/${name}`;
    const there = (path: string) => fs.exists(path).pipe(Effect.orElseSucceed(() => false));
    if ((yield* there(target)) || (yield* there(`${posix.dirname(inbox)}/delivered/${name}`))) {
      return;
    }
    const event = yield* payload(kind, agent, space, desk, eventId);
    yield* fs.makeDirectory(inbox, { recursive: true }).pipe(
      Effect.andThen(writeWhole(inbox, ".event.", target, `${JSON.stringify(event)}\n`)),
      Effect.catch(() => Console.error(`bercail notify: could not queue the desk event for Shep in ${inbox}`)),
    );
  });

// One desk's row in source-state.json: where it is and what it is doing, no
// desk-authored text (title, issue title, result).
export interface SourceRow {
  readonly observed_at: string;
  readonly agent: {
    readonly address: string;
    readonly app: string | null;
    readonly status: string;
    readonly role: Agent["role"];
    readonly turn: number;
    readonly block?: string;
  };
  readonly space: SpaceInfo;
  readonly desk: { readonly branch: Json; readonly issue: Json; readonly stage: Json; readonly harness: Json };
}

// The desks as last seen, sorted by address, beside the inbox.
export const writeSourceState = (rows: Iterable<SourceRow>, observedAt: string) =>
  Effect.gen(function* () {
    const inbox = yield* inboxDir;
    if (inbox === undefined) {
      return;
    }
    // By code point, as jq sorts: UTF-8 bytes order the same way, UTF-16 units do not.
    const desks = [...rows].sort((a, b) => Buffer.compare(Buffer.from(a.agent.address), Buffer.from(b.agent.address)));
    const state = {
      source: "bercail",
      schema: "bercail.source_state/v1",
      kind: "reconciliation",
      observed_at: observedAt,
      history_gap: true,
      possibly_stale: true,
      desks,
    };
    const dir = posix.dirname(inbox);
    yield* writeWhole(dir, ".source-state.", `${dir}/source-state.json`, `${JSON.stringify(state)}\n`).pipe(
      Effect.catch(() =>
        Console.error(`bercail notify: could not write the source observation for Shep in ${inbox}/..`),
      ),
    );
  });

// What the follower reads about a desk: its space, its checkout's branch and
// handoff, and the prompt it is blocked on. Every lookup gives nothing when a
// program or file is missing or unreadable, never an error: one desk must not
// stop the follower.
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { Effect, FileSystem, Schema } from "effect";
import { bin } from "../dispatch/host.ts";
import { jsonOf } from "../json.ts";
import { Paths, Proc } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";

export type Json = Schema.Json;
type JsonObject = Schema.JsonObject;

export const isObject = (value: Json | undefined): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// jq's `a // b`: b when a is missing, null or false.
export const or = <T>(value: Json | undefined, fallback: T): Json | T =>
  value === undefined || value === null || value === false ? fallback : value;

// jq -r's text of a value: a string as it is, anything else as JSON.
export const text = (value: Json): string => (typeof value === "string" ? value : JSON.stringify(value));

export const isArray = (value: Json | undefined): value is Schema.JsonArray => Array.isArray(value);

// value.key, where jq read a field of a value it had not checked.
export const at = (value: Json | undefined, key: string): Json | undefined =>
  isObject(value) ? value[key] : undefined;

const isJson = Schema.is(Schema.Json);

// One JSON value, as jq read it, or none.
export const parse = (out: string, reviver?: Parameters<typeof JSON.parse>[1]): Json | undefined => {
  try {
    const value: unknown = JSON.parse(out, reviver);
    return isJson(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

// A program's stdout when it exits 0, as a pipe under pipefail read it; else "".
const output = (command: string, args: ReadonlyArray<string>) =>
  Effect.flatMap(Proc, (proc) => proc.run(command, args)).pipe(
    Effect.map((result) => (result.exitCode === 0 ? result.stdout : "")),
    Effect.orElseSucceed(() => ""),
  );

// hc's JSON answer, or nothing.
export const hc = (...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    return parse(yield* output(yield* bin("hc"), args));
  });

const isDirectory = (path: string) =>
  FileSystem.FileSystem.use((fs) => fs.stat(path)).pipe(
    Effect.map((info) => info.type === "Directory"),
    Effect.orElseSucceed(() => false),
  );

const readFile = (path: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(path)).pipe(Effect.orElseSucceed(() => undefined));

const nullIfEmpty = (value: string) => (value === "" ? null : value);

// The space's name: the Herdr app's, else (no window here) the one bercail
// gave the Shell it made for that space through hc.
const spaceName = (id: string) =>
  Effect.gen(function* () {
    const app = (yield* variable("HERDR_APP_BIN")) || "herdr-app";
    const spaces = at(parse(yield* output(app, ["ls"])), "spaces");
    const space = isArray(spaces) ? spaces.find((s) => at(s, "id") === id) : undefined;
    const name = at(space, "name");
    if (name !== undefined && text(name) !== "") {
      return text(name).split("\n")[0];
    }
    const terminals = at(yield* hc("ls", "--json", "--label", `herdr.space=${id}`), "terminals");
    const shell = or(at(isArray(terminals) ? terminals[0] : undefined, "address"), "");
    if (shell === "") {
      return "";
    }
    return text(or(at(at(yield* hc("get", text(shell), "--json"), "labels"), "bercail.space_name"), ""));
  });

// A desk's space: its id, its name, and its checkout: the repo (its main
// worktree's folder name) and whether this is a linked worktree.
export const spaceInfo = (id: string, path: string) =>
  Effect.gen(function* () {
    const name = id === "" ? "" : yield* spaceName(id);
    let repo = "";
    let linked = false;
    if (path !== "" && (yield* isDirectory(path))) {
      const list = yield* output("git", ["-C", path, "worktree", "list", "--porcelain"]);
      const main =
        list
          .split("\n")
          .find((line) => line.startsWith("worktree "))
          ?.slice("worktree ".length) ?? "";
      if (main !== "") {
        repo = posix.basename(main);
      }
      linked = main !== "" && main !== path;
    }
    return {
      id: nullIfEmpty(id),
      name: nullIfEmpty(name),
      repo: nullIfEmpty(repo),
      checkout_path: nullIfEmpty(path),
      linked,
    };
  });

export type SpaceInfo = Effect.Success<ReturnType<typeof spaceInfo>>;

const handoffsFile = Effect.map(Paths, (paths) => paths.join(paths.bstackState ?? paths.state, "handoffs.jsonl"));

// The last handoff record for path. jq skips values it cannot index and
// stops at the first parse error.
const handoffFor = (path: string) =>
  Effect.gen(function* () {
    const records = yield* readFile(yield* handoffsFile);
    let found: JsonObject = {};
    for (const line of (records ?? "").split("\n")) {
      if (/^[ \t\r]*$/.test(line)) {
        continue;
      }
      // The file read already stripped the only BOM jq allows.
      if (line.startsWith("\uFEFF")) {
        break;
      }
      const record = yield* jsonOf(line);
      if (record === undefined) {
        break;
      }
      if (isObject(record) && record.path === path) {
        found = record;
      }
    }
    return found;
  });

// The headless run's result in the checkout, the fields Shep reads, its summary
// cut to 500 characters; null when there is none or it is not one.
const resultIn = (path: string) =>
  Effect.gen(function* () {
    const read = parse((yield* readFile(posix.join(path, ".bercail/handoff-result.json"))) ?? "");
    // jq read a field of null as null, so a file holding null is an empty result.
    const result = read === null ? {} : read;
    if (!isObject(result)) {
      return null;
    }
    const summary = or(result.summary, "");
    let cut: Json;
    if (typeof summary === "string") {
      cut = Array.from(summary).slice(0, 500).join("");
    } else if (isArray(summary)) {
      cut = summary.slice(0, 500);
    } else {
      return null;
    }
    const field = (key: string) => result[key] ?? null;
    const fields = { status: field("status"), summary: cut, session_id: field("session_id"), issue: field("issue") };
    return or(result.provider_error, false) === false
      ? fields
      : {
          ...fields,
          provider_error: field("provider_error"),
          reason: field("reason"),
          completion: field("completion"),
          prior_result: field("prior_result"),
        };
  });

// Branch, beads issue, stage, harness, and headless result for a checkout.
// The terminal's bercail.issue labels name its job: a handoff record or result
// for another issue in the same folder (a background Shep in a main checkout)
// is not this desk's.
export const deskInfo = (path: string, agent: string, issue = "", issueTitle = "") =>
  Effect.gen(function* () {
    let branch = "";
    let handoff: JsonObject = {};
    let result: JsonObject | null = null;
    if (path !== "" && (yield* isDirectory(path))) {
      branch = (yield* output("git", ["-C", path, "symbolic-ref", "--quiet", "--short", "HEAD"])).trimEnd();
      handoff = yield* handoffFor(path);
      result = yield* resultIn(path);
    }
    const mine = (record: JsonObject) => issue === "" || or(record.issue, "") === issue;
    const h = mine(handoff) ? handoff : {};
    const r =
      result !== null && mine(result)
        ? Object.fromEntries(Object.entries(result).filter(([key]) => key !== "issue"))
        : null;
    return {
      branch: branch === "" ? or(h.branch, null) : branch,
      issue: issue === "" ? or(h.issue, null) : issue,
      issue_title: issueTitle === "" ? or(h.issue_title, null) : issueTitle,
      stage: or(h.stage, null),
      harness: or(h.harness, agent === "" ? null : agent),
      result: r,
    };
  });

export type DeskInfo = Effect.Success<ReturnType<typeof deskInfo>>;

// The desk's record and the lines of the Pi session it names; undefined when
// the record names no session file for this folder.
const deskSession = (address: string, cwd: string) =>
  Effect.gen(function* () {
    const paths = yield* Paths;
    const record = parse((yield* readFile(paths.join(paths.state, "desk-sessions", `${address}.json`))) ?? "");
    const file = at(record, "session_file");
    if (typeof file !== "string" || at(record, "cwd") !== cwd) {
      return undefined;
    }
    return { record, lines: ((yield* readFile(file)) ?? "").split("\n") };
  });

// The tool use a desk's Pi session ends on with a call that has no result
// after it, as <session>.<entry id>, and the pid the desk record names. A
// message that stopped aborted or on an error runs no calls. Undefined when
// the session does not end so, or the record names no session file for this
// folder.
export const cutToolCall = (address: string, cwd: string) =>
  Effect.gen(function* () {
    const found = yield* deskSession(address, cwd);
    if (found === undefined) {
      return undefined;
    }
    const { record, lines } = found;
    const answered = new Set<Json | undefined>();
    for (let i = lines.length - 1; i >= 0; i--) {
      const entry = parse(lines[i]);
      const message = at(entry, "message");
      if (at(entry, "type") !== "message") {
        continue;
      }
      if (at(message, "role") === "toolResult") {
        answered.add(at(message, "toolCallId"));
        continue;
      }
      const content = at(message, "content");
      const id = at(entry, "id");
      const cut =
        at(message, "role") === "assistant" &&
        at(message, "stopReason") === "toolUse" &&
        isArray(content) &&
        content.some((c) => at(c, "type") === "toolCall" && !answered.has(at(c, "id")));
      return cut && typeof id === "string"
        ? { call: `${text(or(at(record, "session"), ""))}.${id}`, pid: at(record, "pid") }
        : undefined;
    }
    return undefined;
  });

// How the guard's refusal starts when its file changed and Pi reloads it once
// the turn ends (staleGuard in bstack/pi/extensions/guard.ts).
const GUARD_RELOADS = "bercail's guard changed on disk after this Pi loaded it (";

// When the last turn in a desk's Pi session ended, in ms, if it stopped by
// itself right after that refusal: the guard reloads, and the desk goes on.
// Else undefined. The session can be ahead of hc's events, so what the desk did
// since is passed over, but not a message from someone, nor a turn that stopped
// any other way.
export const guardReloadSince = (address: string, cwd: string) =>
  Effect.gen(function* () {
    const lines = (yield* deskSession(address, cwd))?.lines ?? [];
    let ended: number | undefined;
    for (let i = lines.length - 1; i >= 0; i--) {
      const entry = parse(lines[i]);
      const message = at(entry, "type") === "message" ? at(entry, "message") : undefined;
      const role = at(message, "role");
      if (role === "user") {
        return undefined;
      }
      if (ended !== undefined && role === "toolResult") {
        const content = at(message, "content");
        const said = at(isArray(content) ? content[0] : undefined, "text");
        return typeof said === "string" && said.startsWith(GUARD_RELOADS) ? ended : undefined;
      }
      if (role === "assistant" && at(message, "stopReason") !== "toolUse") {
        if (ended !== undefined || at(message, "stopReason") !== "stop") {
          return undefined;
        }
        ended = Date.parse(text(at(entry, "timestamp") ?? ""));
      }
    }
    return undefined;
  });

// The start of a limit pause, in the message Pi reports for it
// (bstack/pi/extensions/fallback.ts): one pause keeps it across its retries.
const LIMIT_PAUSE = /^limit: paused until .*, since (\S+)$/;

// The prompt a blocked desk shows now, as <session>.<screen hash>: the Pi
// session its desk record names for this pid, else the pid. A limit pause is
// named by its start instead: each retry shows a new time. "" when hc gives no
// screen or pid to tell prompts apart; undefined when hc no longer says blocked.
// The prompt names the event, so a prompt that comes back is one file. TERMINAL
// is the desk as an hc get the caller just ran gave it; else hc is asked after
// the screen is read.
export const blockedPrompt = (address: string, terminal?: Json) =>
  Effect.gen(function* () {
    const read = or(at(yield* hc("read", address, "--json"), "text"), "");
    // As $(...) read it: no NUL bytes, no trailing newlines.
    const screen = text(read).replaceAll("\u0000", "").replace(/\n+$/, "");
    const desk = terminal ?? (yield* hc("get", address, "--json"));
    if (at(at(desk, "status"), "state") !== "blocked") {
      return undefined;
    }
    const pid = text(or(at(at(desk, "foreground"), "pid"), or(at(desk, "pid"), "none")));
    if (pid === "") {
      return undefined;
    }
    const pause = LIMIT_PAUSE.exec(text(or(at(at(desk, "status"), "msg"), "")))?.[1];
    if ((screen === "" && pause === undefined) || !/^[0-9]+$/.test(pid)) {
      return "";
    }
    const paths = yield* Paths;
    const record = parse((yield* readFile(paths.join(paths.state, "desk-sessions", `${address}.json`))) ?? "");
    const session = isObject(record) && record.pid === Number(pid) ? text(or(record.session, "")) : "";
    const shown =
      pause === undefined
        ? createHash("sha256").update(screen).digest("hex").slice(0, 16)
        : `limit-${pause.replaceAll(/\D/g, "")}`;
    return `${session || pid}.${shown}`;
  });

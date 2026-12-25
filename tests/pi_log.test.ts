// What bercail reads in the log of a headless Pi run (src/piLog.ts).
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vite-plus/test";
import { readPiLog, readRunLog } from "../src/piLog.ts";

const logOf = (lines: ReadonlyArray<unknown>) => {
  const dir = mkdtempSync(join(tmpdir(), "bercail-pi-log-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "start.log");
  writeFileSync(file, lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n"));
  return file;
};
const reads = (...lines: ReadonlyArray<unknown>) =>
  Effect.runPromise(readRunLog(logOf(lines)).pipe(Effect.provide(NodeServices.layer)));
const ok = { session_id: null, failed: false, usage_limit: false };
const session = (id?: string) => ({ type: "session", version: 3, id });
const turn = (stopReason: string, role = "assistant", errorMessage?: unknown) => ({
  type: "message_end",
  message: { role, stopReason, errorMessage },
});

it("the last assistant turn decides: an error a retry got past is no failure", async () => {
  expect(await reads(session("a"), turn("error"), turn("stop"))).toEqual({ ...ok, session_id: "a" });
  expect(await reads(session("a"), turn("stop"), turn("error"))).toEqual({ ...ok, session_id: "a", failed: true });
  expect(await reads(session("a"), turn("stop"), turn("aborted"))).toEqual({ ...ok, session_id: "a", failed: true });
});

it("only an assistant's message_end is a turn's end", async () => {
  const update = { ...turn("stop"), type: "message_update" };
  expect(await reads(turn("error"), turn("stop", "toolResult"), update)).toEqual({ ...ok, failed: true });
});

it("the session is the first one a header names", async () => {
  expect(await reads(session("a"), session("b"))).toEqual({ ...ok, session_id: "a" });
  expect(await reads(session(), session(""), session("b"))).toEqual({ ...ok, session_id: "b" });
  expect(await reads(session())).toEqual(ok);
});

it("a line that is no event is passed over, and a number past a double's range costs no event", async () => {
  const huge = '{"type":"message_end","tokens":1e999,"message":{"role":"assistant","stopReason":"error"}}';
  expect(await reads("npm warn", '{"type":"sess', "null", "[]", session("a"), "", huge)).toEqual({
    ...ok,
    session_id: "a",
    failed: true,
  });
  expect(await reads()).toEqual(ok);
});

const limit = "You've hit your 5-hour limit · resets 9pm";

it.for([
  limit,
  "You've hit your Fable limit",
  "Claude quota exceeded — rate limit (five_hour) — resets 9pm",
  "You're out of extra usage · resets 6:30pm",
  "You have hit your ChatGPT usage limit. Try again later.",
  "429 subscription_sharing_usage_limit_exceeded",
])("a turn that ends on %s ran into the plan's limit", async (message) => {
  expect(await reads(turn("error", "assistant", message))).toEqual({ ...ok, failed: true, usage_limit: true });
});

it("only the error the last assistant turn ended on is the plan's limit", async () => {
  const limited = turn("error", "assistant", limit);
  const failed = { ...ok, failed: true };
  expect(await reads(turn("error", "assistant", "429 Too many requests: weekly limit unverified"))).toEqual(failed);
  expect(await reads(turn("aborted", "assistant", limit))).toEqual(failed);
  expect(await reads(turn("error", "assistant", { message: limit }))).toEqual(failed);
  expect(await reads(limited, turn("error"))).toEqual(failed);
  expect(await reads(limited, turn("stop"), limit)).toEqual(ok);
  expect(await reads(turn("error", "user", limit), { type: "text", text: limit })).toEqual(ok);
});

it("only a newline ends a line: an event after a carriage return is no event, and one before CRLF is", async () => {
  const error = JSON.stringify(turn("error", "assistant", limit));
  expect(await reads(`progress\r${error}`)).toEqual(ok);
  expect(await reads(error, `progress\r${JSON.stringify(turn("stop"))}`)).toEqual({
    ...ok,
    failed: true,
    usage_limit: true,
  });
  expect(await reads(`${error}\r`, `${JSON.stringify(session("a"))}\r`)).toEqual({
    session_id: "a",
    failed: true,
    usage_limit: true,
  });
});

it("a line longer than one read of the file keeps every character, and a last line needs no newline", async () => {
  // Three bytes a character: whatever comes before them, a read ends inside one.
  const text = "€".repeat(100_000);
  const long = { type: "message_end", message: { role: "assistant", content: [{ type: "text", text }] } };
  const log = readPiLog(logOf([session("a"), long, turn("aborted")])).pipe(Effect.provide(NodeServices.layer));
  expect(await Effect.runPromise(log)).toEqual({ session: "a", stopReason: "aborted", failure: "aborted", text });
});

it("a log that cannot be read fails with Node's own message", async () => {
  const read = readRunLog("/nonexistent/start.log").pipe(Effect.provide(NodeServices.layer));
  await expect(Effect.runPromise(read)).rejects.toThrow(
    "ENOENT: no such file or directory, open '/nonexistent/start.log'",
  );
});

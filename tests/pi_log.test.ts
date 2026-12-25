// What bercail reads in the log of a headless Pi run (src/piLog.ts).
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vite-plus/test";
import { readRunLog } from "../src/piLog.ts";

const reads = (...lines: ReadonlyArray<unknown>) => {
  const dir = mkdtempSync(join(tmpdir(), "bercail-pi-log-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "start.log");
  writeFileSync(file, lines.map((line) => `${typeof line === "string" ? line : JSON.stringify(line)}\n`).join(""));
  return Effect.runPromise(readRunLog(file).pipe(Effect.provide(NodeServices.layer)));
};
const session = (id?: string) => ({ type: "session", version: 3, id });
const turn = (stopReason: string, role = "assistant") => ({ type: "message_end", message: { role, stopReason } });

it("the last assistant turn decides: an error a retry got past is no failure", async () => {
  expect(await reads(session("a"), turn("error"), turn("stop"))).toEqual({ session_id: "a", failed: false });
  expect(await reads(session("a"), turn("stop"), turn("error"))).toEqual({ session_id: "a", failed: true });
  expect(await reads(session("a"), turn("stop"), turn("aborted"))).toEqual({ session_id: "a", failed: true });
});

it("only an assistant's message_end is a turn's end", async () => {
  const update = { ...turn("stop"), type: "message_update" };
  expect(await reads(turn("error"), turn("stop", "toolResult"), update)).toEqual({ session_id: null, failed: true });
});

it("the session is the first header's", async () => {
  expect(await reads(session("a"), session("b"))).toEqual({ session_id: "a", failed: false });
  expect(await reads(session(), session("b"))).toEqual({ session_id: null, failed: false });
});

it("a line that is no event is passed over, and a number past a double's range costs no event", async () => {
  const huge = '{"type":"message_end","tokens":1e999,"message":{"role":"assistant","stopReason":"error"}}';
  expect(await reads("npm warn", '{"type":"sess', "null", "[]", session("a"), "", huge)).toEqual({
    session_id: "a",
    failed: true,
  });
  expect(await reads()).toEqual({ session_id: null, failed: false });
});

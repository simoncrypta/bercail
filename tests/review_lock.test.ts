// review-pr's lock (src/reviewLock.ts), in the format lib/review.sh's _review_lock shares.
import { mkdtempSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { withReviewLock } from "../src/reviewLock.ts";
import { nativeRan } from "./parity_harness.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "review-lock-"));
});
afterEach(() => rmSync(dir, { recursive: true }));

const owner = () => readlinkSync(join(dir, "context.lock"));
const own = (pid: number | string) => symlinkSync(String(pid), join(dir, "context.lock"));
const locked = <A, E>(use: Effect.Effect<A, E>) =>
  nativeRan(withReviewLock(join(dir, "context"), 0.2, "busy", use).pipe(Effect.orElseSucceed(() => "failed")));

it("a free lock, or one whose owner is gone, is held by this process for the work and then removed", async () => {
  for (const before of [undefined, 2 ** 22 + 1]) {
    if (before) own(before);
    expect(await locked(Effect.sync(owner))).toEqual({ value: String(process.pid), stderr: "" });
    expect(readdirSync(dir)).toEqual([]);
  }
  expect((await locked(Effect.fail("no"))).value).toBe("failed");
  expect(readdirSync(dir)).toEqual([]);
});

it("a live owner, or a taker at work, keeps the lock: the work does not run and nothing is removed", async () => {
  let ran = false;
  const work = Effect.sync(() => (ran = true));
  own(process.ppid);
  expect(await locked(work)).toEqual({ value: "failed", stderr: "error: busy\n" });
  expect([owner(), readdirSync(dir)]).toEqual([String(process.ppid), ["context.lock"]]);
  rmSync(join(dir, "context.lock"));
  writeFileSync(join(dir, "context.lock.reap"), "");
  expect(await locked(work)).toEqual({ value: "failed", stderr: "error: busy\n" });
  expect(readdirSync(dir)).toEqual(["context.lock.reap"]);
  expect(ran).toBe(false);
});

it("a lock that another process took over during the work is not removed", async () => {
  await locked(Effect.sync(() => [rmSync(join(dir, "context.lock")), own(process.ppid)]));
  expect(owner()).toBe(String(process.ppid));
});

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { beforeEach, expect, it } from "vite-plus/test";
import { classify } from "../src/heavyClass.ts";

const a = "tests/a.bats";
const b = "tests/b.test.ts";
const unknown = { class: "ordinary", estimate_ms: null };
let root: string;
beforeEach(() => {
  root = mkdtempSync(`${homedir()}/checkout-`);
  mkdirSync(`${root}/tests`);
  for (const name of ["tests/lint.sh", "tests/run.sh", a, b]) writeFileSync(`${root}/${name}`, "");
});
const weights = (text: string) => writeFileSync(`${root}/tests/weights.tsv`, text);
const job = (...args: string[]) => classify(root, args).pipe(Effect.provide(NodeServices.layer), Effect.runPromise);
const run = (...args: string[]) => job("bash", `${root}/tests/run.sh`, ...args);

it("only the exact checkout lint wrapper is short without an estimate", async () => {
  const lint = `${root}/tests/lint.sh`;
  expect(await job("bash", lint)).toEqual({ class: "short", estimate_ms: null });
  expect(await job("bash", lint, a)).toEqual(unknown);
  expect(await job("sh", lint)).toEqual(unknown);
  expect(await job("bash", "tests/lint.sh")).toEqual(unknown);
  expect(await job("bash", `${root}/other/tests/lint.sh`)).toEqual(unknown);
});

it("adds explicit files in milliseconds, keeping the estimate over 20 seconds", async () => {
  weights(`# CI seconds\n${a}\t0.001\n${b}\t19.999\n`);
  expect(await run(a)).toEqual({ class: "short", estimate_ms: 1 });
  expect(await run(a, b)).toEqual({ class: "short", estimate_ms: 20000 });
  expect(await run(a, b, a)).toEqual({ class: "ordinary", estimate_ms: 20001 });
});

it("only counts the checkout's direct vp test when each filter names exactly one Vitest file", async () => {
  const vp = [process.execPath, `${root}/node_modules/vitest/vitest.mjs`, "run"];
  mkdirSync(`${root}/node_modules/vitest`, { recursive: true });
  weights(`${a}\t1\n${b}\t2.1\n`);
  writeFileSync(vp[1], "");
  expect(await job(...vp, b)).toEqual(unknown);
  const cwd = process.cwd();
  try {
    process.chdir(root);
    expect(await job(...vp, b)).toEqual({ class: "short", estimate_ms: 2100 });
    for (const arg of [a, "-t", "tests/b"]) expect(await job(...vp, arg)).toEqual(unknown);
    unlinkSync(vp[1]);
    expect(await job(...vp, b)).toEqual(unknown);
    writeFileSync(vp[1], "");
    writeFileSync(`${root}/${b}.test.ts`, "");
    expect(await job(...vp, b)).toEqual(unknown);
    expect(await run(b)).toEqual(unknown);
  } finally {
    process.chdir(cwd);
  }
});

it("rejects partial selections, other wrappers and missing or non-file tests", async () => {
  mkdirSync(`${root}/tests/d.bats`);
  weights(`${a}\t1\ntests/d.bats\t1\ntests/missing.bats\t1\n`);
  expect(await run()).toEqual(unknown);
  expect(await job("bash", `${root}/tests/trace.sh`, a)).toEqual(unknown);
  for (const arg of ["--affected", "-f", "tests", b, "tests/d.bats", "tests/missing.bats"])
    expect(await run(a, arg), arg).toEqual(unknown);
});

it("never estimates from missing, malformed, zero or duplicate weights", async () => {
  expect(await run(a)).toEqual(unknown);
  for (const value of ["0", "-1", "2e0", "1s", "1\t2", `2\n${a}\t3`]) {
    weights(`${a}\t${value}\n`);
    expect(await run(a), value).toEqual(unknown);
  }
});

it.skipIf(process.platform === "win32")("doesn't wait for a weights FIFO writer", async () => {
  execFileSync("mkfifo", [`${root}/tests/weights.tsv`]);
  expect(await run(a)).toEqual(unknown);
});

import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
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
  const cwd = process.cwd();
  return () => process.chdir(cwd);
});
const weights = (text: string) => writeFileSync(`${root}/tests/weights.tsv`, text);
const job = (...args: string[]) =>
  classify(root, args, root).pipe(Effect.provide(NodeServices.layer), Effect.runPromise);
const run = (...args: string[]) => job("bash", `${root}/tests/run.sh`, ...args);
function record(entry: object, run_ms: number, outcome: number | "timeout" = 0) {
  expect(entry).toHaveProperty("fingerprint", expect.any(String));
  appendFileSync(`${root}/heavy.jsonl`, `${JSON.stringify({ ...entry, run_ms, outcome })}\n`, { mode: 0o600 });
}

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

it("sums only valid named traces, and a slow trace overrides a short weight", async () => {
  const script = `${root}/tests/trace.sh`;
  writeFileSync(script, "");
  const trace = (...args: string[]) => job("bash", script, ...args);
  weights(`${a}\t2\n${b}\t18\n`);
  expect(await trace()).toEqual(unknown);
  expect(await job("bash", "tests/trace.sh", a)).toEqual(unknown);
  for (const arg of ["--all", "tests/missing.bats", "tests/b"]) expect(await trace(a, arg)).toEqual(unknown);
  const both = await trace(a, b);
  expect(both).toMatchObject({ class: "short", estimate_ms: 20000 });
  record(both, 20001);
  expect(await trace(a, b)).toMatchObject({ class: "ordinary", estimate_ms: 20001 });
  expect(await trace(a)).toMatchObject({ class: "short", estimate_ms: 2000 });
});

it("learns unweighted traces from positive runs, ignoring wait timeouts but not a failed run", async () => {
  const script = `${root}/tests/trace.sh`;
  writeFileSync(script, "");
  const trace = () => job("bash", script, a);
  const first = await trace();
  expect(first).toMatchObject(unknown);
  record(first, 0);
  expect(await trace()).toMatchObject(unknown);
  record(first, 20000);
  record(first, 0, "timeout");
  expect(await trace()).toMatchObject({ class: "short", estimate_ms: 20000 });
  record(first, 1, 7);
  expect((await trace()).class).toBe("ordinary");
});

it.skipIf(process.platform === "win32")("ignores timing logs the recorder refuses to append to", async () => {
  const script = `${root}/tests/trace.sh`;
  writeFileSync(script, "");
  const trace = () => job("bash", script, a);
  record(await trace(), 1000);
  const log = `${root}/heavy.jsonl`;
  const other = `${root}/other`;
  chmodSync(log, 0o644);
  expect(await trace()).toMatchObject(unknown);
  chmodSync(log, 0o600);
  linkSync(log, other);
  expect(await trace()).toMatchObject(unknown);
  unlinkSync(log);
  symlinkSync(other, log);
  expect(await trace()).toMatchObject(unknown);
});

function vitest() {
  const vp = [process.execPath, `${root}/node_modules/vitest/vitest.mjs`, "run"];
  mkdirSync(`${root}/node_modules/vitest`, { recursive: true });
  writeFileSync(vp[1], "");
  return vp;
}

it("only counts the checkout's direct vp test when each filter names exactly one Vitest file", async () => {
  const vp = vitest();
  weights(`${a}\t1\n${b}\t2.1\n`);
  expect(await job(...vp, b)).toEqual(unknown);
  process.chdir(root);
  expect(await job(...vp, b)).toEqual({ class: "short", estimate_ms: 2100 });
  for (const arg of [a, "-t", "tests/b"]) expect(await job(...vp, arg)).toEqual(unknown);
  unlinkSync(vp[1]);
  expect(await job(...vp, b)).toEqual(unknown);
  writeFileSync(vp[1], "");
  writeFileSync(`${root}/${b}.test.ts`, "");
  expect(await job(...vp, b)).toEqual(unknown);
  expect(await job(...vp, b, "-t", "one")).toEqual(unknown);
  expect(await run(b)).toEqual(unknown);
});

it("learns direct vp files and patterns separately and falls back to the named files' weights", async () => {
  const vp = vitest();
  process.chdir(root);
  const test = (...args: string[]) => job(...vp, ...args);
  for (const args of [[], ["-t", ""], [b, "--watch"], ["tests/b", "-t", "one"]])
    expect(await test(...args)).toEqual(unknown);
  record(await test(b), 31000);
  record(await test("-t", "one"), 1000);
  expect(await test(b)).toMatchObject({ class: "ordinary", estimate_ms: 31000 });
  expect(await test("-t", "one")).toMatchObject({ class: "short", estimate_ms: 1000 });
  expect(await test("-t", "two")).toMatchObject(unknown);
  weights(`${b}\t3\n`);
  expect(await test(b, "-t", "one")).toMatchObject({ class: "short", estimate_ms: 3000 });
  expect(await test("-t", "one", b)).toMatchObject({ class: "short", estimate_ms: 3000 });
});

it("matches model checks by resolved inputs, not output folders", async () => {
  const script = "skills/statechart/scripts/statechart-bstack";
  process.chdir(root);
  mkdirSync("skills/statechart/scripts", { recursive: true });
  for (const file of [script, "M.tla", "a.cfg", "b.cfg", "view.json"]) writeFileSync(file, "");
  const check = (...args: string[]) => job("sh", script, "M.tla", ...args);
  record(await check("--config", "a.cfg", "--view", "view.json", "--out", "here"), 800);
  const same = await check("--config", `${root}/a.cfg`, "--view", "view.json", "--out", "there");
  expect(same).toMatchObject({ class: "short", estimate_ms: 800 });
  expect(await check("--config", "b.cfg", "--view", "view.json")).toMatchObject(unknown);
  expect(await check("--config", "a.cfg")).toMatchObject(unknown);
  expect(await check("--config")).toEqual(unknown);
  expect(await check("--other")).toEqual(unknown);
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

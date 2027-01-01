import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { Effect, FileSystem } from "effect";
import { isJsonObject, jsonLine } from "./json.ts";
import { variable } from "./platform/env.ts";
import { readBoundedFile } from "./runtime.ts";

const unknown = { class: "ordinary", estimate_ms: null } as const;

const estimate = (estimate_ms: number | null) =>
  ({ class: estimate_ms !== null && estimate_ms <= 20_000 ? "short" : "ordinary", estimate_ms }) as const;

// Read in completion order, newest first. A timeout ran nothing; a failed
// command must not get priority from its quick exit or an older success.
const fromHistory = (state: string, argv: ReadonlyArray<string>, fallback: number | null = null) =>
  Effect.gen(function* () {
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([process.cwd(), argv]))
      .digest("hex");
    const log = (yield* readBoundedFile(`${state}/heavy.jsonl`, "private"))?.toString();
    for (const line of log?.split("\n").reverse() ?? []) {
      if (!line.includes(fingerprint)) {
        continue;
      }
      const row = yield* jsonLine(line);
      if (!isJsonObject(row) || row.fingerprint !== fingerprint || row.outcome === "timeout") {
        continue;
      }
      const { run_ms, outcome } = row;
      if (outcome === "error" || (typeof outcome === "number" && outcome !== 0)) {
        return { ...unknown, fingerprint };
      }
      if (outcome === 0 && typeof run_ms === "number" && Number.isSafeInteger(run_ms) && run_ms > 0) {
        return { ...estimate(run_ms), fingerprint };
      }
    }
    return { ...estimate(fallback), fingerprint };
  });

// The check scripts give each run a fresh output folder. Keep every input
// and the engine overrides, but never log their paths.
const modelCheck = (state: string, argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const [exe, script, spec] = argv;
    if (!spec || spec.startsWith("-") || !spec.endsWith(".tla") || (yield* fs.lstat(spec)).type !== "File") {
      return unknown;
    }
    const key = [exe, resolve(script), resolve(spec)];
    const flags = new Set(["--config", "--view", "--out"]);
    for (let i = 3; i < argv.length; i += 2) {
      const flag = argv[i];
      const value = argv[i + 1];
      if (!flags.delete(flag) || !value || value.startsWith("-")) {
        return unknown;
      }
      if (flag !== "--out") {
        if ((yield* fs.lstat(value)).type !== "File") {
          return unknown;
        }
        key.push(flag, resolve(value));
      }
    }
    for (const name of ["TLA_TS", "TLA2TOOLS", "JAVA"]) {
      key.push((yield* variable(name)) ?? "");
    }
    return yield* fromHistory(state, key);
  });

// Only the argv emitted by the wrappers, never the job label.
export const classify = (root: string | undefined, argv: ReadonlyArray<string>, state: string, agentSkills?: string) =>
  Effect.gen(function* () {
    if (!root || !isAbsolute(root) || !isAbsolute(state)) {
      return unknown;
    }
    const [exe, script, command] = argv;
    const direct =
      exe === process.execPath &&
      script === `${root}/node_modules/vitest/vitest.mjs` &&
      command === "run" &&
      root === process.cwd();
    const lint = exe === "bash" && script === `${root}/tests/lint.sh` && argv.length === 2;
    const run = exe === "bash" && script === `${root}/tests/run.sh`;
    const trace = exe === "bash" && script === `${root}/tests/trace.sh`;
    const model =
      exe === "sh" &&
      script &&
      [`${root}/skills`, agentSkills].some(
        (dir) => dir && resolve(script) === resolve(dir, "statechart/scripts/statechart-bstack"),
      );
    const fs = yield* FileSystem.FileSystem;
    if (!(lint || run || direct || trace || model) || (yield* fs.lstat(script)).type !== "File") {
      return unknown;
    }
    if (model) {
      return yield* modelCheck(state, argv);
    }
    if (lint) {
      return { class: "short", estimate_ms: null } as const;
    }
    const args = argv.slice(direct ? 3 : 2);
    if (!args.length) {
      return unknown;
    }
    const filter = direct ? args.indexOf("-t") : -1;
    if (filter !== -1) {
      const pattern = args[filter + 1];
      if ((filter !== 0 && filter !== args.length - 2) || !pattern || pattern.startsWith("-")) {
        return unknown;
      }
      args.splice(filter, 2);
      if (!args.length) {
        return yield* fromHistory(state, argv);
      }
    }
    const weights = (yield* readBoundedFile(`${root}/tests/weights.tsv`))?.toString();
    const ms = new Map<string, number>();
    for (const row of weights?.split("\n") ?? []) {
      const [file, value, extra] = row.split("\t");
      const valid = !ms.has(file) && extra === undefined && /^\d+(?:\.\d{1,3})?$/.test(value);
      ms.set(file, valid ? Math.round(Number(value) * 1000) : 0);
    }
    // Vitest uses case-insensitive substring filters even for full filenames.
    const entries = yield* fs.readDirectoryEntries(`${root}/tests`);
    const files = new Set(entries.filter((e) => e.type === "File").map((e) => `tests/${e.name}`));
    const specs = entries.filter((e) => e.name.endsWith(".test.ts")).map((e) => `tests/${e.name}`.toLocaleLowerCase());
    let total: number | null = 0;
    for (const file of args) {
      if (!files.has(file) || !/^tests\/[\w.-]+\.(?:bats|test\.ts)$/.test(file)) {
        return unknown;
      }
      if (file.endsWith(".test.ts") ? specs.filter((s) => s.includes(file.toLocaleLowerCase())).length !== 1 : direct) {
        return unknown;
      }
      const weight = ms.get(file);
      total = weight && total !== null ? total + weight : null;
    }
    const weighted = Number.isSafeInteger(total) ? total : null;
    if (trace || filter !== -1 || (direct && weighted === null)) {
      return yield* fromHistory(state, argv, weighted);
    }
    return estimate(weighted);
  }).pipe(Effect.orElseSucceed(() => unknown));

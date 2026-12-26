import { isAbsolute } from "node:path";
import { Effect, FileSystem } from "effect";
import { readBoundedFile } from "./runtime.ts";

const unknown = { class: "ordinary", estimate_ms: null } as const;

// Only the argv emitted by slot_enter and tests/queue.ts, never the job label.
export const classify = (root: string | undefined, argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (!root || !isAbsolute(root)) {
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
    const fs = yield* FileSystem.FileSystem;
    if (!(lint || run || direct) || (yield* fs.lstat(script)).type !== "File") {
      return unknown;
    }
    if (lint) {
      return { class: "short", estimate_ms: null } as const;
    }
    const args = argv.slice(direct ? 3 : 2);
    if (!args.length) {
      return unknown;
    }
    const weights = (yield* readBoundedFile(`${root}/tests/weights.tsv`))?.toString();
    if (!weights) {
      return unknown;
    }
    const ms = new Map<string, number>();
    for (const row of weights.split("\n")) {
      const [file, value, extra] = row.split("\t");
      const valid = !ms.has(file) && extra === undefined && /^\d+(?:\.\d{1,3})?$/.test(value);
      ms.set(file, valid ? Math.round(Number(value) * 1000) : 0);
    }
    // Vitest uses case-insensitive substring filters even for full filenames.
    const entries = yield* fs.readDirectoryEntries(`${root}/tests`);
    const files = new Set(entries.filter((e) => e.type === "File").map((e) => `tests/${e.name}`));
    const specs = entries.filter((e) => e.name.endsWith(".test.ts")).map((e) => `tests/${e.name}`.toLocaleLowerCase());
    let estimate_ms = 0;
    for (const file of args) {
      const weight = ms.get(file);
      if (!weight || !files.has(file) || !/^tests\/[\w.-]+\.(?:bats|test\.ts)$/.test(file)) {
        return unknown;
      }
      if (file.endsWith(".test.ts") ? specs.filter((s) => s.includes(file.toLocaleLowerCase())).length !== 1 : direct) {
        return unknown;
      }
      estimate_ms += weight;
    }
    if (!Number.isSafeInteger(estimate_ms)) {
      return unknown;
    }
    return { class: estimate_ms <= 20_000 ? "short" : "ordinary", estimate_ms } as const;
  }).pipe(Effect.orElseSucceed(() => unknown));

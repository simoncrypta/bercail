// The shared harness of the tests/review_pr*.test.ts files: bercail review-pr's saved
// stack commands (src/main.ts review-pr) run as a child in a temp HOME, with git, hc and
// mise from tests/tool_path.sh. savedStack registers the importing file's cases under
// "review-pr saved stack", each with a fresh stack of PRs #7 and #8 and a run dir for #7.
// The cases are split over files so that tests/plan.sh can deal them to different CI
// shards: together they took up to 300 seconds on CI in one file.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect } from "vite-plus/test";

const root = join(import.meta.dirname, "..");
export const tools = join(process.env.HOME!, "tools");
export const sha = "a".repeat(40);
export const pr = {
  number: 7,
  title: "Retry flaky uploads",
  author: "dana",
  base: "main",
  head: "retry",
  head_sha: sha,
  url: "https://github.com/acme/widgets/pull/7",
  thin: [],
};
export let home: string;
export let stack: string;
export let dir: string;

export const save = (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value));
export const run = (args: string[], cwd = stack, fromEnv = "", pwd?: string) => {
  const separator = ["dir", "card", "state", "select", "checkout", "open"].includes(args[0]!) ? [] : ["--"];
  const read = ["close-target", "close-locks", "close-check", "local-stack"].includes(args[0]!);
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    read
      ? [join(root, "tests/review_close_read.ts"), ...args]
      : ["prepare", "place-worktree", "eligible", "report"].includes(args[0]!)
        ? [join(root, "tests/review_source_probe.ts"), ...args]
        : [join(root, "src/main.ts"), "review-pr", args[0]!, ...separator, ...args.slice(1)],
    {
      cwd,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      env: {
        PATH: tools,
        PWD: pwd,
        HOME: home,
        TMPDIR: home,
        XDG_RUNTIME_DIR: home,
        XDG_CONFIG_HOME: join(home, "config"),
        XDG_STATE_HOME: join(home, "state"),
        XDG_DATA_HOME: join(home, "data"),
        XDG_CACHE_HOME: join(home, "cache"),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CEILING_DIRECTORIES: process.env.HOME,
        BERCAIL_REVIEW_STACK: fromEnv,
        BERCAIL_REVIEW_OPEN_WAIT: "1",
        NODE_COMPILE_CACHE: join(process.env.HOME!, "cache"),
      },
    },
  );
  return { status, stdout, stderr };
};
export const ok = (stdout: string) => ({ status: 0, stdout: `${stdout}\n`, stderr: "" });
export const failed = (message: string) => ({ status: 1, stdout: "", stderr: `error: ${message}\n` });
export const state = (...args: string[]) => {
  const out = run(["state", ...args], home);
  expect({ status: out.status, stderr: out.stderr }).toEqual({ status: 0, stderr: "" });
  return JSON.parse(out.stdout);
};
export const meta = { owner: "acme", repo: "widgets", root: 7, via: "github", trunk: "main", source: "/src/widgets" };
export const saveStack = (current: number, prs: object[]) =>
  writeFileSync(join(stack, "stack.json"), JSON.stringify({ ...meta, worktree: "/wt", space: "s1", current, prs }));
// The Bash summary fingerprint: git's blob id of the input as `jq -cS` writes it.
export const sorted = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(sorted).join(",")}]`
    : v && typeof v === "object"
      ? `{${Object.entries(v)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([k, x]) => `${JSON.stringify(k)}:${sorted(x)}`)
          .join(",")}}`
      : JSON.stringify(v);
export const blob = (text: string) =>
  createHash("sha1")
    .update(`blob ${Buffer.byteLength(text)}\0${text}`)
    .digest("hex");

// Registers the importing file's cases, each in a fresh stack.
export const savedStack = (cases: () => void) =>
  describe.skipIf(process.platform === "win32")("review-pr saved stack", () => {
    beforeAll(() => {
      execFileSync("bash", ["-c", 'source tests/tool_path.sh; tool_path "$1" git hc mise', "bash", tools], {
        cwd: root,
      });
    });
    beforeEach(() => {
      home = realpathSync(mkdtempSync(join(process.env.HOME!, "review-")));
      stack = join(home, "stack 7");
      dir = join(stack, "pr-7", sha);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(stack, "stack.json"),
        JSON.stringify({
          current: 7,
          prs: [pr, { ...pr, number: 8, draft: true, thin: ["empty_body", "no_linked_issue"] }],
        }),
      );
    });
    afterEach(() => rmSync(home, { recursive: true, force: true }));

    cases();
  });

// A pass reply, a summary, and the session lines a pass writes.
export const evidence = [{ file: "lib/retry.sh", line: 1, side: "new" }];
export const clue = { source: "issue #12", alignment: "less", detail: "Missing backoff" };
export const intent = { confidence: "medium", evidence, clues: [clue], assessment: "Useful" };
export const decision = { kind: "approach", statement: "Retry", evidence, fits_intent: "yes" };
export const description = { grade: "thin", missing: ["risks"], template: "none", contradictions: [] };
export const legacy = {
  why: "Retry failures",
  why_source: "diff",
  decisions: [decision],
  unmet_intent: [{ promise: "Log retries" }],
  questions: [],
};
export const reply = { ...legacy, intent_analysis: intent, description };
export const summary = { overview: "Two changes", order: ["#8", "#7"], risks: [], start_here: ["retry.sh"] };
export const silent = (status: number) => ({ status, stdout: "", stderr: "" });
export const session = (id: string) => JSON.stringify({ type: "session", id });
export const end = (text: string, stopReason = "stop", errorMessage?: string) =>
  JSON.stringify({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text }], stopReason, errorMessage },
  });

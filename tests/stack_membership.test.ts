// The local stack reader fails shut: metadata it cannot read, or reads
// two ways, is no stack. tests/pi_guard_ask.test.ts proves the stacks it does read.
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { stackContains } from "../bstack/pi/extensions/guard.ts";

let common: string;
beforeEach(() => {
  common = realpathSync(mkdtempSync(join(tmpdir(), "stack-membership-")));
});
afterEach(() => rmSync(common, { recursive: true, force: true }));

const catalog = (stacks: unknown, version: unknown = 1) =>
  writeFileSync(join(common, "gh-stack"), JSON.stringify({ schemaVersion: version, stacks }));
const stack = (...branches: string[]) => ({
  trunk: { branch: "main" },
  branches: branches.map((branch) => ({ branch })),
});
const graphite = (rows: [string, string | null][], config: unknown = { trunk: "main" }) => {
  writeFileSync(join(common, ".graphite_repo_config"), JSON.stringify(config));
  const db = new DatabaseSync(join(common, ".graphite_metadata.db"));
  db.exec("create table branch_metadata (branch_name text primary key, parent_branch_name text)");
  for (const row of rows) db.prepare("insert into branch_metadata values (?, ?)").run(...row);
  db.close();
};

test.each([
  ["a branch in two stacks", () => catalog([stack("base", "mid"), stack("mid")])],
  ["a stack listing its trunk", () => catalog([stack("main", "base", "mid")])],
  ["another schema version", () => catalog([stack("base", "mid")], 2)],
  ["a branch with no name", () => catalog([{ trunk: { branch: "main" }, branches: [{ branch: "mid" }, {}] }])],
  [
    "a symlink",
    () => {
      catalog([stack("base", "mid")]);
      renameSync(join(common, "gh-stack"), join(common, "real"));
      symlinkSync(join(common, "real"), join(common, "gh-stack"));
    },
  ],
  ["a FIFO, without waiting on it", () => execFileSync("mkfifo", [join(common, "gh-stack")])],
])("gh stack: %s is no stack", async (_name, write) => {
  write();
  expect(await stackContains(common, "gh", "mid", "base")).toBe(false);
  expect(await stackContains(common, "gh", "mid", "mid")).toBe(false);
});

test.each([
  [
    "a loop",
    () =>
      graphite([
        ["base", "mid"],
        ["mid", "base"],
      ]),
  ],
  [
    "a chain to a trunk the config does not name",
    () =>
      graphite([
        ["base", "develop"],
        ["mid", "base"],
      ]),
  ],
  [
    "a config with no trunk",
    () =>
      graphite(
        [
          ["base", "main"],
          ["mid", "base"],
        ],
        {},
      ),
  ],
])("Graphite: %s is no stack", async (_name, write) => {
  write();
  expect(await stackContains(common, "gt", "mid", "base")).toBe(false);
  expect(await stackContains(common, "gt", "mid", "mid")).toBe(false);
});

test("a backend, branch or anchor that is not a recorded name is no stack", async () => {
  catalog([stack("base", "mid")]);
  expect(await stackContains(common, "gh", "mid", "base")).toBe(true);
  for (const [backend, anchor, branch] of [
    [undefined, "mid", "base"],
    ["gt", "mid", "base"],
    ["gh", undefined, "base"],
    ["gh", "mid", ["base"]],
  ])
    expect(await stackContains(common, backend, anchor, branch)).toBe(false);
});

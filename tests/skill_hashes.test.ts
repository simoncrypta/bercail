import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate, json, ROOT, writeJson } from "./shell.ts";

it("reports missing skill hashes and appends only the new versions at each path", () => {
  const { dir, run, needNode } = isolate();
  needNode();
  const check = (...args: string[]) => run(["node", join(ROOT, "tests/skill_hashes.mjs"), ...args]);
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  const inventory = join(dir, "lib/retired-skills.json");
  const history = [hash("first"), hash("current")];
  const before = {
    statechart: { "scripts/tool": history },
    handoff: { "SKILL.md": history, "resources/old.md": [hash("old")] },
  };
  for (const path of ["lib", "skills/statechart/scripts", "skills/handoff"]) {
    mkdirSync(join(dir, path), { recursive: true });
  }
  writeJson(inventory, before);
  const tool = join(dir, "skills/statechart/scripts/tool");
  const marker = join(dir, "skills/handoff/SKILL.md");
  writeFileSync(tool, "current");
  writeFileSync(marker, "current");
  expect(run(["git", "init", "-q"]).status).toBe(0);
  expect(run(["git", "add", "skills"]).status).toBe(0);
  expect(check().status).toBe(0);

  writeFileSync(tool, "changed");
  writeFileSync(marker, "changed");
  writeFileSync(join(dir, "skills/statechart/new file"), "current");
  const { status, output } = check();
  expect(status, output).toBe(1);
  expect(output).toContain("skills/statechart/scripts/tool");
  expect(output).toContain("skills/statechart/new file");
  expect(output).toContain("skills/handoff/SKILL.md");
  expect(output).toContain("node tests/skill_hashes.mjs --write");
  expect(json(inventory)).toEqual(before);

  expect(check("--write").status).toBe(0);
  expect(check().status).toBe(0);
  expect(check("--write").status).toBe(0);
  const updated = [...history, hash("changed")];
  expect(json(inventory)).toEqual({
    statechart: { "scripts/tool": updated, "new file": [hash("current")] },
    handoff: { ...before.handoff, "SKILL.md": updated },
  });
});

// A later deploy must recognize these bytes even after the source changes.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

function bytes(file) {
  if (!lstatSync(file).isFile() || realpathSync(file) !== resolve(file)) {
    throw new Error(`Expected a regular file without links: ${file}`);
  }
  return readFileSync(file);
}

const command = "node tests/skill_hashes.mjs";
const write = process.argv[2] === "--write";
if (process.argv.length !== (write ? 3 : 2)) throw new Error(`Usage: ${command} [--write]`);

const inventory = "lib/retired-skills.json";
const skills = JSON.parse(bytes(inventory).toString());
const paths = ["skills/statechart/", "skills/handoff/SKILL.md"];
const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z", "--", ...paths]);
const missing = [];
for (const file of files.toString().split("\0").filter(Boolean)) {
  const [, skill, ...parts] = file.split("/");
  const path = parts.join("/");
  const hash = createHash("sha256").update(bytes(file)).digest("hex");
  const hashes = Object.hasOwn(skills[skill], path) ? skills[skill][path] : [];
  if (!hashes.includes(hash)) {
    missing.push(file);
    skills[skill] = { ...skills[skill], [path]: [...hashes, hash] };
  }
}

if (missing.length && !write) {
  console.error(`Missing hashes in ${inventory}:\n  ${missing.join("\n  ")}\nRun ${command} --write`);
  process.exitCode = 1;
} else if (missing.length) {
  // Only statechart keeps single-hash arrays on one line.
  const json = JSON.stringify(skills, null, 2).replace(/^  "statechart": \{.*?^  \}/ms, (section) =>
    section.replace(/\[\s*("[a-f0-9]{64}")\s*\]/g, "[$1]"),
  );
  writeFileSync(inventory, `${json}\n`);
}

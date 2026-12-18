import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import deps from "../lib/deps.json" with { type: "json" };
import { ROOT } from "./shell.ts";

const vendor = join(ROOT, "bstack/pi/extensions/pi-emphasis");
const index = join(vendor, "index.ts");

it("the vendored pi-emphasis is the commit lib/deps.json and UPSTREAM.md record, byte for byte", () => {
  const pins = deps.filter((dep) => dep.name === "pi-emphasis");
  expect(pins).toHaveLength(1);
  const known = pins[0]!.known;
  expect(known).toMatch(/^[0-9a-f]{40}$/);
  const record = readFileSync(join(vendor, "UPSTREAM.md"), "utf8").split("\n");
  expect(record.some((line) => line.startsWith(`- Commit: ${known} `))).toBe(true);
  const sum = createHash("sha256").update(readFileSync(index)).digest("hex");
  expect(record.filter((line) => line.startsWith("- index.ts sha256: "))).toEqual([`- index.ts sha256: ${sum}`]);
  const license = readFileSync(join(vendor, "LICENSE"), "utf8");
  expect(license.split("\n")).toContain("MIT License");
  expect(license).toContain("Copyright (c) 2026 John Lindquist");
});

it("the vendored pi-emphasis imports only Pi's types, fetches nothing and binds no key", () => {
  const source = readFileSync(index, "utf8");
  expect(source.split("\n").filter((line) => /^\s*import\b/.test(line))).toEqual([
    'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";',
  ]);
  expect(source).not.toMatch(/\bfetch\(|require\(|import\(|registerShortcut|registerCommand|registerTool/);
});

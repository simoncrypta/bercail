import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { expect, test } from "vite-plus/test";

const BEHAVIORS = join(import.meta.dirname, "..", ".agents", "behaviors");
const specs = readdirSync(BEHAVIORS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

// The structural rules from agentbehavior.dev's specification, "Validation".
test.each(specs)("%s passes the format's structural rules", (dir) => {
  const text = readFileSync(join(BEHAVIORS, dir, "BEHAVIOR.md"), "utf8");
  // Pi's parser takes any line that starts with `---` as the end; the format wants the line itself.
  expect(text).toMatch(/^---\n[\s\S]*?\n---\n/);
  const { frontmatter, body } = parseFrontmatter<Record<string, unknown>>(text);
  expect(frontmatter).toBeTypeOf("object");
  expect(Array.isArray(frontmatter)).toBe(false);
  const { name, description, metadata } = frontmatter;
  expect(name).toBe(dir);
  expect(name).toMatch(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/);
  expect(description).toBeTypeOf("string");
  expect((description as string).trim().length).toBeGreaterThan(0);
  expect((description as string).length).toBeLessThanOrEqual(1024);
  if (metadata !== undefined) {
    expect(metadata).toBeTypeOf("object");
    expect(Array.isArray(metadata)).toBe(false);
  }
  expect(body.trim().length).toBeGreaterThan(0);
});

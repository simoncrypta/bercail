import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import type { ExtensionAPI, MarkdownTransformer } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vite-plus/test";
import unicodeCharts from "../bstack/pi/extensions/pi-unicode-charts/src/index.ts";
import deps from "../lib/deps.json" with { type: "json" };
import { ROOT } from "./shell.ts";

const vendor = join(ROOT, "bstack/pi/extensions/pi-unicode-charts");
const read = (name: string) => readFileSync(join(vendor, name), "utf8");

it("pi-unicode-charts matches its pin plus exactly four range guards", () => {
  const pins = deps.filter((dep) => dep.name === "pi-unicode-charts");
  expect(pins).toHaveLength(1);
  const known = pins[0]!.known;
  expect(known).toMatch(/^[0-9a-f]{40}$/);
  const record = read("UPSTREAM.md").split("\n");
  expect(record.some((line) => line.startsWith(`- Commit: ${known} `))).toBe(true);
  const check = (name: string, text: string) => {
    const sum = createHash("sha256").update(text).digest("hex");
    expect(record.filter((line) => line.startsWith(`- ${name} sha256: `))).toEqual([`- ${name} sha256: ${sum}`]);
  };
  const chart = read("src/chart.ts");
  check("patched src/chart.ts", chart);
  const parts = chart.split("\tif (!Number.isFinite(range)) return [];\n");
  expect(parts).toHaveLength(5);
  check("src/chart.ts", parts.join(""));
  check("src/index.ts", read("src/index.ts"));
  const license = read("LICENSE");
  check("LICENSE", license);
  expect(license.split("\n")).toContain("MIT License");
  expect(license).toContain("Copyright (c) 2026 Howaboua");
});

it.each(["line", "scatter", "bar", "sparkline", "heatmap"])("%s keeps the source when the range overflows", (type) => {
  let transform: MarkdownTransformer;
  const pi: Partial<ExtensionAPI> = {
    registerMarkdownTransformer(fn) {
      transform = fn;
    },
    on: () => () => {},
  };
  unicodeCharts(pi as ExtensionAPI);
  const context = { messageType: "assistant", availableWidth: 80, isStreaming: false };
  // A normal test timeout can't interrupt a synchronous loop in the Markdown callback.
  const render = (source: string) =>
    runInNewContext("transform(source, context)", { transform, source, context }, { timeout: 1000 });
  const chart = (n: string) => ["```chart", `type: ${type}`, "data:", `A -${n}`, `B ${n}`, "```"].join("\n");
  expect(render(chart("1e307"))).not.toContain("```chart");
  expect(render(chart("1e308"))).toBe(chart("1e308"));
});

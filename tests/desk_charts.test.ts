import { expect, it } from "vite-plus/test";
import { jobBlocks } from "../src/desk/charts.ts";

it.each([
  ["a complete drawing", "A --> B: start"],
  ["parallel arrows drawn as one", "A: First\nB: Second\nA --> B: start\nA --> B"],
  ["ambiguous endpoints", "A: First\nA-: Second\nB: Last\nA- --> B: start\nA --> B"],
  ["an arrow read as a directive", "scale: Sizing\nA: First\nB: Second\nA --> B: go\nscale --> B"],
])("keeps the steps under %s", (_, body) => {
  const blocks = jobBlocks(`\`\`\`mermaid\nstateDiagram-v2\ndirection TB\n${body}\n\`\`\``);
  expect(blocks).toMatchObject([{ art: expect.any(Array), transitions: body.split("\n") }]);
});

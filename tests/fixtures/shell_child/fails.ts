// tests/shell_child.test.ts runs this alone: a case that fails after its Bash wrote to stderr.
import { it } from "vite-plus/test";
import { shellChild } from "../../shell_child.ts";

it("fails after its Bash wrote to stderr", async () => {
  const { direct } = await shellChild().source("");
  await direct("echo SHELL_CHILD_MARKER >&2");
  throw new Error("failed on purpose");
});

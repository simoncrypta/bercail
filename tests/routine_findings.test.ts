import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Stdio } from "effect";
import { Command } from "effect/cli";
import { describe, expect, it } from "vite-plus/test";
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "../src/cli.ts";
import { Failed } from "../src/commands/failed.ts";
import { capturedStdio, nativeRan } from "./parity_harness.ts";

const run = async (input?: string) => {
  const home = mkdtempSync(join(process.env.HOME!, "findings-"));
  const file = join(home, "query output");
  if (input !== undefined) writeFileSync(file, input);
  const captured = capturedStdio();
  const { value: status, stderr } = await nativeRan(
    Command.runWith(bercail, { version: manifest.version })(["routine", "findings", "--", file]).pipe(
      Effect.provideService(Stdio.Stdio, captured.stdio),
      Effect.match({ onSuccess: () => 0, onFailure: (error) => (error instanceof Failed ? 1 : error) }),
    ),
    { HOME: home },
  );
  return { status, stdout: captured.text(), stderr };
};

const findings = async (input: string) => {
  const { status, stdout, stderr } = await run(input);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  expect(stdout).toMatch(/^\[[^\r\n]*\]\n$/);
  return JSON.parse(stdout);
};

describe("routine findings", () => {
  it.each(["", " \t\r\n\n "])("returns an empty array for %j", async (input) => {
    expect(await findings(input)).toEqual([]);
  });

  it("preserves query order and hashes only normalized fields as jq -cS plus LF", async () => {
    const first = { key: "z", title: "", repo: null, other: true, hash: "discard" };
    const second = {
      key: "a",
      title: "café 🌙",
      detail: '"\\\b\f\n\r\t\0\u001f\u007f',
      repo: "org/repo",
      issue: "#7",
    };
    expect(await findings(`\uFEFF${JSON.stringify(first)}\r\n\n${JSON.stringify(second)}`)).toEqual([
      {
        key: "z",
        title: "",
        detail: null,
        repo: null,
        issue: null,
        hash: "bbe51133bdb169a507c0eba342692de0bddaea214dc58c423712b51fc342b6b8",
      },
      { ...second, hash: "020c51cafff28153b176224bcbeba7a03ce7cacab786fa4cfa219c0c02ec04b0" },
    ]);
  });

  it.each([
    ["{", "line 4 is not a JSON object"],
    ["[]", "line 4 is not a JSON object"],
    ["null", "line 4 is not a JSON object"],
    ["{}", "line 4 has no key"],
    ['{"key":"","title":"t"}', "line 4 has no key"],
    ['{"key":1,"title":"t"}', "line 4 has no key"],
    ['{"key":"k"}', "line 4 has no title"],
    ['{"key":"k","title":false}', "line 4 has no title"],
    ['{"key":"k","title":"t","detail":1}', "line 4: detail must be a string"],
    ['{"key":"k","title":"t","repo":[]}', "line 4: repo must be a string"],
    ['{"key":"k","title":"t","issue":false}', "line 4: issue must be a string"],
  ])("rejects %s at its physical line without publishing earlier rows", async (bad, reason) => {
    const out = await run(`\n{"key":"ok","title":"ok"}\n \t\n${bad}\n`);
    expect(out).toEqual({ status: 1, stdout: "", stderr: `${reason}\n` });
  });

  it("reports all titles in query order for the first duplicate key in UTF-8 order", async () => {
    const input = `{"key":"🌙","title":"other"}
{"key":"Ａ","title":"third"}
{"key":"🌙","title":"ignored"}
{"key":"Ａ","title":"first"}
{"key":"Ａ","title":"second"}`;
    expect(await run(input)).toEqual({
      status: 1,
      stdout: "",
      stderr: "key Ａ is there twice: third, first, second\n",
    });
  });

  it("does not mistake a bare byte order mark for an empty run", async () => {
    expect(await run("\uFEFF\n")).toEqual({ status: 1, stdout: "", stderr: "line 1 is not a JSON object\n" });
  });

  it("fails silently when the query output file is missing", async () => {
    expect(await run()).toEqual({ status: 1, stdout: "", stderr: "" });
  });
});

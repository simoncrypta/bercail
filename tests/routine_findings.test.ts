import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { routineFindings } from "../src/routineFindings.ts";

const findings = (input: string) => Effect.runPromise(routineFindings(input));
const failure = (input: string) => Effect.runPromise(Effect.flip(routineFindings(input)));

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
    expect(await failure(`\n{"key":"ok","title":"ok"}\n \t\n${bad}\n`)).toBe(reason);
  });

  it("reports all titles in query order for the first duplicate key in UTF-8 order", async () => {
    const input = `{"key":"🌙","title":"other"}
{"key":"Ａ","title":"third"}
{"key":"🌙","title":"ignored"}
{"key":"Ａ","title":"first"}
{"key":"Ａ","title":"second"}`;
    expect(await failure(input)).toBe("key Ａ is there twice: third, first, second");
  });

  it("does not mistake a bare byte order mark for an empty run", async () => {
    expect(await failure("\uFEFF\n")).toBe("line 1 is not a JSON object");
  });
});

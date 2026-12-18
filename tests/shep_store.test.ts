// The compiled Shep store against the Markdown, group map and JSONL a person already has.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { TestClock, TestConsole } from "effect/testing";
import { platformLayer } from "../src/platform/layer.ts";
import { rules, store } from "../src/shep/store.ts";

let home: string;
let state: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "shep-store-"));
  state = join(home, "state/bercail/shep");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const host = () => {
  const env = { HOME: home, XDG_STATE_HOME: join(home, "state"), PATH: join(home, "bin") };
  return platformLayer({ os: "linux", target: "linux-x64" }).pipe(
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
  );
};
const mistake = (...words: string[]) => store("mistake", words);

it.effect("deduplicates a rule across dates and forgets by list number without dropping notes", () =>
  Effect.gen(function* () {
    mkdirSync(state, { recursive: true });
    const path = join(state, "preferences.md");
    const old = "- 2024-02-03 [app] Keep \\n literal";
    writeFileSync(path, `# custom heading\n${old}\n\n  - note\n`);
    yield* TestClock.setTime(Date.parse("2026-03-04T12:00:00Z"));
    yield* store("remember", ["Keep  \\n\tliteral", "--scope= [a\npp] "]);
    yield* store("remember", ["Keep \\n literal"]);
    const added = "2026-03-04 [all] Keep \\n literal";
    expect(yield* rules).toEqual([old, `- ${added}`]);
    yield* store("forget", ["1"]);
    expect(yield* TestConsole.logLines).toEqual([
      `already a standing rule: ${old.slice(2)}`,
      `remembered: ${added}`,
      `forgot: ${old.slice(2)}`,
    ]);
    expect(readFileSync(path, "utf8")).toBe(`# custom heading\n\n  - note\n- ${added}\n`);
  }).pipe(Effect.provide(host())),
);

it.effect("forget terminates a final handwritten line before the next append", () =>
  Effect.gen(function* () {
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, "preferences.md"), "- 2025-01-01 [app] old\n# note");
    yield* store("forget", ["1"]);
    yield* TestClock.setTime(Date.parse("2026-03-04T12:00:00Z"));
    yield* store("remember", ["new"]);
    yield* store("list", []);
    expect((yield* TestConsole.logLines).at(-1)).toBe("1. 2026-03-04 [all] new");
  }).pipe(Effect.provide(host())),
);

it.effect("moving a key counts its old entries toward the new group's second occurrence", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-03-04T12:00:00.987Z"));
    yield* mistake("group", "G1", "Old", "--against=tool", "constructor");
    yield* mistake("constructor", "first", "--issue=app-1");
    yield* mistake("group", "G2", "Review", "--against", "process", "constructor");
    yield* mistake("other", "another\n  key", "--group=G2");
    expect(yield* TestConsole.logLines).toContain(
      "G2 Review has now happened 2 times under 2 keys; the first: 2026-03-04 (app-1).",
    );
    expect(readFileSync(join(state, "mistakes.jsonl"), "utf8")).toBe(
      '{"at":"2026-03-04T12:00:00Z","key":"constructor","what":"first","issue":"app-1"}\n' +
        '{"at":"2026-03-04T12:00:00Z","key":"other","what":"another key"}\n',
    );
  }).pipe(Effect.provide(host())),
);

it.effect("list breaks ties by first date then key, and deduplicates issues by both id and repo in ledger order", () =>
  Effect.gen(function* () {
    mkdirSync(state, { recursive: true });
    writeFileSync(
      join(state, "mistake-groups.json"),
      JSON.stringify({
        groups: { G: { name: "Tools", against: "tool" } },
        keys: { z: "G", b: "G", a: "G" },
      }),
    );
    const first = { at: "2025-01-01", what: "one", issue: "app-1", repo: `${home}/app` };
    const second = { ...first, at: "2025-01-02", what: "two", repo: `${home}/other` };
    const rows = [
      { key: "z", ...second },
      { key: "b", ...first },
      { key: "a", ...first },
    ];
    writeFileSync(join(state, "mistakes.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n"));
    yield* mistake("list", "--json");
    const output = yield* TestConsole.logLines;
    expect(output).toHaveLength(1);
    const [group] = JSON.parse(String(output[0]));
    expect(group.keys).toEqual([
      { key: "a", count: 1, entries: [first] },
      { key: "b", count: 1, entries: [first] },
      { key: "z", count: 1, entries: [second] },
    ]);
    expect(group.issues).toEqual([
      { id: "app-1", repo: second.repo },
      { id: "app-1", repo: first.repo },
    ]);
  }).pipe(Effect.provide(host())),
);

it.effect("a usage error exits 2; refusing an implicit group move exits 1 and records nothing", () =>
  Effect.gen(function* () {
    expect((yield* Effect.flip(mistake("key", "two", "words"))).code).toBe(2);
    yield* mistake("group", "G1", "Checks", "--against=process", "key");
    expect((yield* Effect.flip(mistake("key", "one", "--group=G2"))).code).toBe(1);
    expect(yield* TestConsole.errorLines).toEqual([
      expect.stringMatching(/\(quote WHAT\)$/),
      'bercail shep: key is in group G1; move it, with all its entries, by: bercail shep mistake group G2 "NAME" --against KIND key',
    ]);
    expect(existsSync(join(state, "mistakes.jsonl"))).toBe(false);
  }).pipe(Effect.provide(host())),
);

it.effect("a broken group map refuses a write, but not an empty ledger read", () =>
  Effect.gen(function* () {
    mkdirSync(state, { recursive: true });
    const path = join(state, "mistake-groups.json");
    writeFileSync(path, "{");
    yield* mistake("list", "--json");
    expect(yield* TestConsole.logLines).toEqual(["[]"]);
    expect((yield* Effect.flip(mistake("group", "G", "Tools", "--against=tool"))).code).toBe(1);
    expect(yield* TestConsole.errorLines).toEqual([`bercail shep: ${path} is not JSON; fix or remove it`]);
    expect(readFileSync(path, "utf8")).toBe("{");
    expect(existsSync(join(state, "mistakes.jsonl"))).toBe(false);
  }).pipe(Effect.provide(host())),
);

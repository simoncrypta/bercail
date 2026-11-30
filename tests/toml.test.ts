// The subset TOML reader in TypeScript (src/platform/toml.ts): tests/toml.bats's
// cases on the port, then the port against lib/toml.sh itself on the same files.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { get, records } from "../src/platform/toml.ts";

const root = join(import.meta.dirname, "..");
const fixture = readFileSync(join(root, "tests/fixtures/config-hard.toml"), "utf8");

// What toml_get prints: the value of the key's last record in a section.
const value = (text: string, section: ReadonlyArray<string>, key: string) => {
  const record = get(records(text), section, key);
  return record && "value" in record ? record.value : undefined;
};

// The comparisons with lib/toml.sh itself need bash, which Windows CI has none of.
const posixOnly = it.skipIf(process.platform === "win32");

// lib/toml.sh's own answer, one parsed JSON line per record.
const bash = (fn: string, arg: string): Array<unknown> =>
  execFileSync("bash", ["-c", `source lib/toml.sh; ${fn} "$1"`, "_", arg], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

it("the shared fixture keeps quotes, comments, paths, arrays, and ints", () => {
  expect(value(fixture, ["layout"], "review")).toBe("hunk");
  expect(value(fixture, ["layout"], "auto_review")).toBe(false);
  expect(value(fixture, ["bstack"], "claude")).toBe("claude-bridge/claude-opus-5-5#high");
  expect(value(fixture, ["bstack"], "gpt")).toBe("openai/gpt-6.1-sol:high");
  expect(value(fixture, ["bstack"], "fallback")).toEqual(["claude", "gpt", "grok"]);
  expect(value(fixture, ["shep"], "compact_at")).toBe(250000);
  expect(value(fixture, ["git"], "~/Work/a.b")).toBe("gh");
  expect(value(fixture, ["git"], "esc\tape")).toBe("gt");
  expect(value(fixture, ["policy", "~/Work/a.b"], "commit")).toBe("allow");
  expect(value(fixture, ["policy", "~/Work/a.b"], "rules")).toBe("Use gh, never gt.\nSimon merges.");
  expect(value(fixture, ["policy", "hash#path"], "push")).toBe("main");
});

it("a quoted table is the same section as a bare one", () => {
  expect(records('[bstack]\nlead = "claude"\n')).toEqual(records('["bstack"]\nlead = "claude"\n'));
  expect(records('["bstack"]\nlead = "claude"\n')).toEqual([
    { section: ["bstack"], key: "lead", value: "claude", line: 2 },
  ]);
});

it("policy multiline closing matches the current policy file", () => {
  const policy = [
    "# team policy",
    'commit = "allow"   # no prompt',
    "push = 'main'",
    'integrate = "direct"',
    "pr_draft = true",
    'release = "Bump \\"VERSION\\", then tag v*."',
    "agent_may_release = false",
    'rules = """',
    "Use gh, never gt.",
    'Simon merges."""',
    "",
  ].join("\n");
  expect(value(policy, [], "commit")).toBe("allow");
  expect(value(policy, [], "push")).toBe("main");
  expect(value(policy, [], "release")).toBe('Bump "VERSION", then tag v*.');
  expect(value(policy, [], "pr_draft")).toBe(true);
  expect(value(policy, [], "agent_may_release")).toBe(false);
  expect(value(policy, [], "rules")).toBe("Use gh, never gt.\nSimon merges.");
});

it("an escaped path key stays one component, and [policy] is not a path", () => {
  const scope = [
    "[policy]",
    'commit = "ask"',
    '[policy."~/Work/a.b"]',
    'commit = "allow"',
    "[git]",
    '"esc\\tape\\"q" = "origin"',
    "",
  ].join("\n");
  expect(value(scope, ["policy"], "commit")).toBe("ask");
  expect(value(scope, ["policy", "~/Work/a.b"], "commit")).toBe("allow");
  expect(value(scope, ["git"], 'esc\tape"q')).toBe("origin");
});

it("a missing key or section has no record", () => {
  const all = records(fixture);
  expect(get(all, ["layout"], "no_such")).toBeUndefined();
  expect(get(all, ["no_such"], "review")).toBeUndefined();
  expect(get(all, ["policy"], "commit")).toBeUndefined();
});

it("a line it cannot read is an error record with its line, and the rest of the file still reads", () => {
  const bad = [
    'commit = "root"',
    '[policy."unterminated',
    'commit = "allow"',
    "[layout]",
    'review = "tuicr"',
    "not a line",
    "rollover = false",
    "",
  ].join("\n");
  expect(records(bad)).toEqual([
    { section: [], key: "commit", value: "root", line: 1 },
    { section: null, error: "malformed table", line: 2 },
    { section: ["layout"], key: "review", value: "tuicr", line: 5 },
    { section: ["layout"], error: "not a key = value line", line: 6 },
    { section: ["layout"], key: "rollover", value: false, line: 7 },
  ]);
});

it("a value outside the subset is a raw record, as written", () => {
  const raw = [
    "notify = finished, blocked  # two",
    "[shep]",
    "compact_at = lots",
    "keep_recent = 1.5",
    "[bstack]",
    'fallback = ["gpt",]',
    'lead = "claude',
    "",
  ].join("\n");
  const all = records(raw);
  expect(all).toEqual([
    { section: [], key: "notify", raw: "finished, blocked", line: 1 },
    { section: ["shep"], key: "compact_at", raw: "lots", line: 3 },
    { section: ["shep"], key: "keep_recent", raw: "1.5", line: 4 },
    { section: ["bstack"], key: "fallback", raw: '["gpt",]', line: 6 },
    { section: ["bstack"], key: "lead", raw: '"claude', line: 7 },
  ]);
  expect(get(all, ["shep"], "compact_at")).toEqual({ section: ["shep"], key: "compact_at", raw: "lots", line: 3 });
});

it("a control character in a value, CRLF line ends, and a BOM do not lose the rest of the file", () => {
  const bytes =
    '\uFEFF[policy."~/Work/app"]\r\nrules = """\r\nred: \u001b[31m\r\n"""\r\n[git]\r\n"~/Work/app" = "gt"\r\n';
  expect(records(bytes)).toEqual([
    { section: ["policy", "~/Work/app"], key: "rules", value: "red: \u001b[31m\n", line: 4 },
    { section: ["git"], key: "~/Work/app", value: "gt", line: 6 },
  ]);
});

it("get returns the last record for a key, with a bool, an int, and an array as their own types", () => {
  const all = records('[a]\nn = 1\nn = "two"\n[b]\nn = 3\n[a]\nn = [true, -4, "x"]\n');
  expect(get(all, ["a"], "n")).toEqual({ section: ["a"], key: "n", value: [true, -4, "x"], line: 7 });
  expect(get(all, ["b"], "n")?.line).toBe(5);
});

// Each is a whole file. Together they walk every branch of the awk.
const TRICKY: Record<string, string> = {
  fixture,
  empty: "",
  "one blank line": "\n",
  "no final newline": 'a = "b"',
  "bad headers": [
    'root = "kept"',
    '[policy."unterminated',
    'hidden = "under a bad header"',
    "not a line under it",
    'hidden_ml = """one line""" junk',
    "[[bins]]",
    "[a b]",
    "[ok] trailing",
    "[a.]",
    "x = 1",
    "[ a . \"b.c\" . 'd\\e' ]\t# comment",
    "x = 2",
    '[""]',
    "x = 3",
    "[]",
    "x = 4",
    "\t [indented]",
    "\t x = 5",
    "",
  ].join("\n"),
  "bad keys": [
    '"unclosed = 1',
    "= 2",
    "a.b = 3",
    "key",
    "key # = 4",
    "'lit\\' = \"literal keeps its backslash\"",
    '"esc\\tape\\"q\\\\ \\u0041 \\x" = "v"',
    '"" = "empty key"',
    "sp ace = 5",
    "tab\t=\t6",
    "tight=7",
    "é = 8",
    "",
  ].join("\n"),
  "raw values": [
    "a = 1.5",
    "b = bare word # comment",
    "c = [[1], [2]]",
    'd = ["x",]',
    'e = "open',
    "f =",
    "g = # only a comment",
    "h = 01",
    "i = +1",
    'j = "x" y # z',
    "k = [1, 2] x",
    "l = [1 2]",
    "m = 1_000",
    "n = { a = 1 }",
    "o = [,]",
    "p = [1,",
    "q = True",
    "r = b#c # d  ",
    's = "ends in a backslash\\',
    't = ["open]',
    "u = [1.5]",
    "v = [",
    "w = 2024-01-01",
    "",
  ].join("\n"),
  "values in the subset": [
    "a = []",
    "b = [ ]",
    "c = [ \"a\" , 'b' , true , false , -3 , 0 ] # comment",
    'd = ["#", "]", ",", "[", ""]',
    "e=[1,2]",
    'f = "x # y" # z',
    "g = 'C:\\path\\n' ",
    'h = "tab\\there \\"q\\" \\\\ \\x \\u00e9 \\r\\n"',
    'i = "é ☃ 😀"',
    'j = ""',
    "k = ''",
    "l = -12\t# negative",
    "m = 0",
    "n = true#tight",
    'o = "a"\t',
    "p = 9007199254740991",
    "",
  ].join("\n"),
  "multi-line strings": [
    'a = """one line"""',
    "b = '''literal \\n one line''' # comment",
    'c = """closed""" junk',
    'd = """"four""""',
    'e = """',
    "first",
    "",
    "# not a comment",
    "[not.a.table]",
    'esc \\t \\"q\\" \\\\ \\x',
    "joined \\",
    "   \t",
    "  here",
    'last""" this tail is dropped',
    "f = '''",
    "C:\\raw\\n \\",
    "  kept'''",
    'g = """text after the quotes',
    'and more"""',
    'h = """   ',
    '"""',
    'i = """',
    "ctl: \u0001 \b \f \u001b[31m \u007f tab\there",
    'backslash last \\"""',
    'j = """\\',
    '"""',
    "",
  ].join("\n"),
  "a multi-line string that never closes": 'a = 1\nrules = """\nline one\n\n[layout]\nb = 2\n\n',
  "one that never closes under a bad header": "[bad\nrules = '''\nline\n\"\"\"",
  "CRLF and a BOM":
    '\uFEFF# c\r\n[a]\r\nk = "v"\r\nm = """\r\none\r\ntwo"""\r\nn = [1, 2]\r\nmid = "a\rb"\r\nraw = x\r\r\n',
  "a BOM alone": "\uFEFF",
};

posixOnly("reads every file as lib/toml.sh does, record for record", () => {
  const dir = mkdtempSync(join(process.env.HOME!, "toml-"));
  for (const [name, text] of Object.entries(TRICKY)) {
    const file = join(dir, "config.toml");
    writeFileSync(file, text);
    expect(records(text), name).toEqual(bash("toml_records", file));
  }
});

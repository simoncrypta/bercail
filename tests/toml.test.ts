// TOML records on every platform; Bash parity and the shell caller's contract on POSIX.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { get, records } from "../src/platform/toml.ts";

const root = join(import.meta.dirname, "..");
const fixturePath = join(root, "tests/fixtures/config-hard.toml");
const fixture = readFileSync(fixturePath, "utf8");

// What toml_get prints: the value of the key's last record in a section.
const value = (text: string, section: ReadonlyArray<string>, key: string) => {
  const record = get(records(text), section, key);
  return record && "value" in record ? record.value : undefined;
};

// The comparisons with lib/toml.sh itself need bash, which Windows CI has none of.
const posixOnly = it.skipIf(process.platform === "win32");

const tomlFile = (text: string) => {
  const file = join(mkdtempSync(join(process.env.HOME!, "toml-")), "config.toml");
  writeFileSync(file, text);
  return file;
};

// One lib/toml.sh function run with argv, as a caller sees it.
const shell = (...argv: Array<string>) => {
  const run = spawnSync("bash", ["-c", 'source "$0"; "$@"', join(root, "lib/toml.sh"), ...argv], {
    encoding: "utf8",
  });
  if (run.error) throw run.error;
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
};
const ok = (stdout: string) => ({ status: 0, stdout, stderr: "" });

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

const bareTable = '[bstack]\nlead = "claude"\n';
const quotedTable = '["bstack"]\nlead = "claude"\n';

it("a quoted table is the same section as a bare one", () => {
  expect(records(bareTable)).toEqual(records(quotedTable));
  expect(records(quotedTable)).toEqual([{ section: ["bstack"], key: "lead", value: "claude", line: 2 }]);
});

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

it("policy multiline closing matches the current policy file", () => {
  expect(value(policy, [], "commit")).toBe("allow");
  expect(value(policy, [], "push")).toBe("main");
  expect(value(policy, [], "release")).toBe('Bump "VERSION", then tag v*.');
  expect(value(policy, [], "pr_draft")).toBe(true);
  expect(value(policy, [], "agent_may_release")).toBe(false);
  expect(value(policy, [], "rules")).toBe("Use gh, never gt.\nSimon merges.");
});

const scope = [
  "[policy]",
  'commit = "ask"',
  '[policy."~/Work/a.b"]',
  'commit = "allow"',
  "[git]",
  '"esc\\tape\\"q" = "origin"',
  "",
].join("\n");

it("an escaped path key stays one component, and [policy] is not a path", () => {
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

it("a line it cannot read is an error record with its line, and the rest of the file still reads", () => {
  expect(records(bad)).toEqual([
    { section: [], key: "commit", value: "root", line: 1 },
    { section: null, error: "malformed table", line: 2 },
    { section: ["layout"], key: "review", value: "tuicr", line: 5 },
    { section: ["layout"], error: "not a key = value line", line: 6 },
    { section: ["layout"], key: "rollover", value: false, line: 7 },
  ]);
});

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

it("a value outside the subset is a raw record, as written", () => {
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

const bytes =
  '\uFEFF[policy."~/Work/app"]\r\nrules = """\r\nred: \u001b[31m\r\n"""\r\n[git]\r\n"~/Work/app" = "gt"\r\n';

it("a control character in a value, CRLF line ends, and a BOM do not lose the rest of the file", () => {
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
  "bare table": bareTable,
  "quoted table": quotedTable,
  policy,
  scope,
  "bad lines": bad,
  raw,
  bytes,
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

// A bad line is a record, never a word on stderr: the caller says what it means.
posixOnly("reads every file as lib/toml.sh does, record for record, with nothing on stderr", () => {
  for (const [name, text] of Object.entries(TRICKY)) {
    const run = shell("toml_records", tomlFile(text));
    expect({ status: run.status, stderr: run.stderr }, name).toEqual({ status: 0, stderr: "" });
    const lines = run.stdout.split("\n").filter(Boolean);
    expect(records(text), name).toEqual(lines.map((line) => JSON.parse(line)));
  }
});

posixOnly("toml_get prints the JSON value of a bare, quoted or path section's key", () => {
  const scopeFile = tomlFile(scope);
  expect(shell("toml_get", fixturePath, "layout", "review")).toEqual(ok('"hunk"\n'));
  expect(shell("toml_get", fixturePath, 'policy."~/Work/a.b"', "rules")).toEqual(
    ok('"Use gh, never gt.\\nSimon merges."\n'),
  );
  expect(shell("toml_get", fixturePath, "bstack", "claude")).toEqual(ok('"claude-bridge/claude-opus-5-5#high"\n'));
  expect(shell("toml_get", scopeFile, "policy", "commit")).toEqual(ok('"ask"\n'));
  expect(shell("toml_get", scopeFile, 'policy."~/Work/a.b"', "commit")).toEqual(ok('"allow"\n'));
});

posixOnly("a missing file or key exits 1, and a missing file says so", () => {
  const missing = join(mkdtempSync(join(process.env.HOME!, "toml-")), "missing.toml");
  expect(shell("toml_records", missing)).toEqual({
    status: 1,
    stdout: "",
    stderr: expect.stringContaining("no such file"),
  });
  expect(shell("toml_get", fixturePath, "layout", "no_such")).toMatchObject({ status: 1, stdout: "" });
  expect(shell("toml_get", missing, "layout", "review")).toMatchObject({ status: 1, stdout: "" });
});

posixOnly("toml_get exits 2 with a raw value as written, and toml_value passes it on", () => {
  const rawFile = tomlFile(raw);
  expect(shell("toml_get", rawFile, "shep", "compact_at")).toEqual({ status: 2, stdout: "lots\n", stderr: "" });
  expect(shell("toml_value", rawFile, "", "notify", "default")).toEqual(ok("finished, blocked"));
  expect(shell("toml_value", rawFile, "bstack", "fallback")).toEqual(ok('["gpt",]'));
});

posixOnly("toml_value returns a raw bool, a compact array, and a default when missing", () => {
  const missing = join(mkdtempSync(join(process.env.HOME!, "toml-")), "missing.toml");
  expect(shell("toml_value", fixturePath, "layout", "auto_review")).toEqual(ok("false"));
  expect(shell("toml_value", fixturePath, "bstack", "claude")).toEqual(ok("claude-bridge/claude-opus-5-5#high"));
  expect(shell("toml_value", fixturePath, "bstack", "review")).toEqual(ok(""));
  expect(shell("toml_value", tomlFile("[shep]\nrollover = true # bare value\n"), "shep", "rollover")).toEqual(
    ok("true"),
  );
  expect(shell("toml_value", fixturePath, "shep", "compact_at")).toEqual(ok("250000"));
  expect(shell("toml_value", fixturePath, 'policy."~/Work/a.b"', "rules")).toEqual(
    ok("Use gh, never gt.\nSimon merges."),
  );
  expect(shell("toml_value", fixturePath, "bstack", "fallback")).toEqual(ok('["claude","gpt","grok"]'));
  expect(shell("toml_value", fixturePath, "bstack", "no_such", "fallback-default")).toEqual(ok("fallback-default"));
  expect(shell("toml_value", missing, "layout", "review")).toEqual(ok(""));
});

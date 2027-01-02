// bercail config set and unset (src/commands/config.ts): one key's line changed,
// the diff printed, and a write only from a terminal or a card's --expect, under
// bash's flock. In process with TestConsole and a private HOME. The edit and its
// diff are held to bash's _config_edit and GNU diff -u, case by case.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Stdio } from "effect";
import { TestConsole } from "effect/testing";
import { Terminal } from "../src/commands/config.ts";
import { ExitWith } from "../src/commands/failed.ts";
import { unifiedDiff } from "../src/diff.ts";
import type { ConfigChange } from "../src/platform/configEdit.ts";
import { editConfig } from "../src/platform/configEdit.ts";
import { holdFlock } from "../src/platform/flock.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { runCli } from "../src/usage.ts";

const ROOT = join(import.meta.dirname, "..");
// bash and diff are not on the Windows CI job; flock is util-linux's, and the
// stand-in below reads /proc.
const posixOnly = it.skipIf(process.platform === "win32");
const FLOCK = spawnSync("sh", ["-c", "command -v flock"], { encoding: "utf8" }).stdout?.trim() ?? "";
const withFlock = it.skipIf(process.platform !== "linux" || FLOCK === "");
const HARD = readFileSync(join(ROOT, "tests/fixtures/config-hard.toml"), "utf8");
const usage = { stdout: "", stderr: expect.stringMatching(/^[^\n]+\n$/), ok: false, status: 2 };

let dir: string;
beforeEach(() => {
  // By its real path, so the file config.toml is through its links is named as written here.
  dir = realpathSync(mkdtempSync(join(tmpdir(), "config-set-")));
  mkdirSync(join(dir, ".config/bercail"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const configFile = () => join(dir, ".config/bercail/config.toml");
const read = () => readFileSync(configFile(), "utf8");
// Only what a run needs: never the desk's HC_*, BERCAIL_* or the real HOME.
const env = (path = `${dirname(process.execPath)}:${process.env.PATH}`) => ({
  PATH: path,
  HOME: dir,
  TMPDIR: dir,
  LC_ALL: "C.UTF-8",
});

// The parser and the card's --expect check see the same argv, as in src/main.ts.
const compiled = (words: ReadonlyArray<string>, options: { terminal?: boolean; path?: string } = {}) =>
  Effect.gen(function* () {
    const args = ["config", ...words];
    const status = yield* runCli(args).pipe(
      Effect.updateService(Stdio.Stdio, (stdio) => ({ ...stdio, args: Effect.succeed(args) })),
      Effect.match({ onSuccess: () => 0, onFailure: (error) => (error instanceof ExitWith ? error.code : 1) }),
    );
    const text = (lines: ReadonlyArray<unknown>) => lines.map((line) => `${String(line)}\n`).join("");
    return {
      stdout: text(yield* TestConsole.logLines),
      stderr: text(yield* TestConsole.errorLines),
      ok: status === 0,
      status,
    };
  }).pipe(
    Effect.provideService(Terminal, options.terminal ?? false),
    Effect.provide(
      platformLayer({ os: "linux", target: "linux-x64" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, TestConsole.layer)),
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: env(options.path) }))),
      ),
    ),
    Effect.runPromise,
  );
const fromTerminal = (...words: Array<string>) => compiled(words, { terminal: true });
const noTerminal = (...words: Array<string>) => compiled(words);

posixOnly(
  "set changes its key's line alone, comment kept, or adds the key or its table; each unset puts the file back",
  async () => {
    const cfg = configFile();
    const real = join(dir, "dotfiles/config.toml");
    mkdirSync(dirname(real));
    const before = HARD.replace(/^compact_at = 250000$/m, "$&#no space");
    writeFileSync(real, before, { mode: 0o600 });
    symlinkSync(real, cfg);
    const set = await fromTerminal("set", "layout", "review", "tuicr");
    expect(set.stdout, "the diff names the link and its file").toMatch(
      new RegExp(`^--- ${cfg} -> ${real}\n\\+\\+\\+ ${cfg} -> ${real}\n`),
    );
    expect(set.stdout).toContain('\n-review = "hunk" # comment after\n+review = "tuicr" # comment after\n');
    await fromTerminal("set", "bstack", "claude", 'x"y#z');
    expect(read(), "a quote and a # in the value, the comment after it kept").toContain(
      '\nclaude = "x\\"y#z"   # keeps the variant\n',
    );
    await fromTerminal("set", "shep", "compact_at", "1");
    expect(read(), "a comment right after its value").toContain("\ncompact_at = 1#no space\n");
    await fromTerminal("set", "shep", "compact_at", "250000");
    await fromTerminal("set", "shep", "rollover", "true");
    await fromTerminal("set", "git", "/Work/x y", "entire");
    await fromTerminal("set", "routine.deps", "at", "08:00");
    expect(read(), "a bool, bare, after the table's last key").toContain(
      "\ncompact_at = 250000#no space\nrollover = true\n",
    );
    expect(read(), "a quoted key").toContain('\n"/Work/x y" = "entire"\n');
    expect(read(), "a new table at the end").toMatch(/\n\n\[routine\.deps\]\nat = "08:00"\n$/);
    const dry = await noTerminal("set", "--dry-run", "shep", "compact_at", "1");
    expect(dry.stdout, "a dry run prints the diff").toContain(
      "\n-compact_at = 250000#no space\n+compact_at = 1#no space\n",
    );
    expect(read(), "and writes nothing").toContain("\ncompact_at = 250000#no space\n");
    await fromTerminal("unset", "routine.deps", "at");
    await fromTerminal("unset", "git", "/Work/x y");
    await fromTerminal("unset", "shep", "rollover");
    await fromTerminal("set", "bstack", "claude", "claude-bridge/claude-opus-5-5#high");
    await fromTerminal("set", "layout", "review", "hunk");
    expect(readFileSync(real, "utf8"), "the file is as it was").toBe(before);
    expect(lstatSync(cfg).isSymbolicLink() && (statSync(real).mode & 0o777) === 0o600, "link and mode kept").toBe(true);
    expect(await fromTerminal("unset", "shep", "rollover")).toEqual({
      stdout: `unchanged: ${cfg} -> ${real}\n`,
      stderr: "",
      ok: true,
      status: 0,
    });
  },
);

posixOnly("with no terminal and no card, set and unset print the diff and write nothing", async () => {
  const text = '[shep]\nrollover = false\n\n[routine.deps]\nrun = "deps"\nat = "08:00"\n';
  writeFileSync(configFile(), text);
  for (const words of [
    ["set", "shep", "rollover", "true"],
    ["unset", "shep", "rollover"],
  ]) {
    const run = await noTerminal(...words);
    expect(run.ok, words.join(" ")).toBe(false);
    expect(run.stdout, words.join(" ")).toMatch(/^--- /);
    expect(run.stderr).toContain("only from their terminal or on Shep's Decisions card");
    expect(read(), `${words.join(" ")} wrote`).toBe(text);
    expect((await noTerminal(...words, "--dry-run")).ok, `${words.join(" ")} --dry-run needs no terminal`).toBe(true);
  }
  const bool = await fromTerminal("set", "shep", "rollover", "--dry-run", "true");
  expect(bool.ok, bool.stderr).toBe(true);
  expect(bool.stdout).toContain("\n-rollover = false\n+rollover = true\n");
  const dash = await fromTerminal("set", "bstack", "claude", "--dry-run", "--", "--model");
  expect(dash.ok, dash.stderr).toBe(true);
  expect(dash.stdout).toContain('\n+claude = "--model"\n');
  expect(read(), "a dry run wrote").toBe(text);
  expect((await fromTerminal("set", "shep", "rollover", "true")).ok).toBe(true);
  expect(read(), "from a terminal it writes").toContain("rollover = true\n");
});

withFlock(
  "set --expect writes only the edit its card showed, to the file it showed, and never over a change made since",
  async () => {
    const links = join(dir, "links");
    mkdirSync(join(links, "a"), { recursive: true });
    mkdirSync(join(links, "b"));
    writeFileSync(join(links, "a/config.toml"), "[shep]\nrollover = false\n");
    writeFileSync(join(links, "b/config.toml"), "[shep]\nrollover = false\n");
    symlinkSync(join(links, "a"), join(links, "profile"));
    symlinkSync(join(links, "profile/config.toml"), configFile());
    // The hash a card's worker passes (guard.ts pinConfigEdit): of the lines a dry run adds and removes.
    const card = async () => {
      const { stdout } = await noTerminal("set", "shep", "rollover", "true", "--dry-run");
      const shown = stdout
        .split("\n")
        .filter((line) => /^[-+]/.test(line))
        .join("\n");
      return spawnSync("sha256sum", { input: shown, encoding: "utf8" }).stdout.slice(0, 64);
    };
    const apply = (hash: string) => noTerminal("set", "shep", "rollover", "true", "--expect", hash);
    let hash = await card();
    // The person edits it, or switches the profile the link goes through: the card is stale.
    writeFileSync(join(links, "a/config.toml"), "[shep]\nrollover = false # the person\n");
    let run = await apply(hash);
    expect(run.ok).toBe(false);
    expect(run.stderr).toMatch(/^error: .* changed since its card: this edit is now --- .*; nothing written\n$/s);
    hash = await card();
    rmSync(join(links, "profile"));
    symlinkSync(join(links, "b"), join(links, "profile"));
    run = await apply(hash);
    expect(run.stderr, "a switched profile").toContain("changed since its card");
    expect(readFileSync(join(links, "b/config.toml"), "utf8"), "a stale card wrote").toBe("[shep]\nrollover = false\n");
    run = await noTerminal("set", "shep", "rollover", "--expect", await card(), "--", "true");
    expect(run.ok, run.stderr).toBe(true);
    expect(readFileSync(join(links, "b/config.toml"), "utf8")).toBe("[shep]\nrollover = true\n");
    expect(lstatSync(configFile()).isSymbolicLink()).toBe(true);
  },
);

const SKIP = '["claude:except=shep", "gemini", "kimi"]';

posixOnly(
  "set writes a list as one line: in a new table, after a table's last key, or over the list there",
  async () => {
    const cfg = configFile();
    expect(await fromTerminal("set", "routine.models", "skip", SKIP)).toMatchObject({ stderr: "", ok: true });
    expect(read(), "a new table").toBe(`[routine.models]\nskip = ${SKIP}\n`);
    writeFileSync(cfg, '[routine.models]\nrun = "models"\n\n[shep]\nrollover = true\n');
    const added = await fromTerminal("set", "routine.models", "skip", '["claude:except=shep","gemini",  "kimi"]');
    expect(added.stdout, "the diff").toContain(`\n+skip = ${SKIP}\n`);
    expect(read()).toBe(`[routine.models]\nrun = "models"\nskip = ${SKIP}\n\n[shep]\nrollover = true\n`);
    writeFileSync(cfg, '[routine.models]\nskip = ["a # b"] # mine\ngo_plan = "go"\n');
    await fromTerminal("set", "routine.models", "skip", '["a \\"b\\"", "c\\\\d"]');
    expect(read(), "the comment kept").toBe(
      '[routine.models]\nskip = ["a \\"b\\"", "c\\\\d"] # mine\ngo_plan = "go"\n',
    );
    await fromTerminal("set", "routine.models", "skip", "[]");
    expect(read(), "an empty list").toBe('[routine.models]\nskip = [] # mine\ngo_plan = "go"\n');
    expect((await fromTerminal("set", "routine.issues", "source_command", '["~/bin/issues", "--json"]')).ok).toBe(true);
    expect(read()).toContain('\n[routine.issues]\nsource_command = ["~/bin/issues", "--json"]\n');
    await fromTerminal("set", "bstack", "claude", '["a"]');
    expect(read(), "a key that is no list keeps its text a string").toContain('\nclaude = "[\\"a\\"]"\n');
  },
);

posixOnly(
  "set refuses a bad list, a routine's command, and a list written over several lines, before any diff",
  async () => {
    const cfg = configFile();
    const text = '[routine.models]\nrun = "models"\nskip = ["bolt"]\n';
    const shape = `[routine.models] skip takes a one-line JSON array of strings, like '["one", "two"]'`;
    const hidden =
      "[routine.models] skip would hold a line break, a control character or an invisible one; leave it out";
    const command =
      "config set does not write a routine's command: bercail routine enable <name> --at <when> --command '<json>' adds a new routine; change an existing one's by hand";
    const multi = '[routine.models]\nskip = [\n  "bolt",\n]\n';
    for (const [was, section, key, value, error] of [
      [text, "routine.models", "skip", "gemini", shape],
      [text, "routine.models", "skip", "", shape],
      [text, "routine.models", "skip", '"gemini"', shape],
      [text, "routine.models", "skip", '["gemini",]', shape],
      [text, "routine.models", "skip", "['gemini']", shape],
      [text, "routine.models", "skip", '["gemini", 1]', shape],
      [text, "routine.models", "skip", '[["gemini"]]', shape],
      [text, "routine.models", "skip", '["gemini"] # mine', shape],
      [text, "routine.models", "skip", '["gemini",\n"kimi"]', hidden],
      [text, "routine.models", "skip", '["gem\\nini"]', hidden],
      [text, "routine.models", "skip", '["gemini\\u202e"]', hidden],
      [text, "routine.mine", "command", '["/bin/true"]', command],
      ['[routine.mine]\ncommand = ["x"]\n', "routine.mine", "command", '["y"]', command],
      [
        multi,
        "routine.models",
        "skip",
        '["kimi"]',
        `[routine.models] skip is a list bercail cannot read as one line in ${cfg}; change it by hand`,
      ],
    ] as const) {
      writeFileSync(cfg, was);
      expect(await noTerminal("set", section, key, value, "--dry-run"), `${section} ${key} ${value}`).toEqual({
        stdout: "",
        stderr: `error: ${error}\n`,
        ok: false,
        status: 1,
      });
      expect((await fromTerminal("set", section, key, value)).ok).toBe(false);
      expect(read(), `${value} wrote`).toBe(was);
    }
  },
);

posixOnly("unset refuses a list written over several lines without changing the file", async () => {
  const text = '[routine.models]\nskip = [\n  "a",\n]\n';
  writeFileSync(configFile(), text);
  const run = await fromTerminal("unset", "routine.models", "skip");
  expect(read()).toBe(text);
  expect(run).toMatchObject({ status: 1, stdout: "" });
  expect(run.stderr).toContain("[routine.models] skip is a list bercail cannot read as one line");
});

posixOnly(
  "set and unset reject malformed arguments without writing and take --expect HASH only as the final option",
  async () => {
    const text = "[shep]\nrollover = false\n";
    writeFileSync(configFile(), text);
    const hash = "0".repeat(64);
    for (const words of [
      ["set", "shep", "rollover"],
      ["set", "shep", "rollover", "--bogus"],
      ["set", "shep", "rollover", "--", "--dry-run"],
      ["set", "shep", "rollover", "--", "--expect"],
      ["set", "shep", "rollover", "true", "--dry-run=false"],
      ["set", "shep", "rollover", "true", "--expect"],
      ["set", "shep", "rollover", "true", `--expect=${hash}`],
      ["set", "shep", "rollover", "true", "--expect", hash, "--expect", hash],
      ["unset", "shep"],
      ["unset", "shep", "rollover", "true"],
      ["unset", "shep", "rollover", "--no-dry-run"],
      ["set", "shep", "rollover", "true", "--expect", hash, "--dry-run"],
      ["set", "shep", "rollover", "true", "--expect", "nothex"],
      ["set", "shep", "--expect", hash, "rollover", "true"],
      [],
    ]) {
      expect(await fromTerminal(...words), words.join(" ")).toEqual(usage);
      expect(read(), `${words.join(" ")} wrote`).toBe(text);
    }
  },
);

posixOnly("a card's write needs flock; without it a write from a terminal goes on unlocked", async () => {
  writeFileSync(configFile(), "[shep]\nrollover = false\n");
  const empty = join(dir, "empty");
  mkdirSync(empty);
  expect(await compiled(["set", "shep", "rollover", "true", "--expect", "0".repeat(64)], { path: empty })).toEqual({
    stdout: "",
    stderr:
      "error: a card's config change needs flock, so no other bercail writes between its check and its write (util-linux on Linux, brew install flock on macOS)\n",
    ok: false,
    status: 1,
  });
  expect((await compiled(["set", "shep", "rollover", "true"], { path: empty, terminal: true })).ok).toBe(true);
  expect(read()).toBe("[shep]\nrollover = true\n");
  expect(existsSync(join(dir, ".config/bercail/config.lock")), "no lock without flock").toBe(false);
});

posixOnly(
  "set refuses a key bercail does not read, a table it cannot name, a multi-line value, an array or a key written twice",
  async () => {
    const text = `${HARD}[tests]\nslots = 1\nslots = 2\n\n[routine.mine]\ncommand = ["x"]\n`;
    writeFileSync(configFile(), text);
    const cfg = configFile();
    for (const [words, error] of [
      [["shep", "session", "1"], "bercail reads no [shep] session; docs/config.md lists the keys it reads"],
      [
        ["a..b", "x", "1"],
        `a..b is not a table name; write it as a header names it: shep, routine.deps, 'policy."~/Work/a"'`,
      ],
      [["policy", "push", "main"], "bercail reads no [policy] push; docs/config.md lists the keys it reads"],
      [
        ["routine.mine", "command", "x"],
        "config set does not write a routine's command: bercail routine enable <name> --at <when> --command '<json>' adds a new routine; change an existing one's by hand",
      ],
      [
        ['policy."~/Work/a.b"', "rules", "x"],
        `[policy."~/Work/a.b"] rules is a multi-line value in ${cfg}; change it by hand`,
      ],
      [["tests", "slots", "3"], `[tests] or its slots appears twice in ${cfg}; remove one by hand first`],
    ] as const) {
      expect(await fromTerminal("set", ...words), words.join(" ")).toEqual({
        stdout: "",
        stderr: `error: ${error}\n`,
        ok: false,
        status: 1,
      });
    }
    expect(read(), "a refusal changed the file").toBe(text);
  },
);

const until = async (done: () => boolean) => {
  const deadline = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > deadline) {
      throw new Error("timed out");
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

withFlock("set waits for bash's flock on config.lock, and reads the file only once bash lets go", async () => {
  const lock = join(dir, ".config/bercail/config.lock");
  writeFileSync(configFile(), "[shep]\nrollover = false\n");
  // A stand-in flock first on PATH: it says it was asked, what its fd 3 is, and runs the real one.
  mkdirSync(join(dir, "bin"));
  writeFileSync(
    join(dir, "bin/flock"),
    `#!/bin/sh\nprintf '%s %s\\n' "$*" "$(readlink /proc/self/fd/3)" >"${dir}/asked"\nexec ${FLOCK} "$@"\n`,
  );
  chmodSync(join(dir, "bin/flock"), 0o755);
  // A writer as bash's config_copy was, holding the lock until its stdin closes.
  const holder = spawn("bash", ["-c", 'exec {fd}>>"$1"; flock -x "$fd"; echo held; read -r _', "_", lock], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  let held = false;
  holder.stdout.on("data", () => (held = true));
  await until(() => held);
  const set = compiled(["set", "shep", "rollover", "true"], { terminal: true, path: `${dir}/bin:/usr/bin:/bin` });
  await until(() => existsSync(join(dir, "asked")));
  expect(readFileSync(join(dir, "asked"), "utf8")).toBe(`-x 3 ${lock}\n`);
  // bash writes under its lock; the set must read after it.
  writeFileSync(configFile(), "[shep]\nrollover = false # bash\n");
  holder.stdin.end();
  const run = await set;
  expect(run.ok, run.stderr).toBe(true);
  expect(read()).toBe("[shep]\nrollover = true # bash\n");
});

withFlock("the lock stays held on bercail's descriptor after flock exits, until the scope ends", async () => {
  const lock = join(dir, "config.lock");
  const tryLock = () => spawnSync(FLOCK, ["-n", lock, "true"]).status;
  const inside = await Effect.runPromise(Effect.scoped(holdFlock(FLOCK, lock).pipe(Effect.map(tryLock))));
  expect(inside, "flock -n while held").toBe(1);
  expect(tryLock(), "flock -n once the scope ended").toBe(0);
});

const set = (section: string, key: string, value: string): ConfigChange => ({ op: "set", section, key, value });
const unset = (section: string, key: string): ConfigChange => ({ op: "unset", section, key });
const NO_NEWLINE =
  '[layout]\nreview = "hunk"\n\n[shep]\nrollover = false\ncompact_at = 1\n\n[tests]\nslots = 2\n\n[herdr]\nbackend = "x"';
const CRLF = '[shep]\r\nrollover = false # c\r\ncompact_at = 1\r\n\r\n[layout]\r\nreview = "hunk"\r\n';

// One row per path through _config_edit; the refusals the set test above names are
// not repeated. No backslash in a section or key: bash's awk -v took it for an escape.
const PARITY: ReadonlyArray<readonly [string, string, ConfigChange]> = [
  ["a quote and a # in the value, the comment kept", HARD, set("bstack", "claude", 'x"y#z')],
  [
    "a comment right after its value",
    HARD.replace("compact_at = 250000", "$&#no space"),
    set("shep", "compact_at", "1"),
  ],
  ["a quoted key", HARD, set("git", "/Work/x y", "entire")],
  ["after a multi-line value", HARD, set('policy."~/Work/a.b"', "push", "main")],
  ["a new table", HARD, set("routine.deps", "at", "08:00")],
  ["a backslash in a value", HARD, set("bstack", "effort", "C:\\x")],
  ["an array may be unset", '[routine.mine]\ncommand = ["x"]\n', unset("routine.mine", "command")],
  ["a table written twice", "[shep]\nrollover = true\n[shep]\n", unset("shep", "rollover")],
  ["a value that cannot read back", "[shep]\n", set("bstack", "lead", "a\u0001b")],
  ["empty: a new table", "", set("shep", "rollover", "true")],
  ["empty: unset", "", unset("shep", "rollover")],
  ["no newline: a new table", NO_NEWLINE, set("routine.deps", "at", "08:00")],
  ["no newline: far from the end", NO_NEWLINE, set("layout", "review", "tuicr")],
  ["no newline: after the last key", NO_NEWLINE, set("herdr", "backend", "y")],
  ["no newline: two changes by repeated lines", '[layout]\nreview = "x"\n# a\n# a', set("layout", "review", "y")],
  ["crlf: comment and its \\r kept", CRLF, set("shep", "rollover", "true")],
  ["crlf: no comment", CRLF, set("shep", "compact_at", "2")],
  ["a byte order mark", "\uFEFF[shep]\nrollover = false\n", set("shep", "rollover", "true")],
  ["a raw value", "[layout]\nreview = hunk\n", set("layout", "review", "tuicr")],
  ["indent kept", "[shep]\n  rollover = false # c\n", set("shep", "rollover", "true")],
  [
    "a header in a multi-line string is none",
    '[policy."~/a"]\nrules = """\n[shep]\nrollover = 1\n"""\n',
    set("shep", "rollover", "true"),
  ],
  [
    "after a line it cannot read",
    '[shep]\nrollover = true\noops\n\n[layout]\nreview = "x"\n',
    set("shep", "compact_at", "1"),
  ],
  ["unset empties the last table", '[layout]\nreview = "x"\n\n\n[shep]\nrollover = true\n', unset("shep", "rollover")],
  [
    "unset empties a middle table",
    '[layout]\nreview = "x"\n\n[shep]\nrollover = true\n\n[tests]\nslots = 1\n',
    unset("shep", "rollover"),
  ],
  [
    "unset keeps a table with a comment",
    '[layout]\nreview = "x"\n\n[shep]\n# mine\nrollover = true\n',
    unset("shep", "rollover"),
  ],
  [
    "unset keeps a table whose header has one",
    '[layout]\nreview = "x"\n\n[shep] # mine\nrollover = true\n',
    unset("shep", "rollover"),
  ],
  ["unset drops an empty table with no key", '[layout]\nreview = "x"\n\n[shep]\n', unset("shep", "rollover")],
  [
    "-0 and a big number stay",
    "[shep]\nrollover = true\ncompact_at = -0\nkeep_recent = 12345678901234567890\n",
    unset("shep", "rollover"),
  ],
  ["a whole number goes in bare", "[shep]\n", set("shep", "compact_at", "-12")],
  ["a leading 0 makes a string", "[shep]\n", set("shep", "compact_at", "012")],
];

// What lib/config.sh's _config_edit at 5b0933c7, the last bash editor, made of each
// row with BERCAIL_USER_CONFIG=/cfg/config.toml: its text, or its error.
const BASH_EDITS = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/config-edit.json"), "utf8")) as Record<
  string,
  unknown
>;

posixOnly("the edit is bash's _config_edit, text for text and error for error", () => {
  expect(Object.keys(BASH_EDITS)).toEqual(PARITY.map(([name]) => name));
  for (const [name, text, change] of PARITY) {
    expect(editConfig(text, "/cfg/config.toml", change), name).toEqual(BASH_EDITS[name]);
  }
});

// GNU diff -u -L x -L x of the same two texts.
const gnu = (was: string, now: string) => {
  writeFileSync(join(dir, "was"), was);
  writeFileSync(join(dir, "now"), now);
  const { stdout } = spawnSync("diff", ["-u", "-L", "x", "-L", "x", join(dir, "was"), join(dir, "now")], {
    encoding: "utf8",
  });
  return stdout.replace(/\n$/, "");
};

posixOnly("the diff is GNU diff -u's, line for line, on each edit", () => {
  for (const [name, text, change] of PARITY) {
    const edit = editConfig(text, "/cfg/config.toml", change);
    if ("text" in edit && edit.text !== text) {
      expect(unifiedDiff("x", text, edit.text), name).toBe(gnu(text, edit.text));
    }
  }
  // Seeded: 200 edits that change the text, each one line changed, added or removed,
  // or a run removed, among repeated lines. mulberry32, so every bit varies.
  let seed = 7;
  const rnd = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const pool = ["a", "", "[t]", "k = 1", " "];
  let compared = 0;
  while (compared < 200) {
    const lines = Array.from({ length: 1 + rnd(20) }, () => pool[rnd(pool.length)] ?? "");
    const was = `${lines.join("\n")}\n`;
    lines.splice(rnd(lines.length + 1), rnd(4), ...(rnd(2) ? [pool[rnd(pool.length)] ?? ""] : []));
    const now = lines.length > 0 ? `${lines.join("\n")}\n` : "";
    if (now !== was) {
      expect(unifiedDiff("x", was, now), JSON.stringify([was, now])).toBe(gnu(was, now));
      compared++;
    }
  }
});

it("the diff of identical texts is empty, as GNU diff prints nothing", () => {
  expect(unifiedDiff("x", "same\n", "same\n")).toBe("");
  expect(unifiedDiff("x", "", "")).toBe("");
});

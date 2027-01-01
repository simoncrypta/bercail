// bercail routine enable and disable (src/commands/routine.ts): a routine's
// entry put in or taken out of config.toml in one edit, through config set's
// read, diff, card and terminal checks. In process with TestConsole and a
// private HOME, as tests/config_set.test.ts runs config set.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Stdio } from "effect";
import { TestConsole } from "effect/testing";
import { Terminal } from "../src/commands/config.ts";
import { ExitWith } from "../src/commands/failed.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { runCli } from "../src/usage.ts";

const ROOT = join(import.meta.dirname, "..");
// As tests/config_set.test.ts: the paths are POSIX, and a card's write takes util-linux's flock.
const posixOnly = it.skipIf(process.platform === "win32");
const FLOCK = spawnSync("sh", ["-c", "command -v flock"], { encoding: "utf8" }).stdout?.trim() ?? "";
const withFlock = it.skipIf(process.platform !== "linux" || FLOCK === "");
const usage = { stdout: "", stderr: expect.stringMatching(/^[^\n]+\n$/), status: 2 };

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "routine-enable-")));
  mkdirSync(join(dir, ".config/bercail"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const configFile = () => join(dir, ".config/bercail/config.toml");
const read = () => readFileSync(configFile(), "utf8");
const write = (text: string) => writeFileSync(configFile(), text);

// The parser and the card's --expect check see the same argv, as in src/main.ts.
const routine = (words: ReadonlyArray<string>, terminal: boolean) =>
  Effect.gen(function* () {
    const args = ["routine", ...words];
    const status = yield* runCli(args).pipe(
      Effect.updateService(Stdio.Stdio, (stdio) => ({ ...stdio, args: Effect.succeed(args) })),
      Effect.match({ onSuccess: () => 0, onFailure: (error) => (error instanceof ExitWith ? error.code : 1) }),
    );
    const text = (lines: ReadonlyArray<unknown>) => lines.map((line) => `${String(line)}\n`).join("");
    return {
      stdout: text(yield* TestConsole.logLines),
      stderr: text(yield* TestConsole.errorLines),
      status,
    };
  }).pipe(
    Effect.provideService(Terminal, terminal),
    Effect.provide(
      platformLayer({ os: "linux", target: "linux-x64" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, TestConsole.layer)),
        Layer.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: { PATH: `${dirname(process.execPath)}:${process.env.PATH}`, HOME: dir, TMPDIR: dir },
            }),
          ),
        ),
      ),
    ),
    Effect.runPromise,
  );
const fromTerminal = (...words: Array<string>) => routine(words, true);
const noTerminal = (...words: Array<string>) => routine(words, false);

posixOnly(
  "enable declares a built-in at its documented schedule in one write, --at replaces its schedule, and disable takes the entry out",
  async () => {
    write("[shep]\ncompact_at = 1\n");
    expect((await fromTerminal("enable", "mistakes")).status).toBe(0);
    expect(read(), "its documented schedule").toBe(
      '[shep]\ncompact_at = 1\n\n[routine.mistakes]\nrun = "mistakes"\nat = "Mon 08:00"\n',
    );
    write(`${read()}[routine.deps]\nrun = "deps"\nevery = "4h"\n`);
    const kept = read();
    expect((await fromTerminal("enable", "deps")).stdout, "the schedule it has stays").toBe(
      `unchanged: ${configFile()}\n`,
    );
    expect(read()).toBe(kept);
    expect((await fromTerminal("enable", "deps", "--at", "08:00")).stdout, "one diff").toContain(
      '\n-every = "4h"\n+at = "08:00"\n',
    );
    expect(await fromTerminal("enable", "deps", "--at", "25:00")).toEqual(usage);
    expect(read(), "a bad time writes nothing").toContain('[routine.deps]\nrun = "deps"\nat = "08:00"\n');
    // Bash's $( ) dropped the line breaks that end the errors.
    const kept2 = read();
    write(`${kept2}[routine.rules]\nrun = "rules"\nat = "x\\n\\n"\n`);
    expect((await fromTerminal("enable", "rules")).stderr, "a value ending in line breaks").toBe(
      "error: routine rules: at must be HH:MM, or a day and HH:MM such as Mon 08:00, not x\n",
    );
    write(kept2);
    await fromTerminal("disable", "mistakes");
    expect(read(), "mistakes went, deps stays").toBe(
      '[shep]\ncompact_at = 1\n\n[routine.deps]\nrun = "deps"\nat = "08:00"\n',
    );
    expect((await fromTerminal("disable", "deps", "--dry-run")).status).toBe(0);
    expect(read(), "a dry run writes nothing").toContain("[routine.deps]");
    await fromTerminal("disable", "deps");
    expect(read(), "both entries gone").toBe("[shep]\ncompact_at = 1\n");
    // Every built-in has the schedule enable gives it.
    for (const name of readdirSync(join(ROOT, "lib/routine")).flatMap(
      (file) => /^(.*)\.sh$/.exec(file)?.slice(1) ?? [],
    )) {
      expect((await noTerminal("enable", name, "--dry-run")).stdout, name).toMatch(/\n\+(at|every) = "/);
    }
  },
);

posixOnly(
  "enable takes no name that is not a built-in nor declared, and disable leaves your own command, which only its entry holds",
  async () => {
    const text = '[routine.mine]\ncommand = ["/bin/true", "mine"]\nevery = "4h"\n';
    write(text);
    expect(await fromTerminal("enable", "nope")).toEqual({
      stdout: "",
      stderr:
        "error: no built-in nope (lib/routine/<name>.sh); use --at <when> --command <json> for a new routine (docs/routines.md)\n",
      status: 1,
    });
    expect(await fromTerminal("disable", "mine")).toEqual({
      stdout: "",
      stderr:
        "error: routine mine runs your own command, which only its entry holds; bercail routine pause mine stops it, or remove [routine.mine] by hand\n",
      status: 1,
    });
    expect(read(), "a refusal changed the file").toBe(text);
    expect((await fromTerminal("enable", "mine", "--at", "07:00")).status).toBe(0);
    expect(read(), "your own routine takes a schedule").toBe(
      '[routine.mine]\ncommand = ["/bin/true", "mine"]\nat = "07:00"\n',
    );
  },
);

posixOnly("enable --command validates the whole request before editing and never replaces a routine", async () => {
  const args = ["enable", "copy", "--at", "13:00", "--command"];
  const text = "[shep]\nrollover = false\n";
  write(text);
  const argv = '["copy"]';
  expect((await noTerminal(...args, argv, "--dry-run")).status).toBe(0);
  for (const bad of [
    [],
    ["copy"],
    ["[]"],
    ['[""]'],
    ['["copy", 1]'],
    ['[["copy"]]'],
    ['["copy",\n"arg"]'],
    ['["copy", "a\\nb"]'],
    ['["copy", "\\u202e"]'],
    [argv, "--command", argv],
  ]) {
    expect(await fromTerminal(...args, ...bad), JSON.stringify(bad)).toEqual(usage);
  }
  expect(await fromTerminal("enable", "copy", "--command", argv)).toEqual(usage);
  expect(await fromTerminal("enable", "copy", "--at", "13:00\n", "--command", argv)).toEqual(usage);
  expect(await fromTerminal("enable", "bad.name", "--at", "13:00", "--command", argv)).toEqual(usage);
  expect(read()).toBe(text);
  for (const existing of [
    '[routine."copy"]\n',
    '[routine.copy]\nrun = "deps"\nat = "08:00"\n',
    '[routine.copy]\ncommand = ["old"]\ncommand = ["other"]\n',
    '[routine.copy]\ncommand = """a\nb"""\n',
  ]) {
    write(existing);
    expect((await fromTerminal(...args, argv)).status).toBe(1);
    expect(read()).toBe(existing);
  }
});

withFlock(
  "enable --command needs a terminal or the card for this file, even when the added lines stay the same",
  async () => {
    const args = ["enable", "copy", "--at", "Mon 13:00", "--command", JSON.stringify(["copy", "a # b", '"', "\\", ""])];
    const text = "[shep]\nrollover = false\n";
    write(text);
    const refused = await noTerminal(...args);
    expect(refused.status).toBe(1);
    expect(read()).toBe(text);
    const lines = refused.stdout
      .split("\n")
      .filter((line) => /^[-+]/.test(line))
      .join("\n");
    const hash = createHash("sha256").update(lines).digest("hex");
    const changed = `${text}# mine\n`;
    write(changed);
    const stale = await noTerminal(...args, "--expect", hash);
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain("changed since its card");
    expect(read()).toBe(changed);
    write(text);
    expect((await noTerminal(...args, "--expect", hash)).status).toBe(0);
    expect(read()).toBe(`${text}\n[routine.copy]\ncommand = ["copy", "a # b", "\\"", "\\\\", ""]\nat = "Mon 13:00"\n`);
  },
);

posixOnly("enable issues runs it every 4h, and disable keeps an entry whose source command only it holds", async () => {
  write("");
  await fromTerminal("enable", "issues");
  expect(read(), "every 4h").toBe('[routine.issues]\nrun = "issues"\nevery = "4h"\n');
  expect((await fromTerminal("enable", "issues", "--at", "09:00")).stdout, "--at replaces it").toContain(
    '\n-every = "4h"\n+at = "09:00"\n',
  );
  write(`${read()}repo = "~/src/a"\nlabel = "night"\nsource = "beads"\n`);
  await fromTerminal("disable", "issues");
  expect(read(), "the whole entry goes").toBe("");
  const own = '[routine.issues]\nrun = "issues"\nsource = "command"\nsource_command = ["~/bin/issues", "--json"]\n';
  write(own);
  await fromTerminal("enable", "issues");
  expect(read(), "enable keeps the source command").toBe(`${own}every = "4h"\n`);
  const disable = await fromTerminal("disable", "issues");
  expect(disable.status).toBe(1);
  expect(disable.stderr).toContain("bercail routine pause issues stops it");
  expect(read()).toBe(`${own}every = "4h"\n`);
});

posixOnly("disable removes a models routine's preferences with its schedule", async () => {
  write('[routine.weekly]\nrun = "models"\nat = "Mon 08:00"\nskip = ["bolt"]\ngo_plan = "go-plus"\n');
  expect((await fromTerminal("disable", "weekly")).status).toBe(0);
  expect(read()).toBe("");
});

posixOnly("disable keeps the whole routine when skip is a list written over several lines", async () => {
  const text = '[routine.models]\nrun = "models"\nat = "Mon 08:00"\nskip = [\n  "bolt",\n]\n';
  write(text);
  const run = await fromTerminal("disable", "models");
  expect(read()).toBe(text);
  expect(run).toMatchObject({ status: 1, stdout: "" });
  expect(run.stderr).toContain("[routine.models] skip is a list bercail cannot read as one line");
});

posixOnly(
  "enable night runs it every hour by default, and disable removes both its hours and its review budget mode",
  async () => {
    write("");
    await fromTerminal("enable", "night");
    expect(read()).toBe('[routine.night]\nrun = "night"\nevery = "1h"\n');
    write(`${read()}hours = "all"\nreview_budget_mode = "advisory"\n`);
    await fromTerminal("disable", "night");
    expect(read(), "the whole entry goes").toBe("");
  },
);

posixOnly(
  "with no terminal and no card, enable and disable print the diff and write nothing, as from an agent's shell",
  async () => {
    const text = '[shep]\nrollover = false\n\n[routine.deps]\nrun = "deps"\nat = "08:00"\n';
    write(text);
    for (const words of [
      ["enable", "mistakes"],
      ["disable", "deps"],
    ]) {
      const run = await noTerminal(...words);
      expect(run.status, words.join(" ")).toBe(1);
      expect(run.stdout, words.join(" ")).toMatch(/^--- /);
      expect(run.stderr).toContain("only from their terminal or on Shep's Decisions card");
      expect(read(), `${words.join(" ")} wrote`).toBe(text);
      const dry = await noTerminal(...words, "--dry-run");
      expect(dry.status, `${words.join(" ")} --dry-run needs no terminal`).toBe(0);
      expect(read(), `${words.join(" ")} --dry-run wrote`).toBe(text);
    }
  },
);

withFlock("enable and disable --expect write only the edit shown on the card, never a stale one", async () => {
  write("[shep]\nrollover = false\n");
  // The hash a card's worker passes (guard.ts pinConfigEdit): of the lines a dry run adds and removes.
  const card = async (verb: string) => {
    const { stdout, stderr, status } = await noTerminal(verb, "deps", "--dry-run");
    expect(status, stderr).toBe(0);
    const shown = stdout
      .split("\n")
      .filter((line) => /^[-+]/.test(line))
      .join("\n");
    return createHash("sha256").update(shown).digest("hex");
  };
  const hash = await card("enable");
  // The person declares it since, as a card's edit would not.
  const theirs = '[shep]\nrollover = false\n\n[routine.deps]\nrun = "deps"\n';
  write(theirs);
  const stale = await noTerminal("enable", "deps", "--expect", hash);
  expect(stale.status).toBe(1);
  expect(stale.stderr).toMatch(/^error: .* changed since its card: this edit is now --- .*; nothing written\n$/s);
  expect(read(), "a stale card wrote").toBe(theirs);
  const run = await noTerminal("enable", "deps", "--expect", await card("enable"));
  expect(run.status, run.stderr).toBe(0);
  expect(read()).toBe(`${theirs}at = "08:00"\n`);
  const disable = await noTerminal("disable", "deps", "--expect", await card("disable"));
  expect(disable.status, disable.stderr).toBe(0);
  expect(read()).toBe("[shep]\nrollover = false\n");
});

for (const words of [
  ["--dry-run", "deps", "--at", "09:00"],
  ["deps", "--at=09:00", "--dry-run"],
  ["--at", "09:00", "deps", "--dry-run"],
]) {
  posixOnly(`enable ${words.join(" ")} previews without writing, even from a terminal`, async () => {
    write("");
    const run = await fromTerminal("enable", ...words);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain('+at = "09:00"\n');
    expect(read(), "a dry run wrote").toBe("");
  });
}

posixOnly(
  "enable and disable reject malformed arguments without writing and take --expect HASH only as the final option",
  async () => {
    const text = '[routine.deps]\nrun = "deps"\n\n[routine.--dry-run]\nrun = "deps"\n';
    write(text);
    const hash = "0".repeat(64);
    for (const words of [
      ["enable"],
      ["enable", "deps", "x"],
      ["enable", "deps", "--at"],
      ["enable", "deps", "--at", ""],
      ["enable", "deps", "--at", "09:00", "--at", "10:00"],
      ["enable", "deps", "--no-dry-run"],
      ["enable", "deps", "--dry-run", "--dry-run"],
      ["enable", "deps", "--expect", hash, "--dry-run"],
      ["enable", "deps", "--expect", "nothex"],
      ["enable", "deps", "--expect", hash, "--expect", hash],
      ["enable", "deps", `--expect=${hash}`],
      ["enable", "--expect", hash, "deps"],
      ["disable"],
      ["disable", "deps", "x"],
      ["disable", "deps", "--at", "08:00"],
      ["disable", "deps", "--dry-run=false"],
      ["disable", "deps", "--expect", hash.slice(1)],
      ["disable", "deps", "--expect", "g".repeat(64)],
      ["disable", "--", "--dry-run"],
    ]) {
      expect(await fromTerminal(...words), words.join(" ")).toEqual(usage);
      expect(read(), `${words.join(" ")} wrote`).toBe(text);
    }
  },
);

posixOnly("a name config.toml quotes is written and named quoted, and its errors say so", async () => {
  write('[routine."a.b"]\ncommand = ["x"]\nat = "08:00"\n');
  expect((await fromTerminal("enable", "a b")).stderr).toBe(
    "error: no built-in a b (lib/routine/<name>.sh); use --at <when> --command <json> for a new routine (docs/routines.md)\n",
  );
  expect((await fromTerminal("enable", "a.b", "--at", "09:00")).stderr).toBe(
    'error: routine "a.b": a name is letters, digits, - and _, at most 64 of them\n',
  );
  expect((await fromTerminal("disable", "a.b")).stderr).toBe(
    'error: routine "a.b" runs your own command, which only its entry holds; bercail routine pause a.b stops it, or remove [routine.a.b] by hand\n',
  );
  write('[shep]\nrollover = true\n\n[routine."x y"]\nrun = "deps"\nat = "08:00"\n');
  await fromTerminal("disable", "x y");
  expect(read(), "its quoted table goes").toBe("[shep]\nrollover = true\n");
});

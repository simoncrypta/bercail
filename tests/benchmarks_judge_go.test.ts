import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vite-plus/test";
import { cost } from "../benchmarks/judge/prices.ts";

const setup = (scenario: string, extra: string[] = [], model = "glm-5.3") => {
  const home = mkdtempSync(join(tmpdir(), "go-judge-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, "cases"));
  writeFileSync(join(home, "cases/a.json"), JSON.stringify({ id: "a", tree: "", base: "base" }));
  writeFileSync(join(home, "trace"), "");
  const fake = join(import.meta.dirname, "./judge_go_fake.ts");
  const git = '#!/bin/sh\n: > "$HOME/checkout"\nif [ -n "$GIT_INDEX_FILE" ]; then : > "$GIT_INDEX_FILE"; fi\n';
  writeFileSync(join(home, "git"), git, { mode: 0o700 });
  writeFileSync(join(home, "pi"), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o700 });
  const cli = join(import.meta.dirname, "../benchmarks/judge/run.ts");
  const args = ["--import", fake, cli, "--archive", home, "--model", `opencode-go/${model}`, ...extra];
  if (scenario !== "balance" && !extra.includes("--go-balance-ok")) args.push("--go-balance-off");
  const vars = "HOME TMPDIR PATH XDG_CONFIG_HOME XDG_STATE_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_RUNTIME_DIR";
  const env = { ...Object.fromEntries(vars.split(" ").map((name) => [name, home])), SCENARIO: scenario };
  return { home, args, env };
};

const run = (scenario: string, extra?: string[], model?: string) => {
  const { home, args, env } = setup(scenario, extra, model);
  const input = ["stdin", "pilot", "balance", "conflict"].includes(scenario) ? "" : "fake-private-key\n";
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { encoding: "utf8", input, env });
  expect(stdout + stderr).not.toContain("fake-private-key");
  return { status, stdout, stderr, trace: readFileSync(join(home, "trace"), "utf8").trim() };
};

it("finishes both reviews serially even with multiple workers requested", () => {
  const r = run("below", ["--jobs", "3"]);
  expect(r.trace, r.stderr).toBe("meter pi toolUse stop meter pi toolUse stop");
  expect(r.status).toBe(0);
});

const models = ["glm-5.3", "kimi-k3.1-pro", "deepseek-v4.1-flash"];
it.each(models)("runs %s through a tool turn at 74 percent and stops the next review at 75", (model) => {
  const r = run("next", [], model);
  expect(r.trace, r.stderr).toBe("meter pi toolUse stop meter");
  expect(r.stdout).toContain(`silent opencode-go/${model}`);
  expect(r.status).toBe(2);
});

it("keeps the Go hold with --go-balance-ok", () => {
  const r = run("next", ["--go-balance-ok"]);
  expect(r.trace, r.stderr).toBe("meter pi toolUse stop meter");
  expect(r.status).toBe(2);
  expect(r.stderr).toContain("75% used, at or above --hold 0.75");
});

it("skips reviews another runner finished while a piped key was pending", async () => {
  const { home, args, env } = setup("resume");
  const pipe = '{ IFS= read -r key && printf "%s" "$key"; } | "$@"';
  const delayed = spawn("/bin/sh", ["-c", pipe, "_", process.execPath, ...args], { env });
  onTestFinished(() => {
    delayed.stdin.end();
  });
  const closed = once(delayed, "close");
  const ready = Promise.race([once(delayed.stderr, "data"), closed]);
  let errors = "";
  delayed.stderr.on("data", (chunk) => {
    errors += String(chunk);
  });
  expect(String((await ready)[0])).toContain("waiting for key");
  const input = "fake-private-key\n";
  const other = spawnSync(process.execPath, args, { env: { ...env, SCENARIO: "below" }, input, encoding: "utf8" });
  expect(other.status, other.stderr).toBe(0);
  delayed.stdin.end(input);
  expect((await closed)[0], errors).toBe(0);
  expect(readFileSync(join(home, "trace"), "utf8").trim()).toBe("meter pi toolUse stop meter pi toolUse stop");
});

const stops = "rolling weekly monthly custom over stale expired missing limited denied network checkout".split(" ");
it.each(stops)("stops Go before starting Pi: %s", (scenario) => {
  const r = run(scenario, scenario === "custom" ? ["--hold", "0.6"] : []);
  expect(r.trace, r.stderr).toBe("meter");
  expect(r.status).toBe(2);
  expect(r.stderr).toContain("Go");
});

it.each([
  ["pilot", "unknown --pilot case: typo", "--pilot", "a", "--pilot", "typo"],
  ["mixed", "run Go separately", "--model", "claude-bridge/claude-sonnet-5-6"],
  ["balance", "--go-balance-off"],
  ["conflict", "exactly one", "--go-balance-off", "--go-balance-ok"],
  ["stdin", "stdin", "--key", "ignored"],
])("rejects bad Go setup before the first meter read: %s", (scenario, message, ...args) => {
  const r = run(scenario, args);
  expect(r.trace).toBe("");
  expect(r.status).not.toBe(0);
  expect(r.stderr).toContain(message);
});

it.each(["1.01", "nan", "0"])("rejects --hold %s", (hold) => {
  const r = run("invalid", ["--hold", hold]);
  expect(r.status).toBe(2);
  expect(r.stderr).toContain("--hold");
});

it("prices DeepSeek by the request's UTC weekday and hour", () => {
  const model = "opencode-go/deepseek-v4.1-flash";
  const tokens = { input: 0, cacheWrite: 1_000_000, cacheRead: 0, output: 32_000 };
  expect(cost(model, tokens, new Date("2026-12-28T06:00Z"))).toBe(0.3384);
  expect(cost(model, tokens, new Date("2026-12-28T10:00Z"))).toBe(0.1692);
  expect(cost(model, tokens, new Date("2026-12-27T06:00Z"))).toBe(0.1692);
});

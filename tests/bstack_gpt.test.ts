import { existsSync, lstatSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { configured, hasArgs, nonempty, restricted, roleIs } from "./bstack_fixture.ts";
import { json } from "./shell.ts";

const astra = "openai/gpt-6.3-astra:high";
const sol = "openai/gpt-6.2-sol:high";
const both = "openai claude-bridge";
const gptOnly = "gpt_only = true\n";
const models = (profile: string) => readFileSync(join(profile, "models"), "utf8").replace(/\n+$/, "");

it("GPT-only overrides pins for every role and keeps the guard and read-only reviewer", (ctx) => {
  const { config, deploy, profile, run } = configured(ctx, both);
  config(`gpt_only = true
lead = "claude"
build = "fable"
judge = "openai/gpt-6.3-astra#low"
gpt = "claude-bridge/claude-opus-5"
fable = "claude-bridge/claude-fable-5-2"
opencode = "opencode-go/glm-5.4"
`);
  deploy();
  roleIs(profile, "bstack-builder", astra);
  roleIs(profile, "bstack-autopilot", astra);
  roleIs(profile, "bstack-judge", sol);
  const roles: Record<string, string[]> = json(join(profile, "roles.json"));
  for (const name of ["builder-fable", "judge-fable", "builder-gpt", "judge-sol", "judge-claude"]) {
    expect(roles).not.toHaveProperty(`bstack-${name}`);
  }
  const lead: string[] = json(join(profile, "lead.json"));
  expect(lead.slice(1, 3)).toEqual(["--model", astra]);
  for (const argv of [lead, ...Object.values(roles)]) {
    hasArgs(argv, "-e", join(profile, "extensions/guard.ts"));
    for (const arg of argv) expect(arg).not.toContain("claude");
  }
  const review: string[] = json(join(profile, "review.json"));
  expect(review.slice(1, 3)).toEqual(["--model", sol]);
  hasArgs(review, "-e", join(profile, "extensions/review.ts"), "--tools", "read,grep,find,ls");
  expect(models(profile)).toBe("gpt_only=true\ngpt=openai/gpt-6.3-astra#high\njudge=openai/gpt-6.2-sol#high");
  expect(run("bstack_status").stdout).toContain(`judge = ${sol}`);
});

it("turning GPT-only off restores mixed dispatch on the next deploy", (ctx) => {
  const { config, deploy, profile } = configured(ctx, both);
  config(gptOnly);
  deploy();
  roleIs(profile, "bstack-judge", sol);
  config('gpt_only = false\nopencode = "opencode-go/glm-5.4"\n');
  deploy({ FAKE_NEW_MODELS: "opencode-go/glm-5.4" });
  roleIs(profile, "bstack-builder", astra);
  roleIs(profile, "bstack-judge", astra);
  expect(models(profile)).toMatch(/^fable=claude-bridge\//m);
  expect(models(profile).split("\n")).toContain("opencode=opencode-go/glm-5.4");
});

function desk(ctx: TestContext, ready = "openai") {
  const fixture = configured(ctx, ready, "basename", "cut");
  const { home, env, run } = fixture;
  const log = join(home, "launched");
  env.FAKE_PI_LAUNCH_LOG = log;
  function blocked() {
    const result = run('"$ROOT/bin/bercail-desk-agent"', {}, 1);
    expect(existsSync(log), result.stderr).toBe(false);
  }
  return { ...fixture, blocked };
}

function linkedProfile({ home, profile, deploy, run, stub }: ReturnType<typeof desk>, ...files: string[]) {
  deploy();
  for (const file of files) {
    const saved = join(home, basename(file));
    renameSync(join(profile, file), saved);
    symlinkSync(saved, join(profile, file));
  }
  // Refuse one removal, whether a GPT-only unlink or a mixed move aside.
  for (const tool of ["rm", "mv"]) {
    stub(
      tool,
      `case "$2" in */pi/"$DENIED")
  if [ -n "$DENIED" ]; then printf '%s' "$2" >"$HOME/denied"; exit 1; fi;;
esac
exec "$FAKE_BIN/../tools/${tool}" "$@"`,
    );
  }
  return (file: string) => {
    run("deploy_bstack || exit $?", { DENIED: file }, 1);
    expect(readFileSync(join(home, "denied"), "utf8")).toBe(join(profile, file));
  };
}

function failCopy({ run, home }: ReturnType<typeof configured>, source: string) {
  run(`source "$ROOT/tests/bstack.bash"; fail_copy ${source}; deploy_bstack || exit $?`, {}, 1);
  expect(statSync(join(home, "failed")).isFile()).toBe(true);
}

it("GPT-only blocks the ready pair before unlinking launchers, even if the second unlink fails", (ctx) => {
  const fixture = desk(ctx);
  const { config, home, profile, blocked } = fixture;
  config(gptOnly);
  const deny = linkedProfile(fixture, "roles.json", "review.json");
  deny("review.json");
  blocked();
  expect(lstatSync(join(profile, "roles.json"), { throwIfNoEntry: false })?.isSymbolicLink()).not.toBe(true);
  expect(lstatSync(join(profile, "review.json")).isSymbolicLink()).toBe(true);
  for (const file of ["roles.json", "review.json"])
    expect(Object.keys(json(join(home, file))).length).toBeGreaterThan(0);
});

it("GPT-only refuses the old mixed desk even when the first invalidation write fails", (ctx) => {
  const fixture = desk(ctx, both);
  fixture.deploy();
  fixture.config(gptOnly);
  failCopy(fixture, "disabled");
  expect(models(fixture.profile)).toMatch(/^claude=claude-bridge\//m);
  fixture.blocked();
});

it("a linked mixed lead or reviewer that cannot be removed keeps the old roles and extensions", (ctx) => {
  const fixture = desk(ctx);
  const { profile } = fixture;
  const deny = linkedProfile(fixture, "extensions/fallback.ts", "lead.json", "review.json");
  for (const file of ["lead.json", "review.json"]) {
    deny(file);
    expect(lstatSync(join(profile, "lead.json")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(profile, "review.json")).isSymbolicLink()).toBe(true);
    nonempty(join(profile, "roles.json"), join(profile, "web-reader.json"), join(profile, "extensions/fallback.ts"));
  }
});

it("a read-only mixed profile keeps the extensions its regular launchers need", (ctx) => {
  if (process.geteuid?.() === 0) ctx.skip("root can write to a 0555 directory");
  const fixture = desk(ctx);
  const { config, profile, run } = fixture;
  linkedProfile(fixture, "extensions/fallback.ts");
  config('gpt = "openai/gpt-6.1-sol"\n');
  restricted(profile, 0o555, 0o755, () => run("rc=0; deploy_bstack || rc=$?; [[ $rc == 1 ]]"));
  nonempty(join(profile, "lead.json"), join(profile, "roles.json"), join(profile, "extensions/fallback.ts"));
});

it("a failed mixed launcher update cannot start a new lead with yesterday's roles", (ctx) => {
  const fixture = desk(ctx);
  fixture.deploy();
  fixture.config('gpt = "openai/gpt-6.1-sol"\n');
  failCopy(fixture, "roles.json again");
  fixture.blocked();
});

it("GPT-only publishes readiness last even when rollback cannot clear the new lead", (ctx) => {
  const fixture = desk(ctx);
  fixture.config(gptOnly);
  failCopy(fixture, "roles.json again");
  expect(json(join(fixture.profile, "lead.json"))[0]).toBe("pi");
  expect(models(fixture.profile)).toBe("gpt_only=true");
  fixture.blocked();
});

function disabled(profile: string) {
  expect(json(join(profile, "roles.json"))).toEqual({});
  for (const file of ["lead", "review", "web-reader"]) expect(json(join(profile, `${file}.json`))).toEqual([]);
  expect(models(profile)).toBe("gpt_only=true");
}

it("GPT-only reconfigure fails with commands disabled if a stale extension cannot be replaced", (ctx) => {
  const { config, deploy, profile, stub, run } = configured(ctx, both, "basename", "ln");
  deploy();
  writeFileSync(join(profile, "extensions/fallback.ts"), "stale\n");
  config(gptOnly);
  stub("tuicr", "echo 99.0.0");
  stub(
    "cp",
    `case " $* " in *'/src/pi/extensions/fallback.ts '*) echo 'cannot copy fallback.ts' >&2; exit 1;; esac
exec "$FAKE_BIN/../tools/cp" "$@"`,
  );
  const { stdout, stderr } = run('"$ROOT/bin/bercail" reconfigure', {}, 1);
  expect(stdout + stderr).toContain("cannot copy fallback.ts");
  disabled(profile);
});

it("GPT-only keeps roles disabled when the sibling model listener cannot be installed", (ctx) => {
  const fixture = configured(ctx, "openai");
  fixture.config(gptOnly);
  failCopy(fixture, "config/pi/extensions/bercail-desk.ts");
  expect(json(join(fixture.profile, "roles.json"))).toEqual({});
  expect(models(fixture.profile)).toBe("gpt_only=true");
});

it("GPT-only refuses a missing login, Astra or Sol without leaving old commands runnable", (ctx) => {
  const { config, env, deploy, profile } = configured(ctx, both);
  for (const [available, login] of [
    ["gpt-6.3-astra", both],
    ["gpt-6.2-sol", both],
    ["gpt-6.3-astra gpt-6.2-sol", "claude-bridge"],
  ]) {
    config();
    deploy();
    config(gptOnly);
    env.FAKE_GPT_MODELS = available;
    env.FAKE_PI_READY = login;
    const { stdout, stderr } = deploy({}, 1);
    expect(stdout + stderr).toContain("GPT-only");
    disabled(profile);
  }
});

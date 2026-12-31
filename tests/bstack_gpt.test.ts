import { existsSync, lstatSync, readFileSync, renameSync, statSync, symlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, it } from "vite-plus/test";
import { configured, nonempty, restricted } from "./bstack_fixture.ts";

function linkedProfile({ home, profile, deploy, run, stub }: ReturnType<typeof configured>, ...files: string[]) {
  deploy();
  for (const file of files) {
    const saved = join(home, basename(file));
    renameSync(join(profile, file), saved);
    symlinkSync(saved, join(profile, file));
  }
  // Refuse one move aside.
  stub(
    "mv",
    `case "$2" in */pi/"$DENIED")
  if [ -n "$DENIED" ]; then printf '%s' "$2" >"$HOME/denied"; exit 1; fi;;
esac
exec "$FAKE_BIN/../tools/mv" "$@"`,
  );
  return (file: string) => {
    run("deploy_bstack || exit $?", { DENIED: file }, 1);
    expect(readFileSync(join(home, "denied"), "utf8")).toBe(join(profile, file));
  };
}

it("a linked lead or reviewer that cannot be removed keeps the old roles and extensions", (ctx) => {
  const fixture = configured(ctx, "openai");
  const { profile } = fixture;
  const deny = linkedProfile(fixture, "extensions/fallback.ts", "lead.json", "review.json");
  for (const file of ["lead.json", "review.json"]) {
    deny(file);
    expect(lstatSync(join(profile, "lead.json")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(profile, "review.json")).isSymbolicLink()).toBe(true);
    nonempty(join(profile, "roles.json"), join(profile, "web-reader.json"), join(profile, "extensions/fallback.ts"));
  }
});

it("a read-only profile keeps the extensions its regular launchers need", (ctx) => {
  if (process.geteuid?.() === 0) ctx.skip("root can write to a 0555 directory");
  const fixture = configured(ctx, "openai");
  const { config, profile, run } = fixture;
  linkedProfile(fixture, "extensions/fallback.ts");
  config('gpt = "openai/gpt-6.1-sol"\n');
  restricted(profile, 0o555, 0o755, () => run("rc=0; deploy_bstack || rc=$?; [[ $rc == 1 ]]"));
  nonempty(join(profile, "lead.json"), join(profile, "roles.json"), join(profile, "extensions/fallback.ts"));
});

it("a failed launcher update cannot start a new lead with yesterday's roles", (ctx) => {
  const { home, deploy, config, run } = configured(ctx, "openai", "basename", "cut");
  deploy();
  config('gpt = "openai/gpt-6.1-sol"\n');
  run('source "$ROOT/tests/bstack.bash"; fail_copy roles.json; deploy_bstack || exit $?', {}, 1);
  expect(statSync(join(home, "failed")).isFile()).toBe(true);
  const log = join(home, "launched");
  const result = run('"$ROOT/bin/bercail-desk-agent"', { FAKE_PI_LAUNCH_LOG: log }, 1);
  expect(existsSync(log), result.stderr).toBe(false);
});

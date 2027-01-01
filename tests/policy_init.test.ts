// Policy init prepares files in an explicitly named checkout, never trust.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { BATS_RUN } from "./bats_run.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture() {
  const { dir, bin, env, source } = shellChild();
  writeFileSync(join(bin, "node"), `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`);
  env.BATS_TEST_TMPDIR = dir;
  env.GIT_ALLOW_PROTOCOL = "file";
  for (const tool of ["mise", "wget"]) {
    writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*" >>"$BATS_TEST_TMPDIR/blocked"\nexit 127\n`, {
      mode: 0o777,
    });
  }
  const { direct, predicate, localOut, stdout } = await source(String.raw`{
    setup() {
      set -o pipefail
      export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
      export GIT_CONFIG_GLOBAL="$BATS_TEST_TMPDIR/gitconfig" GIT_CONFIG_NOSYSTEM=1
      local variable
      for variable in $(compgen -v | grep -E '^(HC|HERDR|BERCAIL|BEADS|BD|HANDOFF)_|^BASH_ENV$'); do unset "$variable"; done
      git config --global user.name test
      git config --global user.email test@example.com
      git config --global init.defaultBranch main
      CONFIG="$XDG_CONFIG_HOME/bercail/config.toml"
      TRUST="$XDG_STATE_HOME/bercail/policy-trust.json"
      mkdir -p "$(dirname "$CONFIG")" "$(dirname "$TRUST")"
      printf '# owner config\n' >"$CONFIG"
      printf '{}\n' >"$TRUST"
      export TOOL_CALLS="$BATS_TEST_TMPDIR/tool-calls"
      local tool
      for tool in hc gh gt origin entire pi bd curl op; do
        printf '#!/bin/sh\nprintf "%%s %%s\\n" "%s" "$*" >>"$TOOL_CALLS"\nexit 91\n' "$tool" >"$BATS_TEST_TMPDIR/bin/$tool"
        chmod +x "$BATS_TEST_TMPDIR/bin/$tool"
      done
      REPO="$BATS_TEST_TMPDIR/repo with spaces"
      git init -q "$REPO"
      git -C "$REPO" remote add origin https://example.com/repo.git
      printf 'baseline\n' >"$REPO/file.txt"
      git -C "$REPO" add file.txt
      git -C "$REPO" commit -q -m init
    }
    setup

    policy() { "$ROOT/bin/bercail" policy "$@"; }
    init_guarded() { policy init --repo "$REPO" --profile guarded --backend gh "$@"; }
    init_entire() { policy init --repo "$REPO" --profile branch-trail --backend entire "$@"; }
    entire_remote() {
      git -C "$REPO" remote set-url origin entire://example.com/et/sample-project/sample-repo
      mkdir -p "$REPO/.entire"
      printf '{"enabled":true}\n' >"$REPO/.entire/settings.json"
    }
    capture() { ${BATS_RUN}; }
  }`);
  async function check(body: string, detail?: string) {
    const passed = await predicate(body);
    const message = !passed && detail ? await direct(`printf -v _sc_out %s "${detail}"`) : body;
    expect(passed, message).toBe(true);
  }
  return { direct, check, predicate, localOut, stdout };
}

it("init previews explicit guarded policy without writing any destination or owner state", async () => {
  const { direct, check } = await fixture();
  await direct(`declare before
    before="$(sha256sum "$CONFIG" "$TRUST" "$REPO/.git/index")"
    capture policy init --repo "$REPO" --profile guarded --backend gh --verify sample`);
  await check('[[ "$status" -eq 0 ]]', "explicit preview failed: $output");
  await check(
    '[[ "$output" == *"$REPO/.bercail/policy.toml"* && "$output" == *"$REPO/.agents/skills/verify-sample/SKILL.md"* ]]',
    "preview omits destinations: $output",
  );
  await check(
    `[[ "$output" == *'push = "ask"'* && "$output" != *'commit ='* && "$output" == *'review = "always"'* && "$output" == *'INCOMPLETE'* ]]`,
    "preview omits safe contents: $output",
  );
  await check('[[ ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" ]]');
  await check('[[ "$(sha256sum "$CONFIG" "$TRUST" "$REPO/.git/index")" == "$before" && ! -e "$TOOL_CALLS" ]]');
});

it("compiled init still previews when unrelated commands cannot load", async () => {
  const { direct, check } = await fixture();
  const hook = `import { registerHooks } from 'node:module';
    registerHooks({ load(url, context, next) {
      if (/\\/src\\/commands\\/(?!failed\\.ts$|policy\\.ts$)/.test(url)) throw new Error('unexpected command: ' + url);
      return next(url, context);
    }});`;
  await direct(
    'capture node --import "$1" "$ROOT/src/main.ts" policy init --repo "$REPO" --profile guarded --backend gh',
    `data:text/javascript,${encodeURIComponent(hook)}`,
  );
  await check('[[ "$status" -eq 0 && "$output" == *"Preview only:"* ]]', "$output");
});

it("compiled init previews the exact diff before creating both targets without trust", async () => {
  const { direct, check } = await fixture();
  await direct(`declare file before preview escaped
    export LC_ALL=C
    mv "$REPO" "$REPO-é"
    REPO="$REPO-é"
    printf -v escaped %q "$REPO"
    native_init() { node "$ROOT/src/main.ts" policy init --repo "$REPO" --profile branch-pr --backend gh --verify example "$@"; }
    before="$(sha256sum "$CONFIG" "$TRUST")"
    capture native_init`);
  await check('[[ "$status" -eq 0 && ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" ]]', "$output");
  await check(
    '[[ "$output" == *"policy show --json $escaped"* && "$output" == *"policy trust $escaped"* ]]',
    "$output",
  );
  await direct(`preview="$output"
    capture native_init --write`);
  await check('[[ "$status" -eq 0 && "$(sha256sum "$CONFIG" "$TRUST")" == "$before" ]]', "$output");
  for (const path of [".bercail/policy.toml", ".agents/skills/verify-example/SKILL.md"]) {
    await direct('file="$REPO/$1"', path);
    await check(
      `[[ -s "$file" && "$preview" == *"Target: $file
sha256: $(sha256sum "$file" | cut -d' ' -f1)
$(diff -u --label /dev/null --label "$file" /dev/null "$file")"* ]]`,
      "$preview",
    );
  }
});

it("init quotes its next commands in the shell's fallback locale", async () => {
  const { direct, check } = await fixture();
  await direct(`mv "$REPO" "$REPO-é"
    REPO="$REPO-é"
    LC_ALL=C printf -v escaped %q "$REPO"
    capture env LC_ALL=unavailable_locale "$ROOT/bin/bercail" policy init --repo "$REPO" --profile guarded --backend gh`);
  await check(
    '[[ "$status" -eq 0 && "$output" == *"policy show --json $escaped"* && "$output" == *"policy trust $escaped"* ]]',
    "$output",
  );
});

it.runIf(process.platform === "linux")("init reports a failed preview even for an identical target", async () => {
  const { direct, check } = await fixture();
  await direct(`init_guarded --write >/dev/null
    preview() { init_guarded >/dev/full; }
    capture preview`);
  await check('[[ "$status" -eq 1 ]]', "$output");
});

it("init refuses bootstrap without explicit repo profile and backend", async () => {
  const { direct, check } = await fixture();
  await direct("declare args");
  for (const args of ["repo", "profile", "backend"]) {
    await direct(
      `args=$1
      case "$args" in
        repo) capture policy init --profile guarded --backend gh ;;
        profile) capture policy init --repo "$REPO" --backend gh ;;
        backend) capture policy init --repo "$REPO" --profile guarded ;;
      esac`,
      args,
    );
    await check(`[[ "$status" -eq 2 && "$output" == *'requires explicit'* ]]`, "missing $args accepted: $output");
  }
  await direct("capture policy init");
  await check(`[[ "$status" -eq 2 && "$output" == *'requires explicit'* ]]`, "empty init accepted: $output");
  await check('[[ ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" ]]');
});

it("init refuses unknown options profiles backends and duplicate values", async () => {
  const { direct, check } = await fixture();
  await direct("declare option");
  for (const option of ["--trusted", "--yes", "--verified", "--apply", "--force", "--output"]) {
    await direct(
      `option=$1
      capture init_guarded "$option"`,
      option,
    );
    await check(
      '[[ "$status" -eq 2 && "$output" == *"unknown option: $option"* ]]',
      "unsupported shortcut accepted: $output",
    );
  }
  await direct("capture init_guarded --profile branch-pr");
  await check(`[[ "$status" -eq 2 && "$output" == *'duplicate option: --profile'* ]]`, "duplicate accepted: $output");
  await direct('capture policy init --repo "$REPO" --profile permissive --backend gh --write');
  await check(`[[ "$status" -eq 2 && "$output" == *'unknown profile: permissive'* ]]`, "profile accepted: $output");
  await direct('capture policy init --repo "$REPO" --profile guarded --backend unknown --write');
  await check(`[[ "$status" -eq 2 && "$output" == *'unsupported backend: unknown'* ]]`, "backend accepted: $output");
  await direct("capture init_guarded --verify");
  await check(`[[ "$status" -eq 2 && "$output" == *'requires a value'* ]]`, "missing value accepted: $output");
  await check('[[ ! -e "$REPO/.bercail" ]]');
});

it("init write prepares guarded policy but no evidence trust or executable starter", async () => {
  const { direct, check, localOut } = await fixture();
  await localOut("child");
  await direct(`declare before file
    before="$(sha256sum "$CONFIG" "$TRUST")"
    capture init_guarded --verify sample --write`);
  await check('[[ "$status" -eq 0 ]]', "write failed: $output");
  await direct('file="$REPO/.bercail/policy.toml"');
  await check(`[[ "$output" == *"sha256: $(sha256sum "$file" | cut -d' ' -f1)"* ]]`, "hash differs: $output");
  await check(
    `[[ "$output" == *'Init never creates or changes trust'* && "$output" == *'Existing matching trust and local overrides may already apply'* ]]`,
    "trust caveat missing: $output",
  );
  await check(
    `[[ "$output" == *'bercail policy trust '* && "$output" == *'other branches/desks are unchanged'* ]]`,
    "separate adoption/trust missing: $output",
  );
  await direct('out="$(policy show --json "$REPO")"');
  await check(
    `jq -e '.trusted == false and .policy.push == "ask" and .policy.review == "always" and .policy.agent_may_release == false and .policy.integrate == ""' <<<"$out" >/dev/null`,
    "unsafe policy: $out",
  );
  await check(
    '[[ "$(find "$REPO/.agents" -type f | wc -l)" -eq 1 && -f "$REPO/.agents/skills/verify-sample/SKILL.md" ]]',
  );
  await check('[[ ! -e "$REPO/.bercail/description.md" && ! -e "$REPO/.bercail/verify" ]]');
  await check('[[ "$(sha256sum "$CONFIG" "$TRUST")" == "$before" && ! -e "$TOOL_CALLS" ]]');
});

it("branch-pr requires explicit choice and does not activate its looser values without trust", async () => {
  const { direct, check, localOut, predicate } = await fixture();
  await localOut("child");
  await direct('capture policy init --repo "$REPO" --profile branch-pr --backend gh --write');
  await check('[[ "$status" -eq 0 ]]', "branch-pr failed: $output");
  expect(await predicate(`grep -q '^commit' "$REPO/.bercail/policy.toml"`)).toBe(false);
  await check(`grep -qx 'push = "branch"' "$REPO/.bercail/policy.toml"`);
  await direct('out="$(policy show --json "$REPO")"');
  await check(
    `jq -e '.trusted == false and .policy.push == "ask" and .policy.review == "always" and .policy.agent_may_release == false and .policy.integrate == "pr" and .policy.pr_draft == true' <<<"$out" >/dev/null`,
    "branch-pr self-trusted: $out",
  );
  await check('[[ ! -e "$TOOL_CALLS" ]]');
});

it("existing owner trust permits branch publication but creates no validation or human approval", async () => {
  const { direct, check, localOut } = await fixture();
  await localOut("child");
  await direct(`declare hash before
    policy init --repo "$REPO" --profile branch-pr --backend gh --verify sample --write >/dev/null
    hash="$(sha256sum "$REPO/.bercail/policy.toml" | cut -d' ' -f1)"
    jq -n --arg repo "$REPO" --arg hash "$hash" '{($repo): {sha256: $hash}}' >"$TRUST"
    before="$(sha256sum "$TRUST" "$CONFIG")"
    capture policy init --repo "$REPO" --profile branch-pr --backend gh --verify sample --write`);
  await check(
    `[[ "$status" -eq 0 && "$output" == *'Existing matching trust and local overrides may already apply'* ]]`,
    "matching trust caveat missing: $output",
  );
  await direct('out="$(policy show --json "$REPO")"');
  await check(
    `jq -e '.trusted == true and .policy.push == "branch" and .policy.review == "always" and .policy.agent_may_release == false' <<<"$out" >/dev/null`,
    "independent gates collapsed: $out",
  );
  await check('[[ "$(sha256sum "$TRUST" "$CONFIG")" == "$before" && ! -e "$TOOL_CALLS" ]]');
  await check('[[ "$(find "$REPO/.bercail" -type f | wc -l)" -eq 1 ]]');
  await check(`grep -q 'INCOMPLETE' "$REPO/.agents/skills/verify-sample/SKILL.md"`);
});

it("existing local owner overrides remain effective and unchanged", async () => {
  const { direct, check, localOut } = await fixture();
  await localOut("child");
  await direct(String.raw`declare before
    printf '[policy."%s"]\npush = "branch"\n' "$REPO" >"$CONFIG"
    before="$(sha256sum "$TRUST" "$CONFIG")"
    capture init_guarded --write`);
  await check(
    `[[ "$status" -eq 0 && "$output" == *'Existing matching trust and local overrides may already apply'* ]]`,
    "local override caveat missing: $output",
  );
  await direct('out="$(policy show --json "$REPO")"');
  await check(
    `jq -e '.trusted == false and .policy.push == "branch" and .sources.push == "local" and .policy.review == "always"' <<<"$out" >/dev/null`,
    "local override lost: $out",
  );
  await check('[[ "$(sha256sum "$TRUST" "$CONFIG")" == "$before" ]]');
});

it("identical repeated writes preserve inode mtime bytes and matching trust", async () => {
  const { direct, check, localOut } = await fixture();
  await localOut("child");
  await direct(`declare file stamp before hash
    init_guarded --verify sample --write >/dev/null
    file="$REPO/.bercail/policy.toml"
    touch -t 200001010000 "$file" "$REPO/.agents/skills/verify-sample/SKILL.md"
    stamp="$(stat -c '%i %Y' "$file" "$REPO/.agents/skills/verify-sample/SKILL.md")"
    hash="$(sha256sum "$file" | cut -d' ' -f1)"
    jq -n --arg repo "$REPO" --arg hash "$hash" '{($repo): {sha256: $hash}}' >"$TRUST"
    before="$(sha256sum "$CONFIG" "$TRUST" "$file" "$REPO/.agents/skills/verify-sample/SKILL.md")"
    capture init_guarded --verify sample --write`);
  await check(
    `[[ "$status" -eq 0 && "$output" == *'Identical: no change.'* && "$output" == *'push = "ask"'* && "$output" == *'INCOMPLETE'* ]]`,
    "repeat omits contents or failed: $output",
  );
  await check(`[[ "$(stat -c '%i %Y' "$file" "$REPO/.agents/skills/verify-sample/SKILL.md")" == "$stamp" ]]`);
  await check(
    '[[ "$(sha256sum "$CONFIG" "$TRUST" "$file" "$REPO/.agents/skills/verify-sample/SKILL.md")" == "$before" ]]',
  );
  await direct('out="$(policy show --json "$REPO")"');
  await check(`jq -e '.trusted == true' <<<"$out" >/dev/null`, "identical hash lost trust: $out");
});

it("existing different policy including unknown schema is preserved without merging", async () => {
  const { direct, check } = await fixture();
  await direct(`declare text before
    mkdir -p "$REPO/.bercail"`);
  for (const text of ['commit = "allow"', "schema = 99", "[future.policy]"]) {
    await direct(
      String.raw`text=$1
      printf '%s\n' "$text" >"$REPO/.bercail/policy.toml"
      before="$(sha256sum "$REPO/.bercail/policy.toml")"
      capture init_guarded --verify sample --write`,
      text,
    );
    await check(`[[ "$status" -ne 0 && "$output" == *'conflict:'* ]]`, "conflicting file accepted: $output");
    await check('[[ "$(sha256sum "$REPO/.bercail/policy.toml")" == "$before" && ! -e "$REPO/.agents" ]]');
  }
});

it("all destinations preflight before any directory or policy write", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`mkdir -p "$REPO/.agents/skills/verify-sample"
    printf 'existing skill\n' >"$REPO/.agents/skills/verify-sample/SKILL.md"
    capture init_guarded --verify sample --write`);
  await check(`[[ "$status" -ne 0 && "$output" == *'conflict:'* ]]`, "skill conflict accepted: $output");
  await check('[[ ! -e "$REPO/.bercail" ]]');
  await check(`[[ "$(<"$REPO/.agents/skills/verify-sample/SKILL.md")" == 'existing skill' ]]`);
});

it("init refuses symlink components and dangling target without changing outside files", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`declare outside before
    outside="$BATS_TEST_TMPDIR/outside"
    mkdir -p "$outside"
    printf 'outside\n' >"$outside/policy.toml"
    before="$(sha256sum "$outside/policy.toml")"
    ln -s "$outside" "$REPO/.bercail"
    capture init_guarded --write`);
  await check(`[[ "$status" -ne 0 && "$output" == *'symlink component'* ]]`, "symlink directory accepted: $output");
  await check('[[ "$(sha256sum "$outside/policy.toml")" == "$before" ]]');
  await direct(`rm "$REPO/.bercail"
    mkdir -p "$REPO/.bercail"
    ln -s "$outside/missing" "$REPO/.bercail/policy.toml"
    capture init_guarded --write`);
  await check(
    `[[ "$status" -ne 0 && "$output" == *'symlink component'* && ! -e "$outside/missing" ]]`,
    "dangling symlink accepted: $output",
  );
});

it("init refuses symlinked skill ancestors before creating policy", async () => {
  const { direct, check } = await fixture();
  await direct(`declare component
    mkdir -p "$BATS_TEST_TMPDIR/outside"`);
  for (const component of [".agents", ".agents/skills", ".agents/skills/verify-sample"]) {
    await direct(
      `component=$1
      mkdir -p "$(dirname "$REPO/$component")"
      ln -s "$BATS_TEST_TMPDIR/outside" "$REPO/$component"
      capture init_guarded --verify sample --write`,
      component,
    );
    await check(`[[ "$status" -ne 0 && "$output" == *'symlink component'* ]]`, "symlink $component accepted: $output");
    await check('[[ ! -e "$REPO/.bercail" && ! -e "$BATS_TEST_TMPDIR/outside/SKILL.md" ]]');
    await direct('rm "$REPO/$component"');
  }
});

it("init refuses symlink repo inputs and non-checkouts", async () => {
  const { direct, check } = await fixture();
  await direct(`ln -s "$REPO" "$BATS_TEST_TMPDIR/repo-link"
    capture policy init --repo "$BATS_TEST_TMPDIR/repo-link" --profile guarded --backend gh --write`);
  await check(`[[ "$status" -ne 0 && "$output" == *'symlink component'* ]]`, "symlink repo accepted: $output");
  await direct('capture policy init --repo "$BATS_TEST_TMPDIR" --profile guarded --backend gh --write');
  await check(`[[ "$status" -ne 0 && "$output" == *'not a git checkout'* ]]`, "non-checkout accepted: $output");
});

it("init refuses hardlinked targets even if identical", async () => {
  const { direct, check } = await fixture();
  await direct(`init_guarded --write >/dev/null
    ln "$REPO/.bercail/policy.toml" "$BATS_TEST_TMPDIR/hardlink"
    capture init_guarded --write`);
  await check(`[[ "$status" -ne 0 && "$output" == *'hardlinked target'* ]]`, "hardlink accepted: $output");
  await check('[[ -f "$BATS_TEST_TMPDIR/hardlink" ]]');
});

it("init refuses non-regular targets and non-directory components", async () => {
  const { direct, check } = await fixture();
  await direct(`mkdir -p "$REPO/.bercail/policy.toml"
    capture init_guarded --write`);
  await check(`[[ "$status" -ne 0 && "$output" == *'not a regular file'* ]]`, "directory target accepted: $output");
  await direct(String.raw`rmdir "$REPO/.bercail/policy.toml" "$REPO/.bercail"
    printf 'not a directory\n' >"$REPO/.bercail"
    capture init_guarded --write`);
  await check(`[[ "$status" -ne 0 && "$output" == *'not a directory'* ]]`, "file component accepted: $output");
});

it("verification names cannot escape fixed destination or violate portable skill names", async () => {
  const { direct, check, stdout } = await fixture();
  await direct("declare name");
  for (const name of [
    "../outside",
    "/outside",
    "a/b",
    "Upper",
    "-x",
    "x-",
    "x--y",
    (await stdout(`printf '%058d' 0`)).output,
  ]) {
    await direct(
      `name=$1
      capture init_guarded --verify "$name" --write`,
      name,
    );
    await check(
      `[[ "$status" -eq 2 && "$output" == *'invalid verification name'* ]]`,
      "name accepted ($name): $output",
    );
    await check('[[ ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" ]]');
  }
});

it("canonical subdirectory and relative inputs target only the current worktree with main trust identity", async () => {
  const { direct, check, localOut } = await fixture();
  await localOut("child");
  await direct(`declare wt hash before
    init_guarded --write >/dev/null
    hash="$(sha256sum "$REPO/.bercail/policy.toml" | cut -d' ' -f1)"
    jq -n --arg repo "$REPO" --arg hash "$hash" '{($repo): {sha256: $hash}}' >"$TRUST"
    before="$(sha256sum "$REPO/.bercail/policy.toml" "$TRUST" "$CONFIG")"
    wt="$BATS_TEST_TMPDIR/worktree - feature"
    git -C "$REPO" worktree add -q -b feature "$wt"
    mkdir -p "$wt/subdir"
    cd "$wt/subdir"
    capture policy init --repo . --profile branch-pr --backend gh --verify sample --write`);
  await check(
    '[[ "$status" -eq 0 && "$output" == *"Target: $wt/.bercail/policy.toml"* && "$output" == *"Main identity (not a write target): $REPO"* ]]',
    "worktree resolution failed: $output",
  );
  await check(
    '[[ ! -e "$wt/subdir/.bercail" && "$(sha256sum "$REPO/.bercail/policy.toml" "$TRUST" "$CONFIG")" == "$before" ]]',
  );
  await direct('out="$(policy show --json "$wt")"');
  await check(
    `jq -e --arg repo "$REPO" '.repo == $repo and .trusted == false and .policy.push == "ask"' <<<"$out" >/dev/null`,
    "changed worktree hash trusted: $out",
  );
});

it("init honors a main checkout override without jq or hosting evidence", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`declare before
    printf '[git]\n"%s/./" = "entire"\n' "$REPO" >"$CONFIG"
    before="$(sha256sum "$CONFIG" "$TRUST")"
    printf '#!/bin/sh\necho jq >>"$TOOL_CALLS"\nexit 91\n' >"$BATS_TEST_TMPDIR/bin/jq"
    chmod +x "$BATS_TEST_TMPDIR/bin/jq"
    capture init_entire --write`);
  await check('[[ "$status" -eq 0 && -f "$REPO/.bercail/policy.toml" ]]', "lost override: $output");
  await check('[[ ! -e "$TOOL_CALLS" && "$(sha256sum "$CONFIG" "$TRUST")" == "$before" ]]');
});

it("init refuses undecodable backend configuration before writing either target", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`printf '[git]\n"%s\377" = "origin"\n' "$REPO" >"$CONFIG"
    capture init_guarded --verify sample --write`);
  await check(`[[ "$status" -eq 1 && "$output" == *'invalid git backend configuration'* ]]`, "$output");
  await check('[[ ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" ]]');
});

it("init refuses a split backend key that could hide a conflicting override", async () => {
  const { direct, check } = await fixture();
  for (const suffix of ["\\t", "\\nother"]) {
    await direct(
      String.raw`printf '[git]\n"%s%s" = "gh"\n"%s" = "origin"\n' "$REPO" "$1" "$REPO" >"$CONFIG"
        capture init_guarded --write`,
      suffix,
    );
    await check(`[[ "$status" -eq 1 && "$output" == *'invalid git backend configuration'* ]]`, "$output");
    await check('[[ ! -e "$REPO/.bercail" ]]');
  }
});

it.each([true, false])("init resolves relative overrides from logical PWD (export PWD: %s)", async (exported) => {
  const { direct, check } = await fixture();
  if (!exported) {
    await direct(`export BASH_ENV="$BATS_TEST_TMPDIR/startup"
      echo 'export -n PWD' >"$BASH_ENV"`);
  }
  await direct(String.raw`declare other="$BATS_TEST_TMPDIR/other"
    mkdir -p "$other/start"
    ln -s "$other/start" "$BATS_TEST_TMPDIR/start"
    git init -q "$other/repo with spaces"
    cd "$BATS_TEST_TMPDIR/start"
    printf '[git]\n"../repo with spaces" = "origin"\n' >"$CONFIG"
    capture init_guarded --verify sample --write`);
  await check(`[[ "$status" -eq 1 && "$output" == *'configured backend is origin'* ]]`, "$output");
  await check('[[ ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" ]]');
  await direct(String.raw`REPO="$other/repo with spaces"
    git -C "$REPO" remote add origin entire://example.com/et/project/repo
    printf '[git]\n"../repo with spaces" = "gh"\n' >"$CONFIG"
    capture init_guarded --verify sample --write`);
  await check(`[[ "$status" -eq 1 && "$output" == *'offline backend evidence'* ]]`, "$output");
  await check('[[ ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" ]]');
});

it("init checks relative input for symlinks even when Bash does not export PWD", async () => {
  const { direct, check } = await fixture();
  await direct(`ln -s "$REPO" "$BATS_TEST_TMPDIR/start"
    cd "$BATS_TEST_TMPDIR/start"
    export BASH_ENV="$BATS_TEST_TMPDIR/startup"
    echo 'export -n PWD' >"$BASH_ENV"
    capture policy init --repo . --profile guarded --backend gh --write`);
  await check(
    '[[ "$status" -eq 1 && "$output" == *"refusing symlink component"* && ! -e "$REPO/.bercail" ]]',
    "$output",
  );
});

it("init cannot fall back to the physical directory for an undecodable logical override base", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`mkdir -p "$BATS_TEST_TMPDIR/other/start" "$BATS_TEST_TMPDIR/other/repo with spaces"
    ln -s other/start "$BATS_TEST_TMPDIR/"$'start\xff'
    cd "$BATS_TEST_TMPDIR/"$'start\xff'
    printf '[git]\n"../repo with spaces" = "origin"\n' >"$CONFIG"
    capture init_guarded --write`);
  await check(
    '[[ "$status" -eq 1 && "$output" == *"ambiguous Git environment"* && ! -e "$REPO/.bercail" ]]',
    "$output",
  );
});

it.each([true, false])("init refuses a lossy PATH before running Git (matching override: %s)", async (override) => {
  const { direct, check } = await fixture();
  await direct(String.raw`other="$BATS_TEST_TMPDIR/other"
    git init -q "$other"
    export REAL_GIT="$(command -v git)" OTHER="$other"
    shim="$BATS_TEST_TMPDIR/shim-�"
    mkdir "$shim"
    printf '%s\n' '#!/bin/bash' 'echo git >>"$TOOL_CALLS"' 'cd "$OTHER"' 'shift 2' 'exec "$REAL_GIT" "$@"' >"$shim/git"
    chmod +x "$shim/git"
    export PATH="$BATS_TEST_TMPDIR/"$'shim-\xff'":$PATH"`);
  if (override) {
    await direct(String.raw`printf '[git]\n"%s" = "gh"\n"%s" = "gh"\n' "$REPO" "$other" >"$CONFIG"`);
  }
  await direct("capture init_guarded --write");
  await check(
    '[[ "$status" -eq 1 && ! -e "$TOOL_CALLS" && ! -e "$REPO/.bercail" && ! -e "$other/.bercail" ]]',
    "$output",
  );
});

it("init refuses a lossy Bash startup path before a Git wrapper can load another file", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`export REAL_GIT="$(command -v git)"
    printf '[git]\n"%s" = "gh"\n' "$REPO" >"$CONFIG"
    startup="$BATS_TEST_TMPDIR/"$'startup-\xff'
    printf 'export MARKER=original\n' >"$startup"
    printf 'export MARKER=lookalike\n' >"$BATS_TEST_TMPDIR/startup-�"
    printf '%s\n' '#!/bin/bash' 'echo "$MARKER" >>"$TOOL_CALLS"' 'exec "$REAL_GIT" "$@"' >"$BATS_TEST_TMPDIR/bin/git"
    chmod +x "$BATS_TEST_TMPDIR/bin/git"
    capture env BASH_ENV="$startup" "$ROOT/bin/bercail" policy init --repo "$REPO" --profile guarded --backend gh
    if [[ -e "$TOOL_CALLS" ]]; then output+=" $(<"$TOOL_CALLS")"; fi`);
  await check('[[ "$status" -eq 1 && "$output" == *"ambiguous Git environment"* && ! -e "$TOOL_CALLS" ]]', "$output");
});

it("init does not impose the launcher's Bash options on Git wrappers", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`export REAL_GIT="$(command -v git)"
    printf '%s\n' '#!/bin/bash' '[[ $6 == -z ]] && echo listed >>"$TOOL_CALLS"' 'exec "$REAL_GIT" "$@"' >"$BATS_TEST_TMPDIR/bin/git"
    chmod +x "$BATS_TEST_TMPDIR/bin/git"
    capture env -u SHELLOPTS -u BASHOPTS "$ROOT/bin/bercail" policy init --repo "$REPO" --profile guarded --backend gh`);
  await check('[[ "$status" -eq 0 && -s "$TOOL_CALLS" ]]', "$output");
});

it("init follows a link before .. when the logical directory does not exist", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`mkdir "$BATS_TEST_TMPDIR/sub" "$BATS_TEST_TMPDIR/other"
    ln -s "$BATS_TEST_TMPDIR/sub" "$BATS_TEST_TMPDIR/other/alias"
    printf '[git]\n"%s/other/alias/../repo with spaces" = "origin"\n' "$BATS_TEST_TMPDIR" >"$CONFIG"
    capture init_guarded --write`);
  await check('[[ "$status" -eq 1 && "$output" == *"configured backend is origin"* ]]', "$output");
  await check('[[ ! -e "$REPO/.bercail" ]]');
});

it("init follows a link before .. inside a symlink target even with logical cd", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`mkdir "$REPO/sub" "$BATS_TEST_TMPDIR/other"
    ln -s "$REPO/sub" "$BATS_TEST_TMPDIR/other/alias"
    ln -s other/alias/.. "$BATS_TEST_TMPDIR/shortcut"
    printf '[git]\n"%s/shortcut" = "origin"\n' "$BATS_TEST_TMPDIR" >"$CONFIG"
    capture init_guarded --verify sample --write`);
  await check('[[ "$status" -eq 1 && "$output" == *"configured backend is origin"* ]]', "$output");
  await check('[[ ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" ]]');
});

it("init follows symlinks before .. when Bash uses physical cd", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`mkdir "$REPO/sub" "$BATS_TEST_TMPDIR/other"
    ln -s "$REPO/sub" "$BATS_TEST_TMPDIR/other/alias"
    printf '[git]\n"%s/other/alias/.." = "origin"\n' "$BATS_TEST_TMPDIR" >"$CONFIG"
    capture init_guarded`);
  await check('[[ "$status" -eq 0 ]]', "$output");
  await direct(`capture env SHELLOPTS=physical "$ROOT/bin/bercail" policy init --repo "$REPO" \
    --profile guarded --backend gh --verify sample --write`);
  await check('[[ "$status" -eq 1 && "$output" == *"configured backend is origin"* ]]', "$output");
  await check('[[ ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" ]]');
});

it("init does not discard a conflict when Bash matches keys without case", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`printf '[git]\n"%s" = "origin"\n' "$BATS_TEST_TMPDIR/REPO WITH SPACES" >"$CONFIG"
    capture env BASHOPTS=nocasematch "$ROOT/bin/bercail" policy init --repo "$REPO" \
      --profile guarded --backend gh --verify sample --write`);
  await check('[[ "$status" -eq 1 && "$output" == *"bercail policy:"* ]]', "$output");
  await check('[[ ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" ]]');
});

it("init refuses case-folded arguments as a shell mode conflict", async () => {
  const { direct, check } = await fixture();
  await direct(
    `capture env BASHOPTS=nocasematch "$ROOT/bin/bercail" policy init --repo "$REPO" --profile GUARDED --backend gh --write`,
  );
  await check('[[ "$status" -eq 1 && "$output" == *nocasematch* && ! -e "$REPO/.bercail" ]]', "$output");
});

it("init does not let a CDPATH-sensitive override bypass offline evidence", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`entire_remote
    cd "$BATS_TEST_TMPDIR"
    printf '[git]\n"repo with spaces" = "gh"\n' >"$CONFIG"
    unset CDPATH
    capture init_guarded`);
  await check('[[ "$status" -eq 0 ]]', "$output");
  await direct(`export CDPATH=.
    capture init_guarded --verify sample --write`);
  await check('[[ "$status" -eq 1 && "$output" == *"bercail policy:"* ]]', "$output");
  await check('[[ ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" ]]');
});

it("init refuses an option-like key before discarding its literal directory", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`cd "$BATS_TEST_TMPDIR"
    mkdir -- -P
    export HOME="$REPO"
    printf '[git]\n"-P" = "origin"\n' >"$CONFIG"
    capture init_guarded --verify sample --write`);
  await check('[[ "$status" -eq 1 && "$output" == *"bercail policy:"* ]]', "$output");
  await check('[[ ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" ]]');
});

it("init refuses an Origin path whose git prefix depends on how I folds", async () => {
  const { direct, check } = await fixture();
  await direct(`git -C "$REPO" remote set-url origin https://origin.cursor.com/gIt/repo
    export LC_ALL=C
    capture init_guarded --verify sample --write`);
  await check('[[ "$status" -eq 1 && "$output" == *"offline backend evidence"* ]]', "$output");
  await check('[[ ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" ]]');
});

it("init refuses a lossy Git config path that could hide an Entire rewrite", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`export GIT_CONFIG_GLOBAL="$BATS_TEST_TMPDIR/"$'gitconfig-\xff'
    git config --global url.entire://example.com/et/sample/repo.insteadOf https://example.com/repo.git
    capture init_guarded --verify sample --write`);
  await check('[[ "$status" -eq 1 && "$output" == *"bercail policy:"* ]]', "$output");
  await check('[[ ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" ]]');
});

it("init refuses a locale-sensitive Origin host even under C collation", async () => {
  const { direct, check } = await fixture();
  await direct(`git -C "$REPO" remote set-url origin https://origin-é.cursor.com/owner/repo
    export LC_ALL=C
    capture init_guarded --verify sample --write`);
  await check('[[ "$status" -eq 1 && "$output" == *"offline backend evidence"* ]]', "$output");
  await check('[[ ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" ]]');
});

it("init does not count an undecodable remote URL as Entire hosting evidence", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`git -C "$REPO" remote set-url origin $'entire://example.com/et/project/repo\xff'
    capture init_entire --verify sample --write`);
  await check('[[ "$status" -eq 1 && "$output" == *"bercail policy:"* ]]', "$output");
  await check('[[ ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" && ! -e "$TOOL_CALLS" ]]');
});

it("the compiled policy CLI does not advertise the internal init check", async () => {
  const { direct, check } = await fixture();
  await direct('capture node "$ROOT/src/main.ts" policy --help');
  await check('[[ "$status" -eq 0 && "$output" == *trust-pinned* && "$output" != *init-backend* ]]', "$output");
});

it("init rejects an explicit non-gh override without changing owner configuration", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`declare before
    printf '[git]\n"%s" = "origin"\n' "$REPO" >"$CONFIG"
    before="$(sha256sum "$CONFIG" "$TRUST")"
    capture init_guarded --write`);
  await check(
    `[[ "$status" -ne 0 && "$output" == *'configured backend is origin'* ]]`,
    "override conflict accepted: $output",
  );
  await check('[[ ! -e "$REPO/.bercail" && "$(sha256sum "$CONFIG" "$TRUST")" == "$before" && ! -e "$TOOL_CALLS" ]]');
});

it("offline conflicting backend evidence refuses unless the owner already selected gh", async () => {
  const { direct, check } = await fixture();
  await direct("declare url");
  for (const url of ["https://origin.cursor.com/org/repo", "entire://example.com/et/project/repo"]) {
    await direct(
      `url=$1
      git -C "$REPO" remote set-url origin "$url"
      capture init_guarded --write`,
      url,
    );
    await check(
      `[[ "$status" -ne 0 && "$output" == *'offline backend evidence outside gh-only scaffold support'* ]]`,
      "offline conflict accepted: $output",
    );
  }
  await direct(String.raw`git -C "$REPO" remote set-url origin https://example.com/repo.git
    printf '{}\n' >"$REPO/.git/.graphite_repo_config"
    capture init_guarded --write`);
  await check(
    `[[ "$status" -ne 0 && "$output" == *'offline backend evidence outside gh-only scaffold support'* ]]`,
    "Graphite config accepted: $output",
  );
  await direct(String.raw`printf '[git]\n"%s" = "gh"\n' "$REPO" >"$CONFIG"
    capture init_guarded --write`);
  await check(
    '[[ "$status" -eq 0 && -f "$REPO/.bercail/policy.toml" && ! -e "$TOOL_CALLS" ]]',
    "explicit gh override did not win offline: $output",
  );
});

it("Entire GitHub mirror preserves the exact gh scaffold bytes without backend probes", async () => {
  const { direct, check } = await fixture();
  await direct(`declare profile push expected
    git -C "$REPO" remote set-url origin entire://example.com/gh/owner/repo`);
  for (const profile of ["guarded", "branch-pr"]) {
    await direct(
      String.raw`profile=$1
      if [[ "$profile" == guarded ]]; then push=ask; else push=branch; fi
      expected="$(printf '%s\n' '# Prepared by bercail policy init; review before adopting.' "push = \"$push\""
        if [[ "$profile" == branch-pr ]]; then printf '%s\n' 'integrate = "pr"' 'pr_draft = true'; fi
        printf '%s\n' 'agent_may_release = false' 'review = "always"' 'rules = "Use gh. Permission to publish is not validation evidence or human review."')"
      capture policy init --repo "$REPO" --profile "$profile" --backend gh`,
      profile,
    );
    await check('[[ "$status" -eq 0 && ! -e "$TOOL_CALLS" ]]', "GitHub mirror rejected or probed: $output");
    // Diff lines preserve the full original gh candidate, not just its parsed values.
    await check(
      String.raw`[[ "$output" == *"$(printf '%s\n' "$expected" | awk '{print "+" $0}')"* ]]`,
      "gh scaffold bytes changed: $output",
    );
  }
});

it("Entire preview is offline immutable and prescribes project Trail rules without a schema expansion", async () => {
  const { direct, check } = await fixture();
  await direct(`entire_remote
    declare before
    before="$(sha256sum "$CONFIG" "$TRUST" "$REPO/.git/index")"
    capture init_entire --verify sample`);
  await check('[[ "$status" -eq 0 ]]', "Entire preview failed: $output");
  await check(
    `[[ "$output" == *'backend: entire'* && "$output" == *"$REPO/.bercail/policy.toml"* && "$output" == *"$REPO/.agents/skills/verify-sample/SKILL.md"* ]]`,
    "Entire targets missing: $output",
  );
  await check(
    `[[ "$output" == *'project-level Trail'* && "$output" == *'multiple branches and repositories'* && "$output" == *'true parent/base'* ]]`,
    "Trail scope/base missing: $output",
  );
  await check(
    `[[ "$output" == *'only when asked'* && "$output" == *'entire trail update'* && "$output" == *'Stage changes and leave them uncommitted'* ]]`,
    "deliberate workflow missing: $output",
  );
  await check(
    `[[ "$output" == *'Only the human or Shep explicitly asked to merge'* && "$output" == *'independent gates'* ]]`,
    "merge gates missing: $output",
  );
  await check(
    `[[ "$output" == *'Trail workflow is rules text'* && "$output" != *'integrate ='* && "$output" != *'pr_draft ='* && "$output" != *'Use gh.'* && "$output" != *'gh stack'* ]]`,
    "Entire expanded schema or emitted GitHub workflow: $output",
  );
  await check(`[[ "$output" == *'INCOMPLETE'* && ! -e "$REPO/.bercail" && ! -e "$REPO/.agents" ]]`);
  await check('[[ "$(sha256sum "$CONFIG" "$TRUST" "$REPO/.git/index")" == "$before" && ! -e "$TOOL_CALLS" ]]');
});

it("Entire writes idempotently and leaves trust evidence and human review independent", async () => {
  const { direct, check, localOut } = await fixture();
  await direct("entire_remote");
  await localOut("child");
  await direct(`declare file skill hash stamp before
    capture init_entire --verify sample --write`);
  await check('[[ "$status" -eq 0 ]]', "Entire write failed: $output");
  await direct(`file="$REPO/.bercail/policy.toml" skill="$REPO/.agents/skills/verify-sample/SKILL.md"
    hash="$(sha256sum "$file" | cut -d' ' -f1)"`);
  await check('[[ "$output" == *"sha256: $hash"* ]]', "Entire hash missing: $output");
  await direct('out="$(policy show --json "$REPO")"');
  await check(
    `jq -e '.trusted == false and .policy.push == "ask" and .policy.integrate == "" and .policy.review == "always" and .policy.agent_may_release == false' <<<"$out" >/dev/null`,
    "Entire self-trusted: $out",
  );
  await direct(`jq -n --arg repo "$REPO" --arg hash "$hash" '{($repo): {sha256: $hash}}' >"$TRUST"
    touch -t 200001010000 "$file" "$skill"
    stamp="$(stat -c '%i %Y' "$file" "$skill")"
    before="$(sha256sum "$CONFIG" "$TRUST" "$file" "$skill")"
    capture init_entire --verify sample --write`);
  await check(`[[ "$status" -eq 0 && "$output" == *'Identical: no change.'* ]]`, "Entire repeat failed: $output");
  await check(
    `[[ "$(stat -c '%i %Y' "$file" "$skill")" == "$stamp" && "$(sha256sum "$CONFIG" "$TRUST" "$file" "$skill")" == "$before" ]]`,
  );
  await direct('out="$(policy show --json "$REPO")"');
  await check(
    `jq -e '.trusted == true and .policy.push == "branch" and .policy.integrate == "" and .policy.review == "always" and .policy.agent_may_release == false' <<<"$out" >/dev/null`,
    "Entire gates collapsed: $out",
  );
  await direct(String.raw`printf '\n# reviewed change\n' >>"$file"
    out="$(policy show --json "$REPO")"`);
  await check(
    `jq -e '.trusted == false and .policy.push == "ask"' <<<"$out" >/dev/null`,
    "changed Entire hash trusted: $out",
  );
  await check('[[ "$(find "$REPO/.bercail" -type f | wc -l)" -eq 1 && ! -e "$TOOL_CALLS" ]]');
  await check(`grep -q 'STOP: this starter is not verification evidence' "$skill"`);
});

it("Entire guarded is supported and backend-specific publishing profiles cannot cross", async () => {
  const { direct, check } = await fixture();
  await direct(`entire_remote
    capture policy init --repo "$REPO" --profile guarded --backend entire`);
  await check(
    `[[ "$status" -eq 0 && "$output" == *'push = "ask"'* && "$output" == *'project-level Trail'* ]]`,
    "Entire guarded failed: $output",
  );
  await direct('capture policy init --repo "$REPO" --profile branch-pr --backend entire --write');
  await check(
    `[[ "$status" -eq 2 && "$output" == *'branch-pr requires --backend gh'* ]]`,
    "Entire PR profile accepted: $output",
  );
  await direct('capture policy init --repo "$REPO" --profile branch-trail --backend gh --write');
  await check(
    `[[ "$status" -eq 2 && "$output" == *'branch-trail requires --backend entire'* ]]`,
    "gh Trail profile accepted: $output",
  );
  await check('[[ ! -e "$REPO/.bercail" && ! -e "$TOOL_CALLS" ]]');
});

it("Entire requires et hosting evidence absent an explicit matching owner override", async () => {
  const { direct, check } = await fixture();
  await direct("declare url");
  for (const url of [
    "https://github.com/owner/repo.git",
    "entire://example.com/gh/owner/repo",
    "https://example.com/repo.git",
  ]) {
    await direct(
      `url=$1
      git -C "$REPO" remote set-url origin "$url"
      capture init_entire --write`,
      url,
    );
    await check(
      `[[ "$status" -ne 0 && "$output" == *'entire scaffold requires'* ]]`,
      "Entire without et evidence accepted: $output",
    );
    await check('[[ ! -e "$REPO/.bercail" ]]');
  }
  await direct(`git -C "$REPO" remote remove origin
    capture init_entire --write`);
  await check(`[[ "$status" -ne 0 && "$output" == *'entire scaffold requires'* ]]`, "no remote accepted: $output");
  await direct(String.raw`printf '[git]\n"%s" = "entire"\n' "$REPO" >"$CONFIG"
    declare before
    before="$(sha256sum "$CONFIG" "$TRUST")"
    capture init_entire --write`);
  await check('[[ "$status" -eq 0 ]]', "explicit Entire override did not win: $output");
  await check('[[ "$(sha256sum "$CONFIG" "$TRUST")" == "$before" && ! -e "$TOOL_CALLS" ]]');
});

it("supported backend overrides reject mismatches for both scaffolds", async () => {
  const { direct, check, predicate } = await fixture();
  await direct(`declare configured requested before
    entire_remote`);
  for (const configured of ["gh", "gt", "origin", "entire"]) {
    await direct(
      String.raw`configured=$1
      printf '[git]\n"%s" = "%s"\n' "$REPO" "$configured" >"$CONFIG"
      before="$(sha256sum "$CONFIG" "$TRUST")"`,
      configured,
    );
    for (const requested of ["gh", "entire"]) {
      await direct("requested=$1", requested);
      if (!(await predicate('[[ "$configured" != "$requested" ]]'))) continue;
      await direct('capture policy init --repo "$REPO" --profile guarded --backend "$requested" --write');
      await check(
        '[[ "$status" -ne 0 && "$output" == *"configured backend is $configured"* ]]',
        "backend mismatch accepted: $output",
      );
      await check('[[ ! -e "$REPO/.bercail" && "$(sha256sum "$CONFIG" "$TRUST")" == "$before" ]]');
    }
  }
  await check('[[ ! -e "$TOOL_CALLS" ]]');
});

it("unknown malformed or ambiguous git overrides cannot silently fall back for either backend", async () => {
  const { direct, check } = await fixture();
  await direct("declare backend value before");
  for (const backend of ["gh", "entire"]) {
    await direct(
      `backend=$1
      if [[ "$backend" == entire ]]; then entire_remote; fi`,
      backend,
    );
    for (const value of ['"unknown"', "true", '["gh"]', "gh", '"gh', '"entire" trailing', '""', '"""unterminated']) {
      await direct(
        String.raw`value=$1
        printf '[git]\n"%s" = %s\n' "$REPO" "$value" >"$CONFIG"
        before="$(sha256sum "$CONFIG" "$TRUST")"
        capture policy init --repo "$REPO" --profile guarded --backend "$backend" --write`,
        value,
      );
      await check(
        `[[ "$status" -ne 0 && "$output" == *'invalid git backend configuration'* ]]`,
        "invalid override ($value) silently accepted: $output",
      );
      await check('[[ ! -e "$REPO/.bercail" && "$(sha256sum "$CONFIG" "$TRUST")" == "$before" ]]');
    }
    await direct(String.raw`printf '[git]\n"%s" "gh"\n' "$REPO" >"$CONFIG"
      capture policy init --repo "$REPO" --profile guarded --backend "$backend" --write`);
    await check(
      `[[ "$status" -ne 0 && "$output" == *'invalid git backend configuration'* ]]`,
      "malformed git line accepted: $output",
    );
    await direct(String.raw`printf '[git\n"%s" = "gh"\n' "$REPO" >"$CONFIG"
      capture policy init --repo "$REPO" --profile guarded --backend "$backend" --write`);
    await check(
      `[[ "$status" -ne 0 && "$output" == *'invalid git backend configuration'* ]]`,
      "malformed git table accepted: $output",
    );
  }
  await check('[[ ! -e "$TOOL_CALLS" ]]');
});

it("duplicate matching git overrides refuse even when canonical aliases or equal values are used", async () => {
  const { direct, check } = await fixture();
  await direct(`declare backend alias second before
    entire_remote`);
  for (const backend of ["gh", "entire"]) {
    await direct("backend=$1", backend);
    for (const suffix of ["", "/./"]) {
      await direct('alias="$REPO$1"', suffix);
      for (const second of ["gh", "entire"]) {
        await direct(
          String.raw`second=$1
          printf '[git]\n"%s" = "gh"\n"%s" = "%s"\n' "$REPO" "$alias" "$second" >"$CONFIG"
          before="$(sha256sum "$CONFIG" "$TRUST")"
          capture policy init --repo "$REPO" --profile guarded --backend "$backend" --write`,
          second,
        );
        await check(
          `[[ "$status" -ne 0 && "$output" == *'multiple git backend entries match'* ]]`,
          "ambiguous override silently selected: $output",
        );
        await check(
          '[[ ! -e "$REPO/.bercail" && "$(sha256sum "$CONFIG" "$TRUST")" == "$before" && ! -e "$TOOL_CALLS" ]]',
        );
      }
    }
  }
});

it("Entire rendered prompt routes through Trail parent rules and forbids direct-main and desk approvals", async () => {
  const { direct, check, localOut } = await fixture();
  await direct("entire_remote");
  await localOut("child");
  await direct(`init_entire --write >/dev/null
    out="$(policy show --json "$REPO")"`);
  await check(
    `jq -e '.entire == true and .policy.integrate == "" and .policy.pr_draft == false and
    (.prompt | contains("project-level Trail") and contains("true parent/base") and
      contains("Do not publish directly to main or master") and contains("Desks must not approve or merge Trails") and
      (contains("- Integrate: through a pull request") | not) and (contains("changes go straight to the main branch") | not))' <<<"$out" >/dev/null`,
    "Entire prompt lost its Trail-only rules: $out",
  );
});

it("unrelated unknown overrides do not prevent Entire setup", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`entire_remote
    printf '[git]\n"%s/other" = "unknown"\n' "$BATS_TEST_TMPDIR" >"$CONFIG"
    capture init_entire --write`);
  await check('[[ "$status" -eq 0 && ! -e "$TOOL_CALLS" ]]', "unrelated override blocked Entire: $output");
});

it("Entire refuses Origin and Graphite evidence but matching override wins", async () => {
  const { direct, check } = await fixture();
  await direct(`git -C "$REPO" remote set-url origin https://origin.cursor.com/org/repo
    capture init_entire --write`);
  await check(
    `[[ "$status" -ne 0 && "$output" == *'offline backend evidence'* ]]`,
    "Entire on Origin accepted: $output",
  );
  await direct(String.raw`entire_remote
    printf '{}\n' >"$REPO/.git/.graphite_repo_config"
    capture init_entire --write`);
  await check(
    `[[ "$status" -ne 0 && "$output" == *'offline backend evidence'* ]]`,
    "Entire with Graphite accepted: $output",
  );
  await direct(String.raw`printf '[git]\n"%s" = "entire"\n' "$REPO" >"$CONFIG"
    capture init_entire --write`);
  await check('[[ "$status" -eq 0 && ! -e "$TOOL_CALLS" ]]', "matching Entire override lost precedence: $output");
});

it("Entire worktree uses canonical main override and main trust hash without writing main", async () => {
  const { direct, check, localOut } = await fixture();
  await localOut("child");
  await direct(String.raw`declare wt before hash
    printf '[git]\n"%s/./" = "entire"\n' "$REPO" >"$CONFIG"
    init_entire --write >/dev/null
    hash="$(sha256sum "$REPO/.bercail/policy.toml" | cut -d' ' -f1)"
    jq -n --arg repo "$REPO" --arg hash "$hash" '{($repo): {sha256: $hash}}' >"$TRUST"
    wt="$BATS_TEST_TMPDIR/entire feature"
    git -C "$REPO" worktree add -q -b entire-feature "$wt"
    printf '[git]\n"%s/./" = "entire"\n"%s" = "gh"\n' "$REPO" "$wt" >"$CONFIG"
    before="$(sha256sum "$REPO/.bercail/policy.toml" "$CONFIG" "$TRUST")"
    mkdir -p "$wt/subdir"
    cd "$wt/subdir"
    capture policy init --repo . --profile branch-trail --backend entire --verify sample --write`);
  await check(
    '[[ "$status" -eq 0 && "$output" == *"Target: $wt/.bercail/policy.toml"* && "$output" == *"Main identity (not a write target): $REPO"* ]]',
    "Entire worktree override failed: $output",
  );
  await check(
    '[[ "$(sha256sum "$REPO/.bercail/policy.toml" "$CONFIG" "$TRUST")" == "$before" && ! -e "$wt/subdir/.bercail" && ! -e "$TOOL_CALLS" ]]',
  );
  await direct('out="$(policy show --json "$wt")"');
  await check(
    `jq -e --arg repo "$REPO" '.repo == $repo and .trusted == true and .policy.push == "branch" and .policy.review == "always"' <<<"$out" >/dev/null`,
    "main hash not used: $out",
  );
  await direct(String.raw`printf '\n# changed candidate\n' >>"$wt/.bercail/policy.toml"
    out="$(policy show --json "$wt")"`);
  await check(
    `jq -e '.trusted == false and .policy.push == "ask"' <<<"$out" >/dev/null`,
    "changed worktree hash trusted: $out",
  );
});

it("Entire policy and skill conflicts preflight without overwriting or partial preparation", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`entire_remote
    declare before
    mkdir -p "$REPO/.agents/skills/verify-sample"
    printf 'reviewed existing skill\n' >"$REPO/.agents/skills/verify-sample/SKILL.md"
    before="$(sha256sum "$REPO/.agents/skills/verify-sample/SKILL.md")"
    capture init_entire --verify sample --write`);
  await check(
    `[[ "$status" -ne 0 && "$output" == *'conflict:'* && ! -e "$REPO/.bercail" ]]`,
    "Entire skill conflict wrote policy: $output",
  );
  await check('[[ "$(sha256sum "$REPO/.agents/skills/verify-sample/SKILL.md")" == "$before" ]]');
  await direct(String.raw`mkdir -p "$REPO/.bercail"
    printf 'future_schema = 99\n' >"$REPO/.bercail/policy.toml"
    before="$(sha256sum "$REPO/.bercail/policy.toml" "$REPO/.agents/skills/verify-sample/SKILL.md")"
    capture init_entire --verify sample --write`);
  await check(
    `[[ "$status" -ne 0 && "$output" == *'conflict:'* && "$(sha256sum "$REPO/.bercail/policy.toml" "$REPO/.agents/skills/verify-sample/SKILL.md")" == "$before" ]]`,
    "Entire policy conflict changed files: $output",
  );
  await check('[[ ! -e "$TOOL_CALLS" ]]');
});

it("Entire unsafe paths refuse before any write outside or inside checkout", async () => {
  const { direct, check } = await fixture();
  await direct(`entire_remote
    declare outside="$BATS_TEST_TMPDIR/outside"
    mkdir -p "$outside"
    ln -s "$outside" "$REPO/.agents"
    capture init_entire --verify sample --write`);
  await check(
    `[[ "$status" -ne 0 && "$output" == *'symlink component'* && ! -e "$REPO/.bercail" && -z "$(find "$outside" -type f)" ]]`,
    "Entire unsafe skill path accepted: $output",
  );
  await direct(String.raw`rm "$REPO/.agents"
    printf 'not a directory\n' >"$REPO/.bercail"
    capture init_entire --write`);
  await check(
    `[[ "$status" -ne 0 && "$output" == *'not a directory'* ]]`,
    "Entire unsafe policy parent accepted: $output",
  );
  await direct("capture init_entire --verify ../outside --write");
  await check(
    `[[ "$status" -eq 2 && "$output" == *'invalid verification name'* && ! -e "$TOOL_CALLS" ]]`,
    "Entire traversal accepted or probed: $output",
  );
});

it("concurrent static file creation is never overwritten", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`declare real_mkdir
    real_mkdir="$(command -v mkdir)"
    export RACE_TARGET="$REPO/.bercail/policy.toml"
    printf '#!/bin/bash\n%q "$@" || exit\nif [[ "$*" == *"/.bercail" ]]; then printf "concurrent writer\\n" >"$RACE_TARGET"; fi\n' "$real_mkdir" >"$BATS_TEST_TMPDIR/bin/mkdir"
    chmod +x "$BATS_TEST_TMPDIR/bin/mkdir"
    capture init_guarded --write`);
  await check(`[[ "$status" -ne 0 && "$output" == *'conflict:'* ]]`, "concurrent creation accepted: $output");
  await check(`[[ "$(<"$RACE_TARGET")" == 'concurrent writer' ]]`);
});

it("compiled init loses the exclusive create even to a concurrent identical file", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`init_guarded --write >/dev/null
    export TARGET="$REPO/.bercail/policy.toml"
    mv "$TARGET" "$HOME/expected"
    printf '#!/bin/sh\ncp "$HOME/expected" "$TARGET"\n' >"$BATS_TEST_TMPDIR/bin/mkdir"
    chmod +x "$BATS_TEST_TMPDIR/bin/mkdir"
    capture node "$ROOT/src/main.ts" policy init --repo "$REPO" --backend gh --profile guarded --write`);
  await check('[[ "$status" -eq 1 && "$output" == *"without overwriting"* && "$output" != *"Created:"* ]]', "$output");
  await check('cmp "$HOME/expected" "$TARGET"');
});

it("init refuses Bash-local Git selectors before invoking Git", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`export BASH_ENV="$BATS_TEST_TMPDIR/startup"
    echo 'GIT_DIR=' >"$BASH_ENV"
    printf '#!/bin/bash\necho git >>"$TOOL_CALLS"\nexit 71\n' >"$BATS_TEST_TMPDIR/bin/git"
    chmod +x "$BATS_TEST_TMPDIR/bin/git"
    capture init_guarded --write`);
  await check(
    '[[ "$status" -eq 1 && "$output" == *"unset GIT_DIR"* && ! -e "$TOOL_CALLS" && ! -e "$REPO/.bercail" ]]',
    "$output",
  );
});

it("ambient git directory selectors cannot redirect explicit repo writes", async () => {
  const { direct, check } = await fixture();
  await direct("declare var");
  for (const variable of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"]) {
    await direct(
      `var=$1
      capture env "$var=" "$ROOT/bin/bercail" policy init --repo "$REPO" --profile guarded --backend gh --write`,
      variable,
    );
    await check(
      `[[ "$status" -ne 0 && "$output" == *'--repo must select the checkout'* ]]`,
      "ambient $var accepted: $output",
    );
    await check('[[ ! -e "$REPO/.bercail" ]]');
  }
});

it("init refuses Unicode line breaks in a checkout name even in the C locale", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`export LC_ALL=C
    mv "$REPO" "$REPO"$'\xe2\x80\xa8'
    REPO="$REPO"$'\xe2\x80\xa8'
    capture init_guarded --write`);
  await check('[[ "$status" -eq 1 && "$output" == *"control characters"* && ! -e "$REPO/.bercail" ]]', "$output");
});

it("control characters in a resolved repo path are refused even with dot input", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`declare odd="$BATS_TEST_TMPDIR/repo"$'\n'"hidden"
    git -C "$REPO" worktree add -q -b odd "$odd"
    cd "$odd"
    capture policy init --repo . --profile guarded --backend gh --write`);
  await check(`[[ "$status" -ne 0 && "$output" == *'control characters'* ]]`, "newline cwd accepted: $output");
  await check('[[ ! -e "$odd/.bercail" ]]');
});

it("init never treats the first line of a main checkout path as another repo's identity", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`declare odd="$REPO"$'\n'other wt="$BATS_TEST_TMPDIR/linked"
    git clone -q "$REPO" "$odd"
    git -C "$odd" worktree add -q -b linked "$wt"
    capture policy init --repo "$wt" --profile guarded --backend gh --write`);
  await check('[[ "$status" -eq 1 && "$output" == *"control characters"* ]]', "$output");
  await check('[[ ! -e "$wt/.bercail" && ! -e "$odd/.bercail" && ! -e "$REPO/.bercail" ]]');
});

it("init refuses an undecodable subdirectory before Node can select a lookalike", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`mkdir "$REPO/"$'\xff' "$REPO/�"
    capture policy init --repo "$REPO/"$'\xff' --profile guarded --backend gh --write`);
  await check('[[ "$status" -eq 1 && "$output" == *"ambiguous checkout path"* && ! -e "$REPO/.bercail" ]]', "$output");
});

it("directory write errors return failure without claiming completion", async () => {
  const { direct, check } = await fixture();
  await direct(String.raw`printf '#!/bin/sh\nexit 73\n' >"$BATS_TEST_TMPDIR/bin/mkdir"
    chmod +x "$BATS_TEST_TMPDIR/bin/mkdir"
    capture init_guarded --write`);
  await check(
    `[[ "$status" -ne 0 && "$output" == *'cannot create parent directory'* ]]`,
    "mkdir error ignored: $output",
  );
  await check('[[ ! -e "$REPO/.bercail" ]]');
});

// Spaces for checkouts, and the desk agent under each space's Shell.
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

// tests/run.sh's bound for a Bats case, not Vitest's 120 s default.
vi.setConfig({ testTimeout: 300_000 });

const create = 'wt_herdr_layout_create Main_Feature "$1"';
const handoff = 'wt_herdr_handoff_agent Main_Feature "$1"';
const startDefault = 'wt_herdr_start_default_agent Main_Feature "$1"';

async function fixture() {
  const { dir, bin, env, source, need } = shellChild();
  const state = join(dir, "state");
  const checkout = join(dir, "main.feature");
  const config = join(dir, "home/.config/bercail/config.toml");
  const log = join(dir, "calls.log");
  const hc = join(bin, "hc");
  for (const path of [join(dir, "main"), checkout, join(dir, "home/.config/bercail"), state]) {
    mkdirSync(path, { recursive: true });
  }
  writeFileSync(config, '[layout]\nreview = "tuicr"\n');
  const feature = realpathSync(checkout);
  const desk = join(dir, "home/.local/bin/bercail-desk-agent");
  const run = `hc run --bg --json --keep --outlive-parent --no-notify --parent t9 --cwd ${feature} --label bercail.role=agent --label bercail.space=sp-child`;
  const agent = `${run} ${desk}`;
  for (const key of ["WT_HERDR_AGENT_PROMPT", "WT_HERDR_KEEP_FOCUS", "WT_HERDR_NO_DESK"]) delete env[key];
  // The bin isn't on PATH. The layout picks these two executables at source time.
  Object.assign(env, {
    HERDR_APP_BIN: join(bin, "herdr-app"),
    HC_BIN: hc,
    CALL_LOG: log,
    FAKE_STATE: state,
    FEATURE: feature,
  });
  for (const name of ["herdr-app", "hc"]) {
    writeFileSync(join(bin, name), readFileSync(join(ROOT, "tests/fixtures", `layout-${name}`)), { mode: 0o777 });
  }
  const { direct, predicate, bash, stdout, ok, localOut } = await source(
    'source "$ROOT/config/worktrunk/herdr-layout.sh"',
  );
  const clear = () => writeFileSync(log, "");
  const logged = (flags: string, pattern: string) => ok("grep", flags, "--", pattern, log);
  // As Bats' [[ "$(cat …)" == … ]]: only the text counts, not cat's status.
  const shown = async () => (await stdout('cat "$FAKE_STATE/shown"')).output;
  const label = (path: string) => direct('got="$(_wt_generate_session_name "$1")"\n_sc_out=$got', path);
  async function openSpace() {
    await direct(create, checkout);
    clear();
  }
  async function mainRepo() {
    const repo = join(dir, "repo");
    await direct('git init -q -b trunk "$1"', repo);
    return realpathSync(repo);
  }
  async function headless() {
    writeFileSync(join(state, "down"), "");
    await direct(`cp "$ROOT/tests/fixtures/hc-core" "$HC_BIN"
      export HC_STATE="$FAKE_STATE/hc.json" HC_LOG="$CALL_LOG"
      live_with() {
        jq -c --arg k "$1" --arg v "\${2:-}" \
          '[.[] | select(.state == "live" and .labels[$k] != null and ($v == "" or .labels[$k] == $v))]' "$HC_STATE"
      }`);
  }
  const shells = "live_with herdr.space";
  const desks = "live_with bercail.role agent";
  const count = (live: string, n = 1) => predicate(`[[ "$(${live} | jq length)" -eq "$1" ]]`, String(n));
  return {
    dir,
    state,
    config,
    hc,
    checkout,
    feature,
    desk,
    run,
    agent,
    clear,
    logged,
    shown,
    label,
    openSpace,
    mainRepo,
    headless,
    shells,
    desks,
    count,
    need,
    localOut,
    direct,
    predicate,
    bash,
  };
}

it("linked path main.feature labels Feature_Main", async () => {
  const { label, checkout } = await fixture();
  expect(await label(checkout)).toBe("Feature_Main");
});

it("sibling and nested worktree layouts both label Branch_Repo, with a dotted or slashed branch", async () => {
  const { dir, direct, label } = await fixture();
  const work = join(dir, "work");
  async function repo(name: string) {
    const path = join(work, name);
    await direct(
      `mkdir -p "$1"
      git -C "$1" init -q
      git -C "$1" config user.email test@example.com
      git -C "$1" config user.name test
      printf 'base\\n' >"$1/file.txt"
      git -C "$1" add file.txt
      git -C "$1" commit -qm base`,
      path,
    );
    return (folder: string, branch?: string) =>
      direct(
        'git -C "$1" worktree add -q "${@:2}"',
        path,
        ...(branch ? ["-b", branch] : ["--detach"]),
        join(work, folder),
      );
  }
  const sibling = await repo("app");
  await sibling("app.feat-x", "feat/x");
  await sibling("app.v0.18-fix", "v0.18-fix");
  await sibling("app.custom-topic", "topic");
  await sibling("app.review-12");
  const nested = await repo("lesentiel/lesentiel");
  await nested("lesentiel/explore-kvmd-api", "explore-kvmd-api");
  await nested("lesentiel/v1.2", "v1.2");
  await nested("lesentiel/ui-foldkit", "ui/foldkit");
  await nested("lesentiel/lesentiel.review-7");
  for (const [folder, want] of [
    ["app.feat-x", "Feat-x_App"],
    ["app.v0.18-fix", "V0.18-fix_App"],
    ["app.review-12", "Review-12_App"],
    ["app.custom-topic", "Topic_App"],
    ["lesentiel/ui-foldkit", "Ui-foldkit_Lesentiel"],
    ["lesentiel/explore-kvmd-api", "Explore-kvmd-api_Lesentiel"],
    ["lesentiel/v1.2", "V1.2_Lesentiel"],
    ["lesentiel/lesentiel.review-7", "Review-7_Lesentiel"],
  ] as const) {
    expect(await label(join(work, folder)), folder).toBe(want);
  }
});

it("layout create opens a space for the checkout, keeps the shown space, and starts a desk with no config", async () => {
  const { clear, config, direct, checkout, logged, feature, agent, shown } = await fixture();
  clear();
  rmSync(config, { force: true });
  await direct(create, checkout);
  expect(await logged("-qF", `herdr-app do space.new --name Main_Feature --folder ${feature} --tab Shell`)).toBe(true);
  expect(await shown()).toBe("sp-parent");
  expect(await logged("-qx", agent)).toBe(true);
});

it("layout create reuses the space open on that folder", async () => {
  const { openSpace, direct, checkout, logged } = await fixture();
  await openSpace();
  await direct(create, checkout);
  expect(await logged("-q", "space.new")).toBe(false);
});

it("post-start starts a desk even when enabled is false, leaves a live desk, and skips when handoff asks not to", async () => {
  const { openSpace, config, direct, checkout, logged, agent, shown, state, clear } = await fixture();
  await openSpace();
  writeFileSync(config, "[bstack]\nenabled = false\n");
  await direct(create, checkout);
  expect(await logged("-qx", agent)).toBe(true);
  expect(await shown()).toBe("sp-parent");
  writeFileSync(join(state, "desk"), "");
  clear();
  await direct(create, checkout);
  expect(await logged("-q", "^hc \\(run\\|kill\\)")).toBe(false);
  rmSync(join(state, "desk"), { force: true });
  clear();
  await direct(`WT_HERDR_NO_DESK=1 ${create}`, checkout);
  expect(await logged("-q", "^hc run")).toBe(false);
});

it("a main checkout's space is a plain shell for the hook and for dev; its worktree's gets a desk", async () => {
  const { dir, state, mainRepo, direct, logged, clear } = await fixture();
  const repo = await mainRepo();
  const sub = join(repo, "sub");
  mkdirSync(sub);
  const attach = 'wt_herdr_attach "$1"';
  for (const folder of [repo, sub]) {
    rmSync(join(state, "spaces.json"), { force: true });
    await direct(create, folder);
    await direct(attach, folder);
    expect(await logged("-q", `space.new .*--folder ${folder} `)).toBe(true);
  }
  expect(await logged("-q", "^hc run")).toBe(false);
  const tree = join(dir, "repo.x");
  await direct(
    `git -C "$1" -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m init
    git -C "$1" worktree add -q -b x "$2"`,
    repo,
    tree,
  );
  for (const open of [create, attach]) {
    // The fixture gives every new space one id.
    rmSync(join(state, "spaces.json"));
    clear();
    await direct(open, tree);
    expect(await logged("-q", "^hc run .*--label bercail.role=agent"), open).toBe(true);
  }
});

it("handoff starts the desk agent under the Shell, no tab of its own, with its prompt (real TERM)", async () => {
  const { openSpace, direct, checkout, logged, agent } = await fixture();
  await openSpace();
  await direct(`TERM=dumb WT_HERDR_AGENT_PROMPT=bercail-0s1 ${handoff}`, checkout);
  expect(await logged("-qx", `${agent} --prompt bercail-0s1`)).toBe(true);
  expect(await logged("-qx", "TERM=xterm-256color")).toBe(true);
});

it("handoff refuses to replace a live desk agent", async () => {
  const { openSpace, state, localOut, bash, checkout, logged } = await fixture();
  await openSpace();
  writeFileSync(join(state, "desk"), "");
  await localOut("shell");
  const { status, output } = await bash(`WT_HERDR_AGENT_PROMPT=bercail-0s2 ${handoff}`, checkout);
  expect(status, output).not.toBe(0);
  expect(output).toContain("already has desk t5");
  expect(await logged("-Eq", "^hc (kill|rm|run) ")).toBe(false);
});

it("handoff requires a prompt", async () => {
  const { openSpace, predicate, checkout } = await fixture();
  await openSpace();
  expect(await predicate(`${handoff} 2>/dev/null`, checkout)).toBe(false);
});

it("default agent is bercail-desk-agent with no prompt; issue labels only when set", async () => {
  const { openSpace, direct, checkout, logged, clear, agent } = await fixture();
  const issue = "WT_HERDR_ISSUE=bercail-0s1 WT_HERDR_ISSUE_TITLE='Fix login'";
  await openSpace();
  await direct(`WT_HERDR_AGENT_PROMPT='Your job is beads issue bercail-0s1: Fix login.' ${issue} ${handoff}`, checkout);
  expect(await logged("-q", "--label bercail.issue=bercail-0s1")).toBe(true);
  expect(await logged("-q", "--label bercail.issue_title=Fix login")).toBe(true);
  clear();
  await direct(`WT_HERDR_AGENT_PROMPT=x ${handoff}`, checkout);
  expect(await logged("-q", "bercail.issue")).toBe(false);
  clear();
  await direct(`WT_HERDR_AGENT_PROMPT=ignored ${startDefault}`, checkout);
  expect(await logged("-qx", agent)).toBe(true);
  clear();
  await direct(`${issue} WT_HERDR_AGENT_PROMPT=ignored ${startDefault}`, checkout);
  expect(await logged("-q", "bercail.issue")).toBe(false);
  expect(await logged("-qx", agent)).toBe(true);
});

it("a handoff --model reaches the desk agent and its label; a default start drops it", async () => {
  const { openSpace, direct, checkout, logged, run, desk, clear, agent } = await fixture();
  const model = "claude-bridge/fable:high";
  await openSpace();
  await direct(`WT_HERDR_AGENT_PROMPT=bercail-0s1 WT_HERDR_MODEL=${model} ${handoff}`, checkout);
  expect(
    await logged("-qx", `${run} --label bercail.model=${model} ${desk} --prompt bercail-0s1 --model ${model}`),
  ).toBe(true);
  clear();
  await direct(`WT_HERDR_MODEL=${model} ${startDefault}`, checkout);
  expect(await logged("-qx", agent)).toBe(true);
});

it("a space with no Shell terminal gets no desk", async () => {
  const { openSpace, direct, predicate, checkout, logged } = await fixture();
  await openSpace();
  await direct(`cp "$FAKE_STATE/spaces.json" "$FAKE_STATE/spaces.bak"
    jq 'map(if .id == "sp-child" then .tabs = [] else . end)' "$FAKE_STATE/spaces.bak" >"$FAKE_STATE/spaces.json"`);
  expect(await predicate(`${startDefault} 2>/dev/null`, checkout)).toBe(false);
  expect(await logged("-q", "^hc run")).toBe(false);
});

it("layout close closes only the named space", async () => {
  const { openSpace, direct, logged, clear } = await fixture();
  await openSpace();
  await direct("wt_herdr_layout_close Main_Feature");
  expect(await logged("-qF", "herdr-app do space.close --id sp-child --confirmed true")).toBe(true);
  clear();
  await direct("wt_herdr_layout_close Nope_Main");
  expect(await logged("-q", "space.close")).toBe(false);
});

it("layout close finds the space by worktree path after the checkout's branch changed", async () => {
  const { dir, direct, clear, logged, shown } = await fixture();
  const wt = join(dir, "main.renamed");
  await direct('git init -q -b branch-a "$1"', wt);
  const path = realpathSync(wt);
  await direct('wt_herdr_layout_create Branch-a_Main "$1"', wt);
  const id = await direct(
    `id="$(jq -r --arg f "$1" '.[] | select(.folder == $f) | .id' "$FAKE_STATE/spaces.json")"
    _sc_out=$id`,
    path,
  );
  expect(id).not.toBe("");
  await direct('git -C "$1" checkout -q -b branch-b', wt);
  rmSync(wt, { recursive: true, force: true });
  clear();
  await direct('wt_herdr_layout_close Branch-b_Main "$1"', wt);
  expect(await logged("-qxF", `herdr-app do space.close --id ${id} --confirmed true`)).toBe(true);
  expect(await shown()).toBe("sp-parent");
});

it("with neither a window nor hc, post-start skips the space and a handoff fails", async () => {
  const { state, hc, predicate, checkout, logged } = await fixture();
  writeFileSync(join(state, "down"), "");
  writeFileSync(hc, "#!/bin/sh\nexit 1\n");
  expect(await predicate(`${create} 2>/dev/null`, checkout)).toBe(true);
  expect(await predicate(`WT_HERDR_AGENT_PROMPT=x ${handoff} 2>/dev/null`, checkout)).toBe(false);
  expect(await logged("-q", "^herdr-app do\\|^hc run")).toBe(false);
});

it("with no window, post-start makes the space a kept labelled Shell and starts the desk under it", async () => {
  const { headless, predicate, checkout, direct, shells, desks, feature, logged } = await fixture();
  await headless();
  expect(await predicate(create, checkout)).toBe(true);
  await direct(`shells="$(${shells})"`);
  expect(await predicate('[[ "$(jq length <<<"$shells")" -eq 1 ]]')).toBe(true);
  const shell = await direct(`shell="$(jq -r '.[0].address' <<<"$shells")"\n_sc_out=$shell`);
  const space = await direct(`space="$(jq -r '.[0].labels["herdr.space"]' <<<"$shells")"\n_sc_out=$space`);
  expect(space).toMatch(/^sp[0-9a-f]{32}$/);
  expect(
    await predicate(`jq -e --arg f "$FEATURE" '.[0] | .cwd == $f and .parent == null
    and (.labels["herdr.tab"] | test("^tb[0-9a-f]{32}$")) and .labels["bercail.space_name"] == "Main_Feature"' <<<"$shells" >/dev/null`),
  ).toBe(true);
  expect(
    await logged("-q", `^run --bg --keep --no-parent --no-notify --cwd ${feature} --label herdr.space=${space} `),
  ).toBe(true);
  await direct(`desks="$(${desks})"`);
  expect(
    await predicate(
      `jq -e --arg p "$1" --arg s "$2" --arg f "$FEATURE" '
    length == 1 and .[0].parent == $p and .[0].labels["bercail.space"] == $s and .[0].cwd == $f' <<<"$desks" >/dev/null`,
      shell,
      space,
    ),
  ).toBe(true);
  expect(await logged("-q", "^herdr-app do")).toBe(false);
});

it("with no window, post-start reuses its space and desk, and a handoff refuses replacement", async () => {
  const { headless, predicate, checkout, direct, shells, desks, count, clear, logged } = await fixture();
  await headless();
  expect(await predicate(create, checkout)).toBe(true);
  await direct(`space="$(${shells} | jq -r '.[0].labels["herdr.space"]')"
    desk="$(${desks} | jq -r '.[0].address')"`);
  expect(await predicate(create, checkout)).toBe(true);
  expect(await count(shells)).toBe(true);
  expect(await predicate(`[[ "$(${desks} | jq -r '.[].address')" == "$desk" ]]`)).toBe(true);
  clear();
  expect(await predicate(`WT_HERDR_AGENT_PROMPT=bercail-0s1 ${handoff}`, checkout)).toBe(false);
  expect(await count(shells)).toBe(true);
  expect(
    await predicate(
      `${desks} | jq -e --arg d "$desk" --arg s "$space" 'length == 1 and .[0].address == $d and .[0].labels["bercail.space"] == $s' >/dev/null`,
    ),
  ).toBe(true);
  expect(await logged("-Eq", "^(kill|rm|run) ")).toBe(false);
});

it("a terminal that ends between hc ls and hc get leaves the desk's ownership known, and the desk starts", async () => {
  const { headless, hc, direct, localOut, bash, checkout, count, desks } = await fixture();
  await headless();
  renameSync(hc, `${hc}-core`);
  writeFileSync(
    hc,
    `#!/usr/bin/env bash
[[ "$1 \${2:-}" != "get t-gone" ]] || { printf '{"error":{"kind":"not_found"}}\\n'; exit 3; }
exec "\${0%/*}/hc-core" "$@"
`,
    { mode: 0o777 },
  );
  await direct(`jq -n '[{address:"t-gone",cwd:"/elsewhere",parent:null,labels:{},state:"live"}]' >"$HC_STATE"`);
  await localOut("shell");
  const { status, output } = await bash(`WT_HERDR_AGENT_PROMPT=bercail-0s1 ${handoff}`, checkout);
  expect(status, output).toBe(0);
  expect(output).not.toContain("UNKNOWN");
  expect(await count(desks)).toBe(true);
});

it("a space's desk with no address in hc's answer leaves ownership UNKNOWN, not deskless", async () => {
  const { hc, predicate } = await fixture();
  writeFileSync(hc, `#!/bin/sh\necho '{"terminals":[{"state":"live"}]}'\n`);
  expect(await predicate("_wt_herdr_space_desk sp-child")).toBe(false);
});

it("with no window, two post-starts at once on one checkout make one space and one desk", async (ctx) => {
  const { need, headless, direct, checkout, count, shells, desks } = await fixture();
  need(ctx, "flock");
  await headless();
  await direct(
    `export HC_RUN_DELAY=0.5
    ${create} &
    a=$!
    ${create} &
    b=$!
    wait "$a" "$b"`,
    checkout,
  );
  expect(await count(shells)).toBe(true);
  expect(await count(desks)).toBe(true);
});

it("with no window, a terminal of any space or a desk on the main checkout keeps it from another; a helper there does not", async () => {
  const { headless, dir, direct, clear, predicate, logged, shells } = await fixture();
  await headless();
  const folder = realpathSync(join(dir, "main"));
  for (const terminal of [
    '{"labels":{"herdr.space":"sp1","herdr.tab":"tb1"}}',
    '{"labels":{"bercail.role":"agent","bercail.space":"sp2"}}',
  ]) {
    await direct(
      `jq -n --arg f "$1" --argjson t "$2" '[{address:"t1",cwd:$f,parent:null,state:"live"} + $t]' >"$HC_STATE"`,
      folder,
      terminal,
    );
    clear();
    expect(await predicate('wt_herdr_main_space "$1"', folder), terminal).toBe(true);
    expect(await logged("-q", "^run "), terminal).toBe(false);
  }
  await direct(
    `jq -n --arg f "$1" '[{address:"t1",cwd:$f,parent:"t0",labels:{"bercail.role":"bstack-builder"},state:"live"}]' >"$HC_STATE"`,
    folder,
  );
  expect(await predicate('wt_herdr_main_space "$1"', folder)).toBe(true);
  expect(
    await predicate(`${shells} | jq -e 'length == 1 and .[0].labels["bercail.space_name"] == "_Main"' >/dev/null`),
  ).toBe(true);
});

it("with no window, a window's Shell someone cd'd into the checkout does not get its desk", async () => {
  const { headless, direct, predicate, checkout, desks } = await fixture();
  await headless();
  await direct(
    `jq -n --arg f "$FEATURE" '[{address:"t1",cwd:$f,parent:null,state:"live",labels:{"herdr.space":"sp-main","herdr.tab":"tb1"}}]' >"$HC_STATE"`,
  );
  expect(await predicate(create, checkout)).toBe(true);
  expect(
    await predicate(
      `${desks} | jq -e 'length == 1 and .[0].labels["bercail.space"] != "sp-main" and .[0].parent != "t1"' >/dev/null`,
    ),
  ).toBe(true);
});

it("a main checkout with no space gets a plain shell space, and the shown space stays", async () => {
  const { mainRepo, clear, predicate, logged, shown } = await fixture();
  const repo = await mainRepo();
  clear();
  // From inside the checkout, an unknown terminal folder isn't this folder.
  expect(await predicate('(cd "$1" && wt_herdr_main_space "$1")', repo)).toBe(true);
  expect(await logged("-qxF", `herdr-app do space.new --name Trunk_Repo --folder ${repo} --tab Shell`)).toBe(true);
  expect(await logged("-q", "^hc run")).toBe(false);
  expect(await shown()).toBe("sp-parent");
});

it("a space made on the main checkout, on any machine, or whose shell is there now, is kept", async () => {
  const { mainRepo, state, clear, predicate, logged } = await fixture();
  const repo = await mainRepo();
  for (const layout of [
    `[{"id":"sp-r","name":"Repo","folder":"${repo}","machine":"box","tabs":[{"terminals":[{"terminal":"t1"}]}]}]`,
    '[{"id":"sp-h","name":"repo","folder":"/home","machine":null,"tabs":[{"terminals":[{"terminal":"t1"}]}]}]',
  ]) {
    writeFileSync(join(state, "spaces.json"), layout);
    writeFileSync(join(state, "cwd-t1"), repo);
    clear();
    expect(await predicate('wt_herdr_main_space "$1"', repo), layout).toBe(true);
    expect(await logged("-q", "space.new"), layout).toBe(false);
  }
});

it("with no window, a main checkout with no space gets a plain Shell space through hc", async () => {
  const { mainRepo, headless, predicate, shells, desks, count } = await fixture();
  const repo = await mainRepo();
  await headless();
  expect(await predicate('wt_herdr_main_space "$1"', repo)).toBe(true);
  expect(
    await predicate(
      `${shells} | jq -e --arg r "$1" 'length == 1 and .[0].cwd == $r and .[0].labels["bercail.space_name"] == "Trunk_Repo"' >/dev/null`,
      repo,
    ),
  ).toBe(true);
  expect(await count(desks, 0)).toBe(true);
});

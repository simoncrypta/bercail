import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { json, ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

const run = '"$ROOT/bin/bercail" routine run cleanup';
const emitted = "emitted, 1 found (1 new, 0 changed)";
const quiet = "skipped (quiet), 1 found, nothing new or changed";

type Finding = { key: string; title: string; detail?: string; repo?: string; issue?: string };
const keys = (rows: Finding[]) => rows.map((row) => row.key).sort();

async function cleanup(ctx: TestContext) {
  const { dir, bin, env, source, need } = shellChild();
  need(ctx, "git", "jq", "flock", "sha256sum");
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  env.PATH = `${bin}:${env.PATH}`;
  env.GIT_ALLOW_PROTOCOL = "file";
  writeFileSync(join(bin, "node"), `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`);
  const { direct, stdout, bash } = await source(`{
    source "$ROOT/tests/test_helper.bash"
    source "$ROOT/tests/routine_cleanup.bash"
    cleanup_setup
  }`);
  const main = await direct('_sc_out="$MAIN"');
  const state = join(env.XDG_STATE_HOME!, "bercail");
  const seen = join(state, "routines/cleanup/seen-done.json");
  async function success(command: string) {
    const { status, output } = await stdout(command);
    expect(status, `${command}: ${output}`).toBe(0);
    return output;
  }
  async function failure(command: string, reason: string) {
    const { status, output } = await bash(command);
    expect(status, `${command}: ${output}`).toBe(1);
    expect(output).toContain(reason);
  }
  async function query(at?: number): Promise<Finding[]> {
    if (at !== undefined) await direct(`clock $((day + ${at}))`);
    const output = await success("query");
    return output ? output.split("\n").map((line) => JSON.parse(line)) : [];
  }
  return { direct, main, state, seen, query, success, failure, bash };
}

it("cleanup leaves a clean state without findings or done desks", async (ctx) => {
  const { direct, query, seen } = await cleanup(ctx);
  await direct("clean_state");
  expect(await query()).toEqual([]);
  expect(json(seen)).toEqual({});
});

it("cleanup reports only the closed job that passes preview and leaves its worktree intact", async (ctx) => {
  const { direct, main, query } = await cleanup(ctx);
  await direct("closed_jobs");
  expect(await query()).toMatchObject([
    {
      key: `cleanup:${main}.alpha`,
      repo: main,
      issue: "w-alpha",
      title: "w-alpha: Job w-alpha is closed; bercail cleanup can retire its worktree",
    },
  ]);
  expect(statSync(`${main}.alpha`).isDirectory()).toBe(true);
});

it("cleanup reports staged work on a closed job unless the desk is working, and fails on unreadable indexes", async (ctx) => {
  const { direct, main, query, bash } = await cleanup(ctx);
  await direct("staged_jobs");
  expect(keys(await query())).toEqual([`staged-closed:${main}.alpha`]);
  if (process.getuid?.() !== 0) {
    await direct('index="$(git -C "$WORK/widgets.alpha" rev-parse --path-format=absolute --git-path index)"');
    for (const path of ["$index", "$WORK/widgets.alpha/.git", "$WORK/widgets.alpha"]) {
      // The hook makes the path unreadable only after the query has found the worktree.
      await direct(
        path === "$index" ? 'chmod 000 "$index"' : `printf 'chmod 000 %q\\n' "${path}" >"$MAIN/.beads/fake/w-1.hook"`,
      );
      const result = await bash("query");
      await direct(`chmod ${path === "$WORK/widgets.alpha" ? 700 : 600} "${path}"`);
      expect(result.status, path).not.toBe(0);
      expect(result.output).toContain(`error: git could not read the index of ${main}.alpha`);
    }
    await direct('rm "$MAIN/.beads/fake/w-1.hook"');
  }
  await direct("desk_state d-alpha working");
  expect(await query()).toEqual([]);
});

it("cleanup skips worktrees removed during the query, not the remaining closed job", async (ctx) => {
  const { direct, main, query, seen } = await cleanup(ctx);
  await direct("removed_jobs");
  expect(keys(await query())).toEqual([`cleanup:${main}.charlie`]);
  expect(json(seen)).toEqual({});
});

it("cleanup needs two sightings on different days at least 20 hours apart and resets on resumed work", async (ctx) => {
  const { direct, query, seen, success } = await cleanup(ctx);
  await direct("done_desks");
  await success("BERCAIL_ROUTINE_DRY_RUN=1 query");
  expect(existsSync(seen)).toBe(false);
  expect(await query()).toEqual([]);
  await direct('desk d-bravo "$WORK/widgets.bravo" w-2 done');
  expect(await query(27000)).toEqual([]);
  expect(await query(77400)).toEqual([]); // 21 hours later, same day
  expect(keys(await query(95400))).toEqual(["done-desk:d-alpha"]); // bravo: only 19 hours
  await direct("desk_state d-alpha idle");
  const both = await query(113400);
  expect(keys(both)).toEqual(["done-desk:d-alpha", "done-desk:d-bravo"]);
  expect(both.find((row) => row.key === "done-desk:d-alpha")?.title).toBe(
    "w-1: Job w-1: desk d-alpha finished, with nothing staged",
  );
  await direct("desk_state d-bravo working");
  await query();
  await direct("desk_state d-bravo done");
  expect(keys(await query(200000))).toEqual(["done-desk:d-alpha"]);
});

it("cleanup reports only overdue promises in the last matching turn without quoting the turn", async (ctx) => {
  const { direct, main, query } = await cleanup(ctx);
  await direct("promises");
  expect(keys(await query())).toEqual(["bg-done:b-juliet"]);
  const overdue = await query(121);
  expect(keys(overdue)).toEqual(["bg-done:b-juliet", "promised-step:d-alpha", "promised-step:d-kilo"]);
  expect(overdue.find((row) => row.key === "promised-step:d-alpha")).toMatchObject({
    detail: `${main} (session s-d-alpha, message m4)`,
    repo: main,
    issue: "w-1",
  });
  expect(JSON.stringify(overdue)).not.toMatch(/tep 3|device/);
  await direct(`sed -i '1s/s-d-alpha/s-other/' "$BATS_TEST_TMPDIR/sessions/d-alpha.jsonl"`);
  expect(keys(await query())).toEqual(["bg-done:b-juliet", "promised-step:d-kilo"]);
});

it("cleanup sends Shep one event for the same overdue report", async (ctx) => {
  const { direct, success, state } = await cleanup(ctx);
  await direct(`job w-1 open
    desk d-alpha "$MAIN" w-1 idle
    turn d-alpha w-1 "$day" '**Next:** I run \`check\` again in a minute.'
    clock $((day + 61))`);
  expect(await success(run)).toContain(emitted);
  await direct("clock $((day + 300))");
  expect(await success(run)).toContain(quiet);
  expect(
    readdirSync(join(state, "shep/inbox"), { recursive: true, encoding: "utf8" }).filter((file) =>
      file.endsWith(".json"),
    ),
  ).toHaveLength(1);
});

it("cleanup reports finished background Sheps but not working or blocked ones", async (ctx) => {
  const { direct, query } = await cleanup(ctx);
  await direct(`job w-1 open
    desk b-1 "$MAIN" w-1 done bg
    desk b-2 "$MAIN" w-2 idle bg
    desk b-3 "$MAIN" w-3 working bg
    desk b-4 "$MAIN" w-4 blocked bg`);
  const rows = await query();
  expect(keys(rows)).toEqual(["bg-done:b-1", "bg-done:b-2"]);
  expect(rows.find((row) => row.key === "bg-done:b-1")?.title).toBe(
    "background Shep n-b-1 (w-1: Job w-1) finished and is still live",
  );
});

it("cleanup reports only a handoff's local space on a missing worktree while a window runs", async (ctx) => {
  const { direct, query } = await cleanup(ctx);
  await direct("spaces");
  expect(keys(await query())).toEqual(["space:sp-alpha"]);
  await direct('rm "$HERDR"');
  expect(await query()).toEqual([]);
});

it("cleanup reports old stale cards and unseen defaults, not fresh, recent or acknowledged cards", async (ctx) => {
  const { direct, query } = await cleanup(ctx);
  await direct("old_cards");
  const stale = await direct('_sc_out="$stale"');
  const dflt = await direct('_sc_out="$dflt"');
  const rows = await query();
  expect(keys(rows)).toEqual([`card:${stale}`, `card:${dflt}`].sort());
  expect(rows.find((row) => row.key === `card:${stale}`)?.title).toBe(
    `${stale} (planning) no longer checks out, and was asked over 3 days ago: Which first for stale?`,
  );
  expect(rows.find((row) => row.key === `card:${dflt}`)?.title).toBe(
    `${dflt} (planning) defaulted to "auth" over 3 days ago, and nobody said OK: Which first for dflt?`,
  );
});

it("cleanup reports a settled Discuss terminal and a topic only when no card waits", async (ctx) => {
  const { direct, query } = await cleanup(ctx);
  await direct("discussion");
  const settled = await direct('_sc_out="$settled"');
  const rows = await query();
  expect(keys(rows)).toEqual(["discuss:q-done", "thread:settled"]);
  expect(rows.find((row) => row.key === "discuss:q-done")?.title).toBe(
    `Discuss terminal q-done is open on ${settled}, whose card is answered`,
  );
  await direct(`ledger '.selected = "waits"'`);
  expect(keys(await query())).toEqual(["discuss:q-done"]);
});

it("cleanup fails on missing sources and does not resend a finding after recovery", async (ctx) => {
  const { direct, main, success, failure, seen } = await cleanup(ctx);
  await direct('desk b-1 "$MAIN" w-1 done bg');
  expect((await success(`${run} --dry-run`)).split("\n").slice(0, 2)).toEqual([
    `cleanup: ${emitted}; dry run, nothing written`,
    "  new      bg-done:b-1  background Shep n-b-1 (w-1: Job w-1) finished and is still live",
  ]);
  expect(existsSync(seen)).toBe(false);
  expect(await success(run)).toContain(emitted);
  for (const role of ["agent", "shep-discuss"]) {
    await failure(
      `HC_FAIL="ls --json --label bercail.role=${role}" ${run}`,
      "failed: exit 1: error: hc did not list the",
    );
  }
  expect(await success(run)).toContain(quiet);
  await direct("worktree alpha w-1; job w-1 closed");
  await failure(
    'HC_FAIL="ls --json" query',
    `error: could not tell which Herdr space is on ${main}.alpha: hc did not answer in full`,
  );
  await direct(
    `jq -n --arg f "$WORK/widgets.alpha" '{spaces: [{id: "sp-alpha", name: "Alpha", folder: $f, machine: null}]}' >"$HERDR"`,
  );
  await failure(
    'HC_FAIL="ls --json" query',
    `error: cleanup --check ${main}.alpha could not read what it needs: hc did not list its terminals`,
  );
  await direct("broken_session");
  await failure("query", "error: could not read the session of desk d-1");
});

it("cleanup fails on an interrupted preview while ordinary cleanup preserves exit 130", async (ctx) => {
  const { direct, main, failure, bash, seen } = await cleanup(ctx);
  await direct("interrupt_git");
  const reason = `error: cleanup --check ${main}.alpha could not read what it needs:`;
  await failure("query", reason);
  expect((await bash('"$ROOT/bin/bercail" cleanup "$WORK/widgets.alpha"')).status).toBe(130);
  expect(statSync(`${main}.alpha`).isDirectory()).toBe(true);
  expect(existsSync(seen)).toBe(false);
  await direct("interrupt_node");
  for (const status of [1, 2, 126, 127, 128, 137]) await failure(`STATUS=${status} query`, reason);
});

it("cleanup waits for slow bd, fails on timeout or kill and stays quiet after recovery", async (ctx) => {
  const { direct, main, success, failure } = await cleanup(ctx);
  await direct(`worktree alpha w-1
    job w-1 closed
    echo 'sleep 5' >"$MAIN/.beads/fake/w-1.hook"`);
  expect(await success(run)).toContain(emitted);
  for (const status of [124, 137]) {
    await direct(`echo 'exit ${status}' >"$MAIN/.beads/fake/w-1.hook"`);
    await failure(
      run,
      `failed: exit 1: error: the lookup of w-1 in ${main} was killed or ran out of time (status ${status})`,
    );
  }
  await direct('rm "$MAIN/.beads/fake/w-1.hook"');
  expect(await success(run)).toContain(quiet);
});

it("cleanup checks a stale review without writing the index or objects and accepts a colon in the repo path", async (ctx) => {
  const { direct, success } = await cleanup(ctx);
  await direct("review_card");
  expect(await direct('_sc_out="$token"')).toBe("Q1@1");
  await direct("stage_review");
  const before = await success("review_snapshot");
  const rows = await success("BERCAIL_ROUTINE_DRY_RUN=1 query");
  expect(JSON.parse(rows).key).toBe("card:Q1@1");
  expect(await success("review_snapshot")).toBe(before);
  await direct("colon_repo");
});

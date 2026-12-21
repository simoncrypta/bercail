// bercail cleanup <worktree> against a real git repo with a bare remote, a fake
// Herdr app and a fake hc: what it archives, removes, ends and closes, and what
// it refuses. The cases are the G3 entries in the mistakes ledger.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture(ctx: TestContext) {
  const { dir, bin, env, need, source } = shellChild();
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  need(ctx, "git", "jq", "node");
  // As in test_helper's need_node, replace the stub with a wrapper, not a symlink.
  writeFileSync(join(bin, "node"), `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`);
  const { direct, predicate, localOut } = await source(String.raw`{
    source "$BATS_TEST_DIRNAME/test_helper.bash"
    source "$BATS_TEST_DIRNAME/cleanup.bash"
    # As in deps.test.ts, shadow host tools before the case puts its bin on PATH.
    for tool in curl mise gh op; do
      command -v "$tool" >/dev/null 2>&1 || continue
      printf '#!/bin/sh\necho "%s $*" >>"$BATS_TEST_TMPDIR/blocked"\nexit 127\n' "$tool" >"$BATS_TEST_TMPDIR/bin/$tool"
      chmod +x "$BATS_TEST_TMPDIR/bin/$tool"
    done
    cleanup_setup
  }`);
  async function check(body: string) {
    expect(await predicate(body)).toBe(true);
  }
  return { direct, check, localOut, predicate };
}

it("cleanup among many open spaces retires only the one named, desk before its builder, and reports open and recent", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare name
    for name in alpha bravo charlie delta; do desk_space "$name"; done`);
  await check('out="$("$BERCAIL" cleanup "$WORK/widgets.bravo" 2>&1)" || fail "cleanup: $out"');
  await check('[[ ! -e "$WORK/widgets.bravo" ]] || fail "the worktree is removed"');
  await check('git -C "$WORK/widgets" show-ref --verify --quiet refs/heads/bravo || fail "the branch stays"');
  await direct(String.raw`assert_eq "sp-alpha sp-charlie sp-delta" "$(jq -r '[.spaces[].id] | join(" ")' "$STATE/herdr.json")" \
      "only bravo's space closes"`);
  await direct(
    String.raw`assert_eq "hc kill d-bravo"$'\n'"hc kill b-bravo" "$(grep '^hc kill' "$CALLS")" "the desk ends first, then its builder"`,
  );
  await direct(String.raw`assert_eq 9 "$(jq '[.[] | select(.state == "live" and .labels["herdr.space"] != "sp-bravo")] | length' "$STATE/hc.json")" \
      "the other spaces' terminals keep running"`);
  await check(
    '[[ -d "$WORK/widgets.alpha" && -d "$WORK/widgets.charlie" && -d "$WORK/widgets.delta" ]] || fail "the other worktrees stay"',
  );
  await direct('assert_has "$out" "branch bravo stays" "the report says the branch is kept"');
  await direct(String.raw`assert_has "$out" "Herdr sidebar: 3 open, 2 recent" \
      "the report gives what the sidebar shows, not only the space it closed"`);
});

it("cleanup copies .bercail/ to the archive as it was, links included, before it removes anything", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare dest
    desk_space alpha`);
  await check('out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup: $out"');
  await direct(String.raw`dest="$(find "$ARCHIVE" -mindepth 1 -maxdepth 1 -name '*-alpha')"`);
  await check(
    String.raw`[[ "$(basename "$dest")" =~ ^[0-9]{8}T[0-9]{6}Z-alpha$ ]] || fail "one archive dir, <UTC stamp>-<checkout>: '$dest'"`,
  );
  await direct('assert_eq "all green" "$(<"$dest/.bercail/verify/run-1/unit.txt")" "the evidence is copied"');
  await direct('assert_eq "# alpha" "$(<"$dest/.bercail/description.md")" "the description is copied"');
  await direct('assert_eq "verify/run-1/unit.txt" "$(readlink "$dest/.bercail/latest")" "a link is copied as a link"');
  await direct('assert_eq 700 "$(stat -c %a "$ARCHIVE")" "the archive is private"');
  await direct('assert_has "$out" "archived .bercail/ to $dest/.bercail" "the report names the copy"');
});

it("cleanup records the checkout it retired, once it is gone, for dispatch to start the job a new desk", async (ctx) => {
  const { check, direct, localOut, predicate } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt
    desk_space alpha
    wt="$WORK/widgets.alpha"`);
  await check('out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "cleanup: $out"');
  await check(String.raw`jq -se --arg p "$wt" --arg r "$WORK/widgets" 'length == 1 and (.[0] | .path == $p and .repo == $r and .branch == "alpha"
      and (.at | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$")))' "$XDG_STATE_HOME/bercail/retired.jsonl" >/dev/null \
      || fail "one line names the retired checkout: $(cat "$XDG_STATE_HOME/bercail/retired.jsonl")"`);
  // It is retired even when the line cannot be written; the warning says what a dispatch will ask.
  if (!(await predicate('[[ "$(id -u)" != 0 ]]'))) return;
  await direct(String.raw`desk_space bravo
    chmod 400 "$XDG_STATE_HOME/bercail/retired.jsonl"`);
  await check('out="$("$BERCAIL" cleanup "$WORK/widgets.bravo" 2>&1)" || fail "cleanup: $out"');
  await check('[[ ! -e "$WORK/widgets.bravo" ]] || fail "the worktree is removed"');
  await direct(
    'assert_has "$out" "could not record $WORK/widgets.bravo in retired.jsonl; a dispatch of its job will ask you to run bercail cleanup --gone $WORK/widgets.bravo" "the warning"',
  );
});

it("cleanup --gone records a checkout removed some other way, only one a handoff names and git no longer lists", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt handoffs="$XDG_STATE_HOME/bercail/handoffs.jsonl"
    desk_space alpha
    wt="$WORK/widgets.alpha"`);
  await check(
    'if out="$("$BERCAIL" cleanup --gone "$wt" 2>&1)"; then fail "a checkout still there is recorded gone: $out"; fi',
  );
  await direct('assert_has "$out" "$wt is still there; bercail cleanup $wt retires it" "still there"');
  await direct('rm -rf "$wt"');
  await check(
    'if out="$("$BERCAIL" cleanup --gone "$wt" 2>&1)"; then fail "a checkout no handoff names is recorded: $out"; fi',
  );
  await direct('assert_has "$out" "no handoff names $wt" "no handoff"');
  await direct(String.raw`mkdir -p "$(dirname "$handoffs")"
    jq -nc --arg p "$wt" --arg r "$WORK/widgets" '{at:"2026-11-20T10:00:00Z",path:$p,branch:"alpha",issue:"w-1",desk:"d-alpha",repo:$r}' >"$handoffs"`);
  await check(
    'if out="$("$BERCAIL" cleanup --gone "$wt" 2>&1)"; then fail "a checkout git still lists is recorded: $out"; fi',
  );
  await direct(
    'assert_has "$out" "git still lists $wt as a worktree; run git -C $WORK/widgets worktree prune" "still listed"',
  );
  await check('[[ ! -e "$XDG_STATE_HOME/bercail/retired.jsonl" ]] || fail "a refusal records nothing"');
  await direct('git -C "$WORK/widgets" worktree prune');
  await check('out="$("$BERCAIL" cleanup --gone "$wt" 2>&1)" || fail "cleanup --gone: $out"');
  await direct('assert_has "$out" "recorded $wt as retired" "the report"');
  await check(String.raw`jq -se --arg p "$wt" --arg r "$WORK/widgets" 'length == 1 and (.[0] | .path == $p and .repo == $r and .branch == "alpha" and .gone)' \
      "$XDG_STATE_HOME/bercail/retired.jsonl" >/dev/null || fail "$(cat "$XDG_STATE_HOME/bercail/retired.jsonl")"`);
  await check(String.raw`if grep -q 'space.close\|^hc kill' "$CALLS"; then fail "--gone ends and closes nothing"; fi`);
});

it("cleanup --gone retires a checkout whose path is an empty leftover folder, and removes the folder", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt handoffs="$XDG_STATE_HOME/bercail/handoffs.jsonl"
    desk_space alpha
    wt="$WORK/widgets.alpha"
    rm -rf "$wt"
    git -C "$WORK/widgets" worktree prune
    mkdir -p "$(dirname "$handoffs")" "$wt"
    # As in the incident: a handoff from before records carried its repo.
    jq -nc --arg p "$wt" '{at:"2026-11-20T10:00:00Z",path:$p,branch:"alpha",issue:"w-1",desk:"d-alpha"}' >"$handoffs"
    : >"$wt/.hidden"`);
  await check(
    'if out="$("$BERCAIL" cleanup --gone "$wt" 2>&1)"; then fail "a folder with a file in it is recorded gone: $out"; fi',
  );
  await direct('assert_has "$out" "$wt is still there, but holds no checkout" "not empty"');
  await check('[[ -f "$wt/.hidden" ]] || fail "a folder with a file in it stays"');
  await direct(String.raw`rm "$wt/.hidden"
    # An empty folder reached through a link in the path is another folder: it stays.
    mv "$WORK" "$BATS_TEST_TMPDIR/real-work"
    ln -s "$BATS_TEST_TMPDIR/real-work" "$WORK"`);
  await check(
    'if out="$("$BERCAIL" cleanup --gone "$wt" 2>&1)"; then fail "an empty folder through a link is removed: $out"; fi',
  );
  await direct(
    'assert_has "$out" "could not remove the empty folder $wt, or it is reached through a link" "through a link"',
  );
  await check('[[ -d "$BATS_TEST_TMPDIR/real-work/widgets.alpha" ]] || fail "the folder through the link stays"');
  await direct(String.raw`rm "$WORK"
    mv "$BATS_TEST_TMPDIR/real-work" "$WORK"`);
  await check('out="$("$BERCAIL" cleanup --gone "$wt" 2>&1)" || fail "cleanup --gone: $out"');
  await direct('assert_has "$out" "removed the empty folder $wt; recorded $wt as retired" "the report"');
  await check('[[ ! -e "$wt" ]] || fail "the empty folder is removed"');
  await check(String.raw`jq -se --arg p "$wt" 'length == 1 and (.[0] | .path == $p and .branch == "alpha" and .gone)' \
      "$XDG_STATE_HOME/bercail/retired.jsonl" >/dev/null || fail "$(cat "$XDG_STATE_HOME/bercail/retired.jsonl")"`);
});

it("cleanup removes nothing when the archive cannot be written", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`desk_space alpha
    printf 'not a dir\n' >"$HOME/Work/worktree-archives"`);
  await check(
    'if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "cleanup without an archive succeeds: $out"; fi',
  );
  await direct('assert_has "$out" "nothing was removed" "the refusal says nothing went"');
  await direct('assert_kept alpha "no archive"');
});

it("cleanup leaves no partial archive when a file will not copy", async (ctx) => {
  const { check, direct, localOut, predicate } = await fixture(ctx);
  await localOut("child");
  if (!(await predicate('[[ "$(id -u)" != 0 ]]'))) ctx.skip("root reads an unreadable file");
  await direct(String.raw`desk_space alpha
    chmod 000 "$WORK/widgets.alpha/.bercail/description.md"`);
  await check(
    'if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "cleanup with a partial copy succeeds: $out"; fi',
  );
  await direct('chmod 600 "$WORK/widgets.alpha/.bercail/description.md"');
  await direct('assert_has "$out" "nothing was removed" "the refusal says nothing went"');
  await check('[[ -z "$(ls -A "$ARCHIVE")" ]] || fail "the partial copy is removed: $(ls -A "$ARCHIVE")"');
  await direct('rmdir "$ARCHIVE"');
  await direct('assert_kept alpha "partial copy"');
});

it("cleanup refuses a tree with work nobody reviewed: staged, changed or new files", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`desk_space alpha
    printf 'more\n' >>"$WORK/widgets.alpha/alpha.txt"`);
  await check(
    'if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "a changed tree is removed: $out"; fi',
  );
  await direct('assert_has "$out" "work nobody reviewed" "the refusal names the cause"');
  await direct('assert_kept alpha "changed"');
  await direct('git -C "$WORK/widgets.alpha" add alpha.txt');
  await check(
    'if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "a staged tree is removed: $out"; fi',
  );
  await direct('assert_kept alpha "staged"');
  await direct(String.raw`git -C "$WORK/widgets.alpha" reset -q --hard
    mkdir "$WORK/widgets.alpha/notes"
    printf 'new\n' >"$WORK/widgets.alpha/notes/todo.md"`);
  await check(
    'if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "a tree with a new file is removed: $out"; fi',
  );
  await direct('assert_kept alpha "untracked"');
  await check('[[ -f "$WORK/widgets.alpha/notes/todo.md" ]] || fail "the new file stays"');
});

it("cleanup refuses commits on neither trunk nor the remote, and takes them once on either", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt
    desk_space alpha
    wt="$WORK/widgets.alpha"
    printf 'x\n' >"$wt/local.txt"
    git -C "$wt" add local.txt
    git -C "$wt" commit -qm "local only"`);
  await check('if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "an unpushed commit is removed: $out"; fi');
  await direct(
    'assert_has "$out" "1 commits are on neither master nor the remote" "the refusal names the count and trunk"',
  );
  await direct('assert_kept alpha "unpushed"');
  await direct(String.raw`# Merged into local master, not pushed: trunk holds it.
    git -C "$WORK/widgets" merge -q --no-edit alpha`);
  await check('out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "a commit on trunk is refused: $out"');
  await check('[[ ! -e "$wt" ]] || fail "the worktree is removed"');
});

it("cleanup takes a commit whose patch landed on trunk under another id, and still refuses one whose patch did not", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt
    desk_space alpha
    wt="$WORK/widgets.alpha"
    printf 'x\n' >"$wt/local.txt"
    git -C "$wt" add local.txt
    git -C "$wt" commit -qm "local only"
    # The same patch replayed on a moved trunk and pushed there: another id (bercail-ao5i).
    printf 'moved\n' >"$WORK/widgets/moved.txt"
    git -C "$WORK/widgets" add moved.txt
    git -C "$WORK/widgets" commit -qm moved
    git -C "$WORK/widgets" cherry-pick "$(git -C "$wt" rev-parse HEAD)" >/dev/null
    git -C "$WORK/widgets" push -q origin master
    git -C "$WORK/widgets" reset -q --hard HEAD~2`);
  await check(
    'git -C "$wt" cherry origin/master HEAD | grep -qx -- "- $(git -C "$wt" rev-parse HEAD)" || fail "the setup is not a landed patch"',
  );
  await direct(String.raw`printf 'y\n' >"$wt/other.txt"
    git -C "$wt" add other.txt
    git -C "$wt" commit -qm "not landed"`);
  await check(
    'if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "a commit whose patch is nowhere is removed: $out"; fi',
  );
  await direct('assert_has "$out" "1 commits are on neither master nor the remote" "only the unlanded commit counts"');
  await direct('assert_kept alpha "one patch not landed"');
  await direct('git -C "$wt" reset -q --hard HEAD~1');
  await check('out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "a landed patch is refused: $out"');
  await direct(String.raw`assert_has "$out" "1 commits are on master under another id, as the same patch or replayed; they count as landed" \
      "the report says why it counts"`);
  await check('[[ ! -e "$wt" ]] || fail "the worktree is removed"');
});

it("cleanup takes a commit replayed onto trunk with shifted context, not the same lines changed elsewhere", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt c before
    desk_space alpha
    wt="$WORK/widgets.alpha"
    printf '%s\n' one two three four five six seven '[camera]' 'on = no' '[speaker]' 'on = no' >"$wt/lines.txt"
    git -C "$wt" add lines.txt
    git -C "$wt" commit -qm lines
    git -C "$wt" push -q origin alpha
    git -C "$WORK/widgets" merge -q --ff-only origin/alpha
    # The camera's line, while trunk changes the speaker's the same way: one patch id with -U0.
    sed -i '9s/no/yes/' "$wt/lines.txt"
    git -C "$wt" commit -qam camera
    printf 'moved\n' >"$WORK/widgets/moved.txt"
    git -C "$WORK/widgets" add moved.txt
    git -C "$WORK/widgets" commit -qm moved
    sed -i '11s/no/yes/' "$WORK/widgets/lines.txt"
    git -C "$WORK/widgets" commit -qam speaker
    git -C "$WORK/widgets" push -q origin master`);
  await check(String.raw`[[ "$(git -C "$wt" show -U0 HEAD | git patch-id --stable | cut -d' ' -f1)" == \
      "$(git -C "$wt" show -U0 origin/master | git patch-id --stable | cut -d' ' -f1)" ]] || fail "the setup is not one -U0 patch id"`);
  await direct(String.raw`before="$(git -C "$WORK/widgets" count-objects -v | grep -E '^(count|in-pack):')"`);
  await check(
    'if out="$("$BERCAIL" cleanup --check "$wt" 2>&1)"; then fail "the same lines changed elsewhere count as landed: $out"; fi',
  );
  await direct(
    String.raw`assert_has "$out" "1 commits are on neither master nor the remote" "the camera's change is not landed"`,
  );
  await direct(
    String.raw`assert_eq "$before" "$(git -C "$WORK/widgets" count-objects -v | grep -E '^(count|in-pack):')" "--check writes no object"`,
  );
  await direct(String.raw`git -C "$wt" reset -q --hard HEAD~1
    sed -i 's/^five$/five\nnew/' "$wt/lines.txt"
    git -C "$wt" commit -qam "add new"
    c="$(git -C "$wt" rev-parse HEAD)"
    # Trunk changes a line beside the new one, then takes the replay (bercail-aywz).
    sed -i 's/^four$/FOUR/' "$WORK/widgets/lines.txt"
    git -C "$WORK/widgets" commit -qam "four, loud"
    git -C "$WORK/widgets" cherry-pick "$c" >/dev/null
    git -C "$WORK/widgets" push -q origin master
    # Only the remote's trunk holds the replay.
    git -C "$WORK/widgets" reset -q --hard HEAD~2`);
  await check(
    'git -C "$wt" cherry origin/master HEAD | grep -qx -- "+ $c" || fail "the setup is not a replay git cherry misses"',
  );
  await check('out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "a replayed commit is refused: $out"');
  await direct(String.raw`assert_has "$out" "1 commits are on master under another id, as the same patch or replayed; they count as landed" \
      "the report says why it counts"`);
  await check('[[ ! -e "$wt" ]] || fail "the worktree is removed"');
});

it("cleanup removes nothing when git cannot list the commits only the worktree holds", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt real
    desk_space alpha
    wt="$WORK/widgets.alpha"
    printf 'x\n' >"$wt/local.txt"
    git -C "$wt" add local.txt
    git -C "$wt" commit -qm "local only"
    real="$(command -v git)"
    printf '#!/bin/sh\nfor a; do [ "$a" = rev-list ] && { echo "fatal: bad object" >&2; exit 128; }; done\nexec %q "$@"\n' "$real" \
      >"$FAKE_BIN/git"
    chmod +x "$FAKE_BIN/git"`);
  await check('if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup went on without the list: $out"; fi');
  await direct(
    'assert_has "$out" "git cannot list the commits only it holds; nothing was removed" "the refusal names the cause"',
  );
  await direct('assert_kept alpha "rev-list failed"');
});

it("cleanup refuses initialized submodules, which git worktree remove would refuse after the desk ended", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt
    desk_space alpha
    wt="$WORK/widgets.alpha"
    git_init "$BATS_TEST_TMPDIR/lib"
    git -C "$wt" -c protocol.file.allow=always submodule add -q "$BATS_TEST_TMPDIR/lib" lib
    git -C "$wt" commit -qm lib
    git -C "$wt" push -q origin alpha`);
  await check(
    'if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "a worktree with a submodule is removed: $out"; fi',
  );
  await direct('assert_has "$out" "initialized submodules" "the refusal names the cause"');
  await direct('assert_kept alpha "submodule"');
});

it("cleanup closes this machine's space, not another machine's on the same path", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`desk_space alpha
    jq --arg f "$WORK/widgets.alpha" '.spaces = [{id: "laptop/sp-9", name: "Alpha_Widgets", folder: $f, machine: "laptop", tabs: []}] + .spaces' \
      "$STATE/herdr.json" >"$STATE/h.tmp" && mv "$STATE/h.tmp" "$STATE/herdr.json"`);
  await check('out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup: $out"');
  await direct(
    String.raw`assert_eq "laptop/sp-9" "$(jq -r '[.spaces[].id] | join(" ")' "$STATE/herdr.json")" "only the local space closes"`,
  );
});

it("cleanup stops before removing when hc cannot list or end a terminal", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct("desk_space alpha");
  await check(String.raw`if out="$(HC_BLANK="get b-alpha --json" "$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then
      fail "cleanup reads a blank answer as a terminal that ended: $out"
    fi`);
  await direct('assert_has "$out" "hc could not read terminal b-alpha; nothing was removed" "a blank read"');
  await direct('assert_kept alpha "a blank read"');
  await direct(String.raw`# The window's Shell, as hc gets it, has no state.
    cp "$STATE/hc.json" "$STATE/hc.keep"
    jq 'map(if .address == "s-sp-alpha" then del(.state) else . end)' "$STATE/hc.keep" >"$STATE/hc.json"`);
  await check(String.raw`if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then
      fail "cleanup reads a terminal with no state as one that ended: $out"
    fi`);
  await direct('assert_has "$out" "hc could not read terminal s-sp-alpha; nothing was removed" "no state"');
  await direct('mv "$STATE/hc.keep" "$STATE/hc.json"');
  await direct('assert_kept alpha "no state"');
  await direct('touch "$STATE/down"');
  await check(
    'if out="$(HC_FAIL="ls --json" "$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "cleanup goes on with neither Herdr nor hc: $out"; fi',
  );
  await direct('assert_has "$out" "neither the Herdr app nor hc answered" "nothing answers"');
  await check(String.raw`if out="$(HC_FAIL="get s-sp-alpha --json" "$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then
      fail "cleanup goes on without the space's Shell: $out"
    fi`);
  await direct('assert_has "$out" "nothing was removed" "a failed read"');
  await direct('rm "$STATE/down"');
  await direct('assert_kept alpha "a failed list"');
  await check(
    'if out="$(HC_FAIL="kill d-alpha" "$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "cleanup goes on past a live desk: $out"; fi',
  );
  await direct('assert_has "$out" "could not end terminal d-alpha" "a failed kill"');
  await check('[[ -d "$WORK/widgets.alpha" ]] || fail "the worktree stays while its desk is live"');
  await check(
    String.raw`if grep -q '^hc kill b-alpha' "$CALLS"; then fail "the builder is not ended while its desk lives"; fi`,
  );
  await check(
    String.raw`jq -e 'any(.spaces[]; .id == "sp-alpha")' "$STATE/herdr.json" >/dev/null || fail "the space stays open"`,
  );
  await direct(String.raw`touch "$STATE/down"
    rm -rf "$ARCHIVE"
    # A space whose only terminal is its kept Shell: hc lists it, then cannot read it.
    jq --arg f "$WORK/widgets.alpha" '[{address: "s-sp-alpha", state: "live", cwd: $f,
        labels: {"herdr.space": "sp-alpha", "bercail.space_name": "Alpha_Widgets"}}]' "$STATE/hc.json" >"$STATE/c.tmp" \
      && mv "$STATE/c.tmp" "$STATE/hc.json"`);
  await check(String.raw`if out="$(HC_FAIL="get s-sp-alpha --json" "$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then
      fail "cleanup takes an unread Shell for no space: $out"
    fi`);
  await direct(
    'assert_has "$out" "could not tell which Herdr space is on $WORK/widgets.alpha: hc could not read terminal s-sp-alpha" "a failed hc get"',
  );
  await check('[[ -d "$WORK/widgets.alpha" ]] || fail "the worktree stays when its Shell cannot be read"');
  await check(String.raw`if out="$(HC_BLANK="get s-sp-alpha --json" "$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then
      fail "cleanup takes a blank read of its Shell for no space: $out"
    fi`);
  await direct('assert_has "$out" "could not tell which Herdr space" "a blank hc get"');
  await check('[[ -d "$WORK/widgets.alpha" ]] || fail "the worktree stays when its Shell reads blank"');
});

it("cleanup with no window refuses when two spaces sit on the worktree", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`desk_space alpha
    touch "$STATE/down"
    jq --arg f "$WORK/widgets.alpha" '. + [{address: "s-other", state: "live", cwd: $f,
        labels: {"herdr.space": "sp-other", "bercail.space_name": "Other"}}]' "$STATE/hc.json" >"$STATE/c.tmp" \
      && mv "$STATE/c.tmp" "$STATE/hc.json"`);
  await check(
    'if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "cleanup picks one of two spaces: $out"; fi',
  );
  await direct('assert_has "$out" "two Herdr spaces sit on it" "the refusal names the cause"');
  await direct('rm "$STATE/down"');
  await direct('assert_kept alpha "two spaces"');
});

it("cleanup refuses evidence it cannot keep: a linked .bercail, an archive inside the worktree, unreadable submodules", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt
    desk_space alpha
    wt="$WORK/widgets.alpha"
    mkdir -p "$WORK/widgets.alpha/.keep"
    printf '.keep/\n' >>"$WORK/widgets/.git/info/exclude"
    ln -s "$wt/.keep" "$HOME/Work/worktree-archives"`);
  await check(
    'if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "an archive inside the worktree is removed with it: $out"; fi',
  );
  await direct('assert_has "$out" "is inside $wt" "archive inside"');
  await direct('rm "$HOME/Work/worktree-archives"');
  await direct('assert_kept alpha "archive inside"');
  await direct(String.raw`mv "$wt/.bercail" "$wt/.keep/evidence"
    ln -s .keep/evidence "$wt/.bercail"
    printf '/.bercail\n' >>"$WORK/widgets/.git/info/exclude"`);
  await check(
    'if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "a linked .bercail is archived as a link: $out"; fi',
  );
  await direct('assert_has "$out" "is a link" "linked .bercail"');
  await direct(String.raw`rm "$wt/.bercail"
    mv "$wt/.keep/evidence" "$wt/.bercail"`);
  await direct('assert_kept alpha "linked .bercail"');
  await direct(String.raw`# A nested repo added as a gitlink, with no .gitmodules entry: git cannot read it.
    git_init "$wt/vendor"
    git -C "$wt" add vendor 2>/dev/null
    git -C "$wt" commit -qm vendor
    git -C "$wt" push -q origin alpha`);
  await check('if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "unreadable submodules are removed: $out"; fi');
  await direct('assert_has "$out" "cannot read its submodules" "unreadable submodules"');
  await direct('assert_kept alpha "unreadable submodules"');
});

it("cleanup refuses a detached commit nothing else holds", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt
    desk_space alpha
    wt="$WORK/widgets.alpha"
    git -C "$wt" switch -q --detach
    git -C "$wt" commit -q --allow-empty -m "detached"`);
  await check('if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "a detached commit is removed: $out"; fi');
  await direct('assert_has "$out" "1 commits are on neither" "the refusal names the commit"');
  await direct('assert_kept alpha "detached"');
});

it("cleanup refuses the main checkout, a folder inside a worktree, a locked worktree, and its own space", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct("desk_space alpha");
  await check(
    'if out="$("$BERCAIL" cleanup "$WORK/widgets" 2>&1)"; then fail "the main checkout is removed: $out"; fi',
  );
  await direct('assert_has "$out" "main checkout" "main"');
  await direct('mkdir "$WORK/widgets.alpha/sub"');
  await check(
    'if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha/sub" 2>&1)"; then fail "a subfolder removes its worktree: $out"; fi',
  );
  await direct('assert_has "$out" "name the worktree itself" "subfolder"');
  await direct('git -C "$WORK/widgets" worktree lock "$WORK/widgets.alpha"');
  await check(
    'if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "a locked worktree is removed: $out"; fi',
  );
  await direct('assert_has "$out" "it is locked" "locked"');
  await direct('git -C "$WORK/widgets" worktree unlock "$WORK/widgets.alpha"');
  await check(
    'if out="$(HC_TERMINAL_ID=d-alpha "$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "a desk removes its own space: $out"; fi',
  );
  await direct('assert_has "$out" "from its own space" "own space"');
  await check(
    'if out="$(HC_TERMINAL_ID=s-sp-alpha "$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "its Shell removes its space: $out"; fi',
  );
  await direct('assert_has "$out" "from its own space" "its window Shell"');
  await direct('touch "$STATE/down"');
  await check(
    'if out="$(HC_TERMINAL_ID=s-sp-alpha "$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "its kept Shell removes its space: $out"; fi',
  );
  await direct('assert_has "$out" "from its own space" "its kept Shell"');
  await direct('rm "$STATE/down"');
  await direct('assert_kept alpha "refused"');
});

it("cleanup with no window closes the space's kept Shell through hc", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`desk_space alpha
    desk_space bravo
    touch "$STATE/down"`);
  await check('out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup: $out"');
  await check('[[ ! -e "$WORK/widgets.alpha" ]] || fail "the worktree is removed"');
  await direct(String.raw`assert_eq "d-alpha b-alpha s-sp-alpha" "$(grep '^hc kill' "$CALLS" | cut -d' ' -f3 | tr '\n' ' ' | sed 's/ $//')" \
      "the desk, its builder, then the space's Shell end"`);
  await direct(
    String.raw`assert_eq "s-sp-bravo d-bravo b-bravo" "$(jq -r '[.[].address] | join(" ")' "$STATE/hc.json")" "bravo's terminals stay"`,
  );
  await direct('assert_has "$out" "closed Herdr space sp-alpha" "the report says the space closed"');
});

it("cleanup --check refuses each worktree cleanup refuses, with the same reason, and changes nothing", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`declare wt
    desk_space alpha
    wt="$WORK/widgets.alpha"`);
  await direct('check_agrees "$WORK/widgets" "the main checkout"');
  await direct(String.raw`printf 'more\n' >>"$wt/alpha.txt"`);
  await direct('check_agrees "$wt" "a changed file"');
  await direct('git -C "$wt" add alpha.txt');
  await direct('check_agrees "$wt" "a staged file"');
  await direct(String.raw`git -C "$wt" reset -q --hard
    printf 'x\n' >"$wt/local.txt"
    git -C "$wt" add local.txt
    git -C "$wt" commit -qm "local only"`);
  await direct('check_agrees "$wt" "an unpushed commit"');
  await direct(String.raw`git -C "$wt" push -q origin alpha
    git -C "$WORK/widgets" worktree lock "$wt"`);
  await direct('check_agrees "$wt" "a locked worktree"');
  await direct('git -C "$WORK/widgets" worktree unlock "$wt"');
  await direct('HC_TERMINAL_ID=d-alpha check_agrees "$wt" "its own space"');
  await direct(String.raw`printf 'not a dir\n' >"$HOME/Work/worktree-archives"`);
  await direct('check_agrees "$wt" "an archive it cannot write"');
  await direct(String.raw`rm "$HOME/Work/worktree-archives"
    mkdir -p "$wt/.keep"
    printf '.keep/\n' >>"$WORK/widgets/.git/info/exclude"
    ln -s "$wt/.keep" "$HOME/Work/worktree-archives"`);
  await direct('check_agrees "$wt" "an archive inside the worktree"');
  await direct('rm "$HOME/Work/worktree-archives"');
  await direct('HC_BLANK="get b-alpha --json" check_agrees "$wt" "a blank read of its builder"');
  await direct('assert_kept alpha "every refusal"');
});

it("cleanup --check passes a worktree cleanup takes, says what it would do, and changes nothing", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare index before
    desk_space alpha
    : >"$CALLS"`);
  await check(
    'out="$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" || fail "--check refuses a landed worktree: $out"',
  );
  await direct('assert_has "$out" "cleanup would retire $WORK/widgets.alpha" "it names the worktree"');
  await direct('assert_has "$out" "end d-alpha b-alpha" "it names the terminals it would end"');
  await direct('assert_has "$out" "close Herdr space sp-alpha" "it names the space it would close"');
  await direct('assert_kept alpha "--check"');
  await check(
    String.raw`if grep -q 'space.close\|^hc kill\|^hc rm' "$CALLS"; then fail "--check ends or closes nothing"; fi`,
  );
  await check('[[ ! -e "$XDG_STATE_HOME/bercail/shep" ]] || fail "--check makes no question ledger"');
  await direct(String.raw`# Shep's inbox, and no ledger yet.
    mkdir -p "$XDG_STATE_HOME/bercail/shep/inbox"`);
  await check(
    '"$BERCAIL" cleanup --check "$WORK/widgets.alpha" >/dev/null 2>&1 || fail "--check refuses with no ledger"',
  );
  await check(
    '[[ ! -e "$XDG_STATE_HOME/bercail/shep/questions.lock" ]] || fail "--check makes no lock beside the inbox"',
  );
  await direct(String.raw`# A file touched since the index was written: git status would refresh the index.
    touch -d '+1 hour' "$WORK/widgets.alpha/alpha.txt"
    index="$(git -C "$WORK/widgets.alpha" rev-parse --path-format=absolute --git-path index)"
    before="$(stat -c '%Y %s' "$index") $(sha256sum <"$index")"`);
  await check(
    '"$BERCAIL" cleanup --check "$WORK/widgets.alpha" >/dev/null 2>&1 || fail "--check refuses a touched file"',
  );
  await direct(
    String.raw`assert_eq "$before" "$(stat -c '%Y %s' "$index") $(sha256sum <"$index")" "--check leaves the index as it was"`,
  );
  await check(
    'out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup refuses what --check passed: $out"',
  );
  await check('[[ ! -e "$WORK/widgets.alpha" ]] || fail "cleanup takes it"');
});

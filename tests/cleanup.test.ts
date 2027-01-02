// bercail cleanup <worktree> against a real git repo with a bare remote, a fake
// Herdr app and a fake hc: what it archives, removes, ends and closes, and what
// it refuses. The cases are the G3 entries in the mistakes ledger.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, type TestContext, vi } from "vite-plus/test";
import { json, ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture(ctx: TestContext) {
  const { dir, bin, env, need, source } = shellChild();
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  need(ctx, "git", "jq", "node");
  // As in test_helper's need_node, replace the stub with a wrapper, not a symlink.
  function needNode() {
    writeFileSync(join(bin, "node"), `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`);
  }
  needNode();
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
  // setsid children escape the case's process group. Read the pid files even if
  // the case shell died, before shellChild removes the folder.
  onTestFinished(() => {
    execFileSync("bash", ["-ec", 'source "$BATS_TEST_DIRNAME/cleanup.bash"; teardown'], {
      cwd: dir,
      env,
      stdio: ["ignore", "inherit", "inherit"],
    });
  });
  async function check(body: string) {
    expect(await predicate(body)).toBe(true);
  }
  return { direct, check, localOut, predicate, needNode };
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
  await check('grep -Eq "branch bravo stays: .*not proven on master" <<<"$out" || fail "remote only: $out"');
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
  await direct('assert_eq 700 "$(stat -c %a "$dest")" "the new folder is private"');
  await direct('assert_has "$out" "archived .bercail/ to $dest/.bercail" "the report names the copy"');
});

for (const mode of ["real", "--check"]) {
  it(`cleanup ${mode} rejects a link swapped before preparation without archiving either checkout`, async (ctx) => {
    const { direct } = await fixture(ctx);
    await direct(
      String.raw`desk_space alpha
        desk_space bravo
        export WORK
        ln -s "$WORK/widgets.alpha" "$STATE/target"
        mv "$FAKE_BIN/node" "$FAKE_BIN/real-node"
        cat >"$FAKE_BIN/node" <<'SH'
#!/bin/sh -e
case "$*" in
  *"cleanup run "*)
    ln -sfn "$WORK/widgets.bravo" "$STATE/target"
    rc=0
    real-node "$@" || rc=$?
    ln -sfn "$WORK/widgets.alpha" "$STATE/target"
    exit "$rc" ;;
esac
exec real-node "$@"
SH
        chmod +x "$FAKE_BIN/node"
        rc=0
        [[ "$1" != real ]] || shift
        out="$("$BERCAIL" cleanup "$@" "$STATE/target" 2>&1)" || rc=$?
        assert_eq 2 "$rc" "$out"
        assert_kept alpha swap
        assert_kept bravo swap
        [[ ! -s "$CALLS" ]] || fail "looked at the wrong checkout"
        assert_eq "error: cleanup's target did not finish; nothing was removed" "$out" refusal`,
      mode,
    );
  });
}

for (const how of ["persistent", "restored during cp"]) {
  it(`cleanup rejects a checkout redirected during the first look (${how})`, async (ctx) => {
    const { direct } = await fixture(ctx);
    await direct(String.raw`desk_space alpha
      desk_space bravo
      export WORK REAL_CP="$(command -v cp)" RESTORE=${how === "persistent" ? 0 : 1}
      ln -s "$WORK/widgets.alpha" "$STATE/target"
      sed -i '2i if [[ "$1" == status && ! -e "$WORK/aside" ]]; then\
        git -C "$WORK/widgets" worktree move "$WORK/widgets.alpha" "$WORK/aside" && ln -s "$WORK/widgets.bravo" "$WORK/widgets.alpha"\
      fi' "$HERDR_APP_BIN"
      cat >"$FAKE_BIN/cp" <<'SH'
#!/bin/sh -e
"$REAL_CP" "$@"
if [ "$RESTORE" = 1 ]; then
  unlink "$WORK/widgets.alpha"
  git -C "$WORK/widgets" worktree move "$WORK/aside" "$WORK/widgets.alpha"
fi
SH
      chmod +x "$FAKE_BIN/cp"
      rc=0
      out="$("$BERCAIL" cleanup "$STATE/target" 2>&1)" || rc=$?
      assert_eq 2 "$rc" "$out"
      assert_kept bravo "${how}"
      [[ "$STATE/target" -ef "$WORK/widgets.bravo" ]] || fail "expected redirect"
      assert_eq '# alpha' "$(<"$WORK/aside/.bercail/description.md")" source
      assert_eq '# bravo' "$(<"$STATE/target/.bercail/description.md")" redirect`);
  });
}

it("cleanup needs a real archive, and the path it was given to still name the checkout after the copy", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`desk_space alpha
    export REAL_CP="$(command -v cp)"
    cat >"$FAKE_BIN/cp" <<'SH'
#!/bin/sh
case "$FAULT" in
  absent) exit 0 ;;
  link) exec ln -s "$2" "$3/.bercail" ;;
  retargeted) ln -sfn "$STATE" "$STATE/target" ;;
esac
exec "$REAL_CP" "$@"
SH
    chmod +x "$FAKE_BIN/cp"
    ln -s "$WORK/widgets.alpha" "$STATE/target"
    for fault in absent link retargeted; do
      rc=0 step=archive
      FAULT="$fault" "$BERCAIL" cleanup "$STATE/target" >"$STATE/out" 2>"$STATE/err" || rc=$?
      assert_eq 2 "$rc" "$fault: $(<"$STATE/err")"
      [[ ! -s "$STATE/out" ]] || fail "$fault: continued"
      if [[ "$fault" == retargeted ]]; then
        step=prepare
        [[ "$STATE/target" -ef "$STATE" && -f "$(find "$ARCHIVE" -name description.md)" ]] || fail "lost the copy"
      fi
      assert_eq "error: cleanup's $step did not finish; nothing was removed" "$(<"$STATE/err")" "$fault"
      mv "$ARCHIVE" "$STATE/saved-$fault"
      assert_kept alpha "$fault"
    done`);
});

it("cleanup ends no terminal if the checkout moves during the copy", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`desk_space alpha
    export WORK REAL_CP="$(command -v cp)"
    cat >"$FAKE_BIN/cp" <<'SH'
#!/bin/sh -e
"$REAL_CP" "$@"
git -C "$WORK/widgets" worktree move "$WORK/widgets.alpha" "$WORK/aside"
SH
    chmod +x "$FAKE_BIN/cp"
    rc=0
    out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || rc=$?
    [[ -f "$WORK/aside/.bercail/description.md" && -f "$(find "$ARCHIVE" -name description.md)" ]] || fail "expected move and copy"
    if grep -q '^hc kill\|space.close' "$CALLS"; then fail "acted on the missing checkout: $out"; fi
    assert_eq 2 "$rc" "$out"
    assert_eq "error: cleanup's prepare did not finish; nothing was removed" "$out" refusal`);
});

for (const how of [
  "a link in its logical path",
  "CDPATH",
  "a link to the caller's folder",
  "a relative CDPATH from a folder whose link moved",
]) {
  it(`cleanup repeats the caller's cd after the copy, which ${how} can lead elsewhere`, async (ctx) => {
    const { direct } = await fixture(ctx);
    await direct(
      String.raw`desk_space alpha
        desk_space bravo
        export REAL_CP="$(command -v cp)" LINK="$STATE/logical/target" TO="$WORK/widgets.bravo"
        mkdir -p "$STATE/logical" "$STATE/physical/deep" "$STATE/other/deep"
        ln -s "$WORK/widgets.alpha" "$STATE/physical/target"
        path=../target
        case "$1" in
          CDPATH)
            cd "$STATE/physical"
            path=target
            export CDPATH="$STATE/logical:" ;;
          *folder)
            ln -s "$WORK/widgets.bravo" "$STATE/other/target"
            ln -s "$STATE/physical" "$STATE/view"
            LINK="$STATE/view" TO="$STATE/other"
            cd -L "$STATE/view/deep" ;;
          *moved)
            # The caller's own folder finds bravo through alt. The one its name leads to has no alt.
            mkdir "$STATE/other/next"
            ln -s "$WORK/widgets.bravo" "$STATE/other/next/target"
            ln -s "$WORK/widgets.alpha" "$STATE/other/target"
            ln -s "$STATE/view/next" "$STATE/physical/alt"
            ln -s "$STATE/physical" "$STATE/view"
            LINK="$STATE/view" TO="$STATE/other"
            cd -L "$STATE/view"
            path=target
            export CDPATH=alt: ;;
          *)
            ln -s "$STATE/physical/deep" "$STATE/logical/deep"
            ln -s "$WORK/widgets.alpha" "$LINK"
            cd -L "$STATE/logical/deep" ;;
        esac
        cat >"$FAKE_BIN/cp" <<'SH'
#!/bin/sh -e
"$REAL_CP" "$@"
ln -sfn "$TO" "$LINK"
SH
        chmod +x "$FAKE_BIN/cp"
        "$BERCAIL" cleanup --check "$path" >/dev/null || fail "refused before the redirect"
        rc=0
        out="$("$BERCAIL" cleanup "$path" 2>&1)" || rc=$?
        [[ "$path" -ef "$WORK/widgets.alpha" && -f "$(find "$ARCHIVE" -name description.md)" ]] || fail "expected a copy: $out"
        assert_eq 2 "$rc" "$out"
        assert_eq "error: cleanup's prepare did not finish; nothing was removed" "$out" refusal
        mv "$ARCHIVE" "$STATE/saved"
        assert_kept alpha redirect
        assert_kept bravo redirect`,
      how,
    );
  });
}

for (const how of ["moved away", "replaced by a link"]) {
  it(`cleanup ends no terminal if the copy is ${how} before removal starts`, async (ctx) => {
    const { direct } = await fixture(ctx);
    await direct(
      String.raw`desk_space alpha
        export ARCHIVE HOW="$1" REAL_BASH="$(command -v bash)" REAL_CP="$(command -v cp)"
        cat >"$FAKE_BIN/cp" <<'SH'
#!/bin/sh -e
"$REAL_CP" "$@"
touch "$STATE/copied"
SH
        # Cleanup next starts Bash to repeat the caller's cd, once it has checked the copy.
        cat >"$FAKE_BIN/bash" <<'SH'
#!/bin/sh -e
if [ -e "$STATE/copied" ] && [ ! -e "$STATE/taken" ]; then
  copy="$(echo "$ARCHIVE"/*/.bercail)"
  mv "$copy" "$STATE/taken"
  [ "$HOW" = "moved away" ] || ln -s "$STATE/taken" "$copy"
fi
exec "$REAL_BASH" "$@"
SH
        chmod +x "$FAKE_BIN/cp" "$FAKE_BIN/bash"
        rc=0
        out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || rc=$?
        [[ -f "$STATE/taken/description.md" ]] || fail "the copy was not taken: $out"
        assert_eq 2 "$rc" "$out"
        assert_eq "error: cleanup's prepare did not finish; nothing was removed" "$out" refusal
        mv "$ARCHIVE" "$STATE/saved"
        assert_kept alpha "$1"`,
      how,
    );
  });
}

it("cleanup takes an absolute path from a folder that is gone", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`desk_space alpha
    mkdir "$STATE/gone"
    cd "$STATE/gone"
    rmdir "$STATE/gone"
    out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "$out"
    [[ ! -e "$WORK/widgets.alpha" ]] || fail "the worktree stays: $out"`);
});

it("cleanup refuses a logical archive parent inside the checkout even when the physical copy would be outside", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`desk_space alpha
    wt="$WORK/widgets.alpha"
    home="$STATE/route/../home"
    archive=Work/worktree-archives/widgets
    physical="$STATE/physical/home/$archive"
    mkdir -p "$STATE/physical/nested" "$physical" "$STATE/home/Work/worktree-archives"
    ln -s "$STATE/physical/nested" "$STATE/route"
    ln -s "$wt" "$STATE/home/$archive"
    printf '#!/bin/bash\ntouch "$STATE/copied"\nexec %q "$@"\n' "$(command -v cp)" >"$FAKE_BIN/cp"
    chmod +x "$FAKE_BIN/cp"
    unchanged() {
      assert_kept alpha "$1"
      [[ ! -e "$STATE/copied" && -z "$(ls -A "$physical")" ]] || fail "$1: copied evidence"
    }
    out="$(HOME="$home" "$BERCAIL" cleanup --check "$wt" 2>&1)" || fail "$out"
    assert_has "$out" "cleanup would retire $wt: archive its .bercail/" preview
    unchanged preview
    rc=0
    out="$(HOME="$home" "$BERCAIL" cleanup "$wt" 2>&1)" || rc=$?
    assert_eq 1 "$rc" "$out"
    assert_eq "error: the archive dir $home/$archive is inside $wt; nothing was removed" "$out" refusal
    unchanged refusal
    unlink "$STATE/home/$archive"
    out="$(HOME="$home" "$BERCAIL" cleanup "$wt" 2>&1)" || fail "$out"
    [[ ! -d "$wt" && -f "$(find "$physical" -name description.md)" ]] || fail "missing logical parent: $out"`);
});

it("cleanup keeps the checkout when the physical archive parent matches after stripping final LFs", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`desk_space alpha
    wt="$WORK/widgets.alpha"
    refused() {
      local sibling="$1" rc=0
      mkdir -p "$sibling" "$WORK/worktree-archives"
      ln -s "$sibling" "$ARCHIVE"
      "$BERCAIL" cleanup --check "$wt"
      out="$("$BERCAIL" cleanup "$wt" 2>&1)" || rc=$?
      assert_eq 1 "$rc" "$out"
      assert_has "$out" "the archive dir $ARCHIVE is inside $wt; nothing was removed" "archive refusal"
      rmdir "$sibling"
      unlink "$ARCHIVE"
      assert_kept alpha "ambiguous parent"
    }
    refused "$wt"$'\n\n'`);
});

it("cleanup archive rechecks the physical parent and removes only its own failed copy", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`desk_space alpha
    wt="$WORK/widgets.alpha"
    dest="$ARCHIVE/20261229T000000Z-alpha"
    rc=0
    out="$("$BERCAIL" cleanup archive -- "$wt" 2>&1)" || rc=$?
    assert_eq 2 "$rc" "$out"
    assert_has "$out" 'usage: bercail cleanup' "private operation"
    printf '#!/bin/sh\nexit 1\n' >"$FAKE_BIN/date"
    chmod +x "$FAKE_BIN/date"
    rc=0
    out="$("$BERCAIL" cleanup "$wt" 2>&1)" || rc=$?
    assert_eq 2 "$rc" "$out"
    assert_has "$out" "cleanup's archive did not finish; nothing was removed" "no stamp"
    assert_kept alpha "no stamp"
    refused() {
      local rc=0
      out="$("$BERCAIL" cleanup "$wt" 2>&1)" || rc=$?
      assert_eq 1 "$rc" "$out"
      assert_has "$out" "$1; nothing was removed" refusal
    }
    # Swap in the link after preflight, to a checkout ending in LF.
    (
      wt="$wt"$'\n'
      git -C "$WORK/widgets" worktree add -q --detach "$wt" master
      mkdir -p "$wt/.bercail" "$WORK/worktree-archives"
      printf '#!/bin/bash\nln -s %q %q\necho 20261229T000000Z\n' "$wt" "$ARCHIVE" >"$FAKE_BIN/date"
      refused "the archive dir $ARCHIVE is inside $wt"
      [[ ! -e "$dest" ]] || fail "copied inside the checkout"
      unlink "$ARCHIVE"
    )
    printf '#!/bin/sh\necho 20261229T000000Z\n' >"$FAKE_BIN/date"
    mkdir -p "$dest"
    echo keep >"$dest/earlier"
    refused "could not make the archive dir $dest"
    assert_eq keep "$(<"$dest/earlier")" collision
    printf '#!/bin/sh\necho 20261229T000001Z\n' >"$FAKE_BIN/date"
    dest="$ARCHIVE/20261229T000001Z-alpha"
    cat >"$FAKE_BIN/cp" <<'SH'
#!/bin/sh
mkdir "$3/.bercail"
echo 'partial copy' >&2
exit 1
SH
    chmod +x "$FAKE_BIN/cp"
    refused "could not copy $wt/.bercail to $dest"
    assert_has "$out" 'partial copy' diagnostic
    [[ ! -e "$dest" ]] || fail "partial copy left"
    assert_eq keep "$(<"$ARCHIVE/20261229T000000Z-alpha/earlier")" "other copies stay"
    mv "$ARCHIVE" "$STATE/earlier"
    assert_kept alpha "copy failures"`);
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

it("cleanup records a detached checkout without a branch under the literal XDG path", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`wt="$WORK/widgets.detached"
    git -C "$WORK/widgets" worktree add -q --detach "$wt"
    mkdir -p "$HOME/real/state/inner"
    ln -s "$HOME/real/state/inner" "$HOME/link"
    export XDG_STATE_HOME="$HOME/link/.."`);
  await check('out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "$out"');
  await check(String.raw`jq -se --arg p "$wt" --arg r "$WORK/widgets" \
    'length == 1 and (.[0] | del(.at) == {v:1,path:$p,repo:$r,branch:""})' \
    "$HOME/real/state/bercail/retired.jsonl" >/dev/null || fail "no branch or gone flag: $out"`);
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

async function goneHandoff(ctx: TestContext) {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt="$WORK/widgets.alpha" repo="$WORK/widgets" handoffs="$XDG_STATE_HOME/bercail/handoffs.jsonl"
    git -C "$repo" worktree add -q -b alpha "$wt"
    mkdir -p "$(dirname "$handoffs")"
    jq -nc --arg p "$wt" --arg r "$repo" '{at:"2026-11-20T10:00:00Z",path:$p,branch:"alpha",issue:"w-1",desk:"d-alpha",repo:$r}' >"$handoffs"
    mv "$wt" "$WORK/aside"`);
  async function refuses(status: number) {
    await direct(String.raw`declare rc=0
      out="$("$BERCAIL" cleanup --gone "$wt" 2>&1)" || rc=$?`);
    await check(
      '[[ ! -e "$XDG_STATE_HOME/bercail/retired.jsonl" ]] || fail "--gone recorded a retirement (exit $rc): $out"',
    );
    await direct(`assert_eq ${status} "$rc" "cleanup --gone: $out"`);
  }
  return { check, direct, refuses };
}

it("cleanup --gone sent TERM as it removes the empty folder still records the retirement", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`wt="$WORK/widgets.gone"
    mkdir -p "$wt" "$XDG_STATE_HOME/bercail"
    jq -nc --arg path "$wt" --arg repo "$WORK/widgets" '{$path, $repo, branch: "gone"}' >"$XDG_STATE_HOME/bercail/handoffs.jsonl"
    # As kill(1) on the pid the caller started, once the folder is gone.
    printf '#!/bin/bash\n%q "$@" && kill -TERM "$(<"$STATE/pid")" && sleep 0.5\n' "$(command -v rmdir)" >"$FAKE_BIN/rmdir"
    chmod +x "$FAKE_BIN/rmdir"
    rc=0
    out="$(bash -c 'echo $$ >"$STATE/pid"; exec "$@"' _ "$BERCAIL" cleanup --gone "$wt" 2>&1)" || rc=$?
    assert_eq 143 "$rc" "$out"
    [[ ! -e "$wt" ]] || fail "the folder stays: $out"
    jq -e --arg p "$wt" '.path == $p and .gone' "$XDG_STATE_HOME/bercail/retired.jsonl" >/dev/null || fail "not recorded: $out"`);
});

it("cleanup --gone refuses a recorded repo ending in a newline before rmdir", async (ctx) => {
  const { check, direct, refuses } = await goneHandoff(ctx);
  await direct(String.raw`git -C "$repo" worktree prune
    mkdir "$wt"
    mv "$repo" "$repo"$'\n'
    jq -nc --arg p "$wt" --arg r "$repo"$'\n' '{path:$p,repo:$r}' >"$handoffs"`);
  await refuses(2);
  await check('[[ -d "$wt" ]] || fail "the empty folder stays"');
});

it("cleanup --gone recognizes a live checkout ending in a newline", async (ctx) => {
  const { direct, refuses } = await goneHandoff(ctx);
  await direct(String.raw`wt="$WORK/live"$'\n'
    git -C "$repo" worktree add -q --detach "$wt"`);
  await refuses(1);
  await direct('[[ "$out" == *"$wt is still there; bercail cleanup $wt retires it"* ]] || fail "$out"');
});

it("cleanup --gone keeps an empty folder when git cannot list the recorded repo's worktrees", async (ctx) => {
  const { check, direct, refuses } = await goneHandoff(ctx);
  await direct(String.raw`git -C "$repo" worktree prune
    mv "$repo" "$WORK/moved"
    mkdir "$wt"`);
  await refuses(2);
  await check('[[ -d "$wt" ]] || fail "the empty folder stays"');
});

it("cleanup --gone does not accept an enclosing repo's list in place of the recorded repo's", async (ctx) => {
  const { direct, refuses } = await goneHandoff(ctx);
  await direct(String.raw`mv "$repo" "$WORK/moved"
    mkdir "$repo"
    git init -q "$WORK"`);
  await refuses(2);
});

it("cleanup --gone stops when git silently omits a worktree with a missing backlink", async (ctx) => {
  const { check, direct, refuses } = await goneHandoff(ctx);
  await direct(String.raw`mv "$repo/.git/worktrees/widgets.alpha/gitdir" "$WORK/gitdir"
    mkdir "$wt"
    listing="$(git -C "$repo" worktree list --porcelain)"`);
  await check('[[ "$listing" != *"worktree $wt"* ]] || fail "git still lists $wt: $listing"');
  await refuses(2);
  await check('[[ -d "$wt" ]] || fail "the empty folder stays"');
});

for (const [damage, value] of Object.entries({ empty: "", truncated: "$wt/.gi" })) {
  it(`cleanup --gone stops when a gitdir backlink is ${damage}`, async (ctx) => {
    const { check, direct, refuses } = await goneHandoff(ctx);
    await direct(String.raw`printf '%s\n' "${value}" >"$repo/.git/worktrees/widgets.alpha/gitdir"
      mkdir "$wt"`);
    await refuses(2);
    await check('[[ -d "$wt" ]] || fail "the empty folder stays"');
  });
}

it("cleanup --gone stops when the worktree metadata directory is a dangling link", async (ctx) => {
  const { check, direct, refuses } = await goneHandoff(ctx);
  await direct(String.raw`mv "$repo/.git/worktrees" "$WORK/saved"
    ln -s missing "$repo/.git/worktrees"
    mkdir "$wt"`);
  await refuses(2);
  await check('[[ -d "$wt" ]] || fail "the empty folder stays"');
});

it("cleanup --gone refuses a dangling link at the checkout path and leaves it in place", async (ctx) => {
  const { direct, refuses } = await goneHandoff(ctx);
  await direct(String.raw`git -C "$repo" worktree prune
    ln -s missing "$wt"`);
  await refuses(1);
  await direct('assert_eq missing "$(readlink "$wt")" "the dangling link stays"');
});

it("cleanup --gone appends each time using the last exact handoff, even with an empty XDG setting", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct(String.raw`export XDG_STATE_HOME=""
    dir="$HOME/.local/state/bercail"
    wt="$WORK/widgets.été #1"
    mkdir -p "$dir"
    printf '\xef\xbb\xbf' >"$dir/handoffs.jsonl"
    jq -nc --arg p "$wt" '{path:$p,repo:"/missing"}, {path:$p,branch:"été\n\n"}, {path:($p+".other")}, {ok:false}' >>"$dir/handoffs.jsonl"`);
  await direct('for i in 1 2; do "$BERCAIL" cleanup --gone "$wt" >"$STATE/out" || exit 1; done');
  await check(String.raw`jq -se --arg p "$wt" 'length == 2 and all(.[];
    (del(.at) == {v:1,path:$p,repo:"",branch:"été",gone:true}) and (.at | fromdateiso8601 > 0))' \
    "$dir/retired.jsonl" >/dev/null || fail "both records belong to the last matching handoff"`);
});

it("cleanup --gone never removes the UTF-8 replacement of a misread legacy path", async (ctx) => {
  const { check, direct, refuses } = await goneHandoff(ctx);
  await direct(String.raw`other="$WORK/"$'\xef\xbf\xbd'
    wt="$WORK/"$'\xff'
    mkdir "$other"
    jq -nc --arg p "$other" '{path:$p}' >"$handoffs"`);
  await refuses(2);
  await check('[[ -d "$other" ]] || fail "the other folder stays"');
});

// jq holds the object and its key on the stack while it reads each value.
const deepRow = (n: number) => `{"other":${"[".repeat(n)}"["${"]".repeat(n)},"other":0}`;

it("cleanup --gone accepts a later handoff at jq's depth limit", async (ctx) => {
  const { check, direct } = await goneHandoff(ctx);
  await direct(String.raw`git -C "$repo" worktree prune
    printf '%s\n' '${deepRow(9998)}' >>"$handoffs"`);
  await check('out="$("$BERCAIL" cleanup --gone "$wt" 2>&1)" || fail "$out"');
});

for (const [problem, line] of Object.entries({
  truncated: '{"path":',
  "past jq's depth limit": deepRow(9999),
  "prefixed by a BOM": '\uFEFF{"path":"/other"}',
})) {
  it(`cleanup --gone stops before rmdir if a later handoff is ${problem}`, async (ctx) => {
    const { check, direct, refuses } = await goneHandoff(ctx);
    await direct(String.raw`git -C "$repo" worktree prune
      mkdir "$wt"
      printf '%s' '${line}' >>"$handoffs"`);
    await refuses(5);
    await check('[[ -d "$wt" ]] || fail "the empty folder stays"');
  });
}

it("cleanup --gone fails after rmdir if the retirement cannot be appended", async (ctx) => {
  const { direct, check } = await goneHandoff(ctx);
  await direct(String.raw`git -C "$repo" worktree prune
    mkdir "$wt" "$XDG_STATE_HOME/bercail/retired.jsonl"
    rc=0
    "$BERCAIL" cleanup --gone "$wt" >"$STATE/out" 2>"$STATE/err" || rc=$?
    assert_eq 1 "$rc" "failed append"
    assert_has "$(<"$STATE/err")" "could not record $wt in retired.jsonl" "error"`);
  await check('[[ ! -e "$wt" && ! -s "$STATE/out" ]] || fail "rmdir succeeded but retirement did not"');
});

for (const [spelling, via] of Object.entries({ "a literal path": "$parent", "a link": "$WORK/parent" })) {
  it(`cleanup --gone refuses a parent ending in a newline through ${spelling}`, async (ctx) => {
    const { check, direct, refuses } = await goneHandoff(ctx);
    await direct(String.raw`parent="$WORK/parent"$'\n'
      mkdir -p "$parent/empty"
      ln -s "$parent" "$WORK/parent"
      wt="${via}/empty"
      jq -nc --arg p "$wt" '{path:$p}' >"$handoffs"`);
    await refuses(1);
    await check('[[ -d "$parent/empty" ]] || fail "the empty folder stays"');
  });
}

// Intervene at the last possible moment, after the parent check and before the system rmdir.
async function atRmdir(ctx: TestContext, action: string) {
  const test = await goneHandoff(ctx);
  await test.direct(String.raw`git -C "$repo" worktree prune
    mkdir "$wt"
    export wt WORK REAL_RMDIR="$(command -v rmdir)"
    cat >"$FAKE_BIN/rmdir" <<'SH'
#!/usr/bin/env bash
set -eu
${action}
exec "$REAL_RMDIR" "$@"
SH
    chmod +x "$FAKE_BIN/rmdir"`);
  return test;
}

it("cleanup --gone leaves a late writer's file and does not retire the folder", async (ctx) => {
  const { check, refuses } = await atRmdir(ctx, 'echo late >"$wt/.late"');
  await refuses(1);
  await check('[[ $(<"$wt/.late") == late ]] || fail "late file was lost"');
});

it("cleanup --gone removes only the original empty folder when a link replaces its parent", async (ctx) => {
  const { check } = await atRmdir(
    ctx,
    `mv "$WORK" "$WORK.old"
    mkdir -p "$WORK.new/widgets.alpha"
    ln -s "$WORK.new" "$WORK"`,
  );
  await check('out="$("$BERCAIL" cleanup --gone "$wt" 2>&1)" || fail "$out"');
  await check('[[ ! -e "$WORK.old/widgets.alpha" && -d "$wt" ]] || fail "rmdir followed the new link"');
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
    git -C "$WORK/widgets" merge -q --no-edit alpha
    tip="$(git -C "$wt" rev-parse HEAD)"`);
  await check('out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "a commit on trunk is refused: $out"');
  await check('[[ ! -e "$wt" ]] || fail "the worktree is removed"');
  await direct(String.raw`assert_eq "" "$(git -C "$WORK/widgets" branch --list alpha)" "merged branch deleted"
    assert_has "$out" "deleted branch alpha at $tip" "the commit to restore"`);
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
  await direct(String.raw`git -C "$wt" reset -q --hard HEAD~1
    for mode in '' --check; do
      rc=0
      HC_TERMINAL_ID=d-alpha "$BERCAIL" cleanup $mode "$wt" >"$STATE/out" 2>"$STATE/err" || rc=$?
      assert_eq 1 "$rc" "own desk"
      assert_eq "→ 1 commits are on master under another id, as the same patch or replayed; they count as landed" "$(<"$STATE/out")" "notice before refusal"
      assert_has "$(<"$STATE/err")" "from its own space (d-alpha)" "later error"
      assert_kept alpha "own desk"
    done`);
  await check('out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "a landed patch is refused: $out"');
  await direct(String.raw`assert_has "$out" "1 commits are on master under another id, as the same patch or replayed; they count as landed" \
      "the report says why it counts"`);
  await check('[[ ! -e "$wt" ]] || fail "the worktree is removed"');
  // The tip landed, but desk_space's first commit is still only on origin/alpha.
  await check('git -C "$WORK/widgets" show-ref --verify --quiet refs/heads/alpha || fail "partly landed branch lost"');
  await check('grep -Eq "branch alpha stays: .*not proven on master" <<<"$out" || fail "partly landed: $out"');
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
  await direct(String.raw`assert_eq "" "$(git -C "$WORK/widgets" branch --list alpha)" "replayed branch deleted"
    assert_has "$out" "deleted branch alpha at $c" "the original commit, not its replay"`);
});

it("cleanup keeps a branch when git cherry ignores a difference inside a string", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare repo="$WORK/widgets" wt="$WORK/widgets.alpha"
    git -C "$repo" worktree add -q -b alpha "$wt"
    echo 'word = "a b"' >"$repo/file.txt"
    echo 'word = "a  b"' >"$wt/file.txt"
    git -C "$repo" commit -qam word
    git -C "$wt" commit -qam word
    tip="$(git -C "$wt" rev-parse HEAD)"
    assert_eq "- $tip" "$(git -C "$repo" cherry master alpha)" "cherry ignores the extra space"`);
  await check('out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "cleanup: $out"');
  await direct(String.raw`assert_eq "$tip" "$(git -C "$repo" rev-parse refs/heads/alpha)" "branch kept"
    assert_has "$out" "branch alpha stays: not proven on master" reason`);
});

for (const when of ["before", "after"]) {
  it(`parallel cleanups retire both branches when a worktree vanishes ${when} ref deletion`, async (ctx) => {
    const { direct } = await fixture(ctx);
    await direct(
      String.raw`export repo="$WORK/widgets" real="$(command -v git)" when="$1"
      for b in alpha bravo; do git -C "$repo" worktree add -qb "$b" "$repo.$b"; done
      cat >"$FAKE_BIN/git" <<'SH'
#!/bin/bash -e
wait_for() {
  until [[ -e "$STATE/$1" ]]; do
    if (( SECONDS > 30 )); then echo "timeout waiting for $1" >&2; exit 1; fi
    sleep .01
  done
}
# Remove bravo between alpha's real Git listing and its count of worktree directories.
if [[ "$*" == *"worktree remove $repo.bravo" ]]; then
  touch "$STATE/ready"
  wait_for listed
  "$real" "$@"
  touch "$STATE/gone"
  exit
elif [[ "$*" == *"worktree remove $repo.alpha" ]]; then
  wait_for ready
elif [[ "$who" == alpha && "$*" == *"worktree list --porcelain -z" && ! -e "$repo.alpha" && ! -e "$STATE/listed" ]]; then
  if [[ "$when" == before ]] || ! "$real" -C "$repo" show-ref --verify --quiet refs/heads/alpha; then
    "$real" "$@" >"$STATE/listed.tmp"
    mv "$STATE/listed.tmp" "$STATE/listed"
    wait_for gone
    exec cat "$STATE/listed"
  fi
fi
exec "$real" "$@"
SH
      chmod +x "$FAKE_BIN/git"
      who=bravo "$BERCAIL" cleanup "$repo.bravo" & pid=$!
      who=alpha "$BERCAIL" cleanup "$repo.alpha"
      wait "$pid"
      [[ -s "$STATE/listed" && ! -e "$repo.alpha" && ! -e "$repo.bravo" ]]
      assert_eq '' "$(git -C "$repo" branch --list alpha bravo)" 'both branches deleted'`,
      when,
    );
  });
}

const spec = join(import.meta.dirname, "statechart/cleanup");
const graph = json(join(spec, "graph.json"));
it("cleanup replays the current ownership model", () => {
  for (const key of ["spec", "config"]) {
    const hash = createHash("sha256")
      .update(readFileSync(join(spec, graph[key])))
      .digest("hex");
    expect(hash, "run tests/statechart/cleanup/check.sh").toBe(graph[`${key}_sha256`]);
  }
});

// Each read state has one prefix of unclear answers. Replay it through each possible
// decision, letting the other side of the deletion see a free branch on its first read.
for (const [from, action, to] of graph.steps) {
  const { phase, retries } = graph.states[from].vars;
  const next = graph.states[to].vars;
  if (action === "Ended" || next.retries) continue;
  it(`cleanup ownership: ${phase}, ${retries} retries, then ${action}`, async (ctx) => {
    const { direct } = await fixture(ctx);
    await direct(
      String.raw`export repo="$WORK/widgets" real="$(command -v git)" phase=$1 retries=$2 action=$3
      git -C "$repo" worktree add -qb alpha "$repo.alpha"
      tip="$(git -C "$repo" rev-parse alpha)"
      : >"$STATE/deletes"
      : >"$STATE/reads"
      cat >"$FAKE_BIN/git" <<'SH'
#!/bin/bash -e
if [[ "$*" == *'update-ref --no-deref --stdin' ]]; then
  echo delete >>"$STATE/deletes"
elif [[ "$*" == *'worktree list --porcelain -z' && ! -e "$repo.alpha" ]]; then
  side=Before
  if [[ -s "$STATE/deletes" ]]; then side=After; fi
  if [[ "$side" == "$phase" ]]; then
    echo read >>"$STATE/reads"
    if [[ "$action" == Unclear ]] || (( $(wc -l <"$STATE/reads") <= retries )); then exit 128; fi
    if [[ "$action" == Occupied ]]; then
      "$real" -C "$repo" worktree add -q --detach "$repo.other"
      "$real" -C "$repo.other" symbolic-ref HEAD refs/heads/alpha
    fi
  fi
fi
exec "$real" "$@"
SH
      chmod +x "$FAKE_BIN/git"
      "$BERCAIL" cleanup "$repo.alpha"
      assert_eq "$((retries + 1))" "$(wc -l <"$STATE/reads")" reads
      assert_eq "$4" "$(wc -l <"$STATE/deletes")" deletions
      if [[ $5 == After || $5 == Deleted ]]; then tip=''; fi
      assert_eq "$tip" "$(git -C "$repo" branch --list alpha --format='%(objectname)')" "$5"`,
      phase,
      String(retries),
      action,
      String(next.deletes),
      next.phase,
    );
  });
}

for (const reason of [
  "trunk",
  "checked out elsewhere",
  "checked out during",
  "checked out during rebase",
  "moved",
  "trunk moved",
  "not proven on master",
  "cannot read git worktrees",
  "cannot read the trunk",
]) {
  it(`cleanup keeps the merged branch when git reports '${reason}' after removal`, async (ctx) => {
    const { check, direct } = await fixture(ctx);
    await direct(
      String.raw`export TEST_REPO="$WORK/widgets" wt="$WORK/widgets.retire" reason="$1" real="$(command -v git)"
        branch=alpha
        case "$reason" in
          trunk) branch=master; git -C "$TEST_REPO" switch -q --detach ;;
          'checked out elsewhere') git -C "$TEST_REPO" switch -q -c alpha ;;
          'trunk moved') git -C "$TEST_REPO" commit --allow-empty -qm landed; git -C "$TEST_REPO" branch alpha ;;
          *) git -C "$TEST_REPO" branch alpha ;;
        esac
        if [[ "$reason" == 'cannot read the trunk' ]]; then
          git -C "$TEST_REPO" remote set-head origin -d
          git -C "$TEST_REPO" config init.defaultBranch custom
        fi
        git -C "$TEST_REPO" worktree add -q --force "$wt" "$branch"
        if [[ "$reason" == 'not proven on master' ]]; then
          git -C "$wt" commit --allow-empty -qm unique
          git -C "$TEST_REPO" commit --allow-empty -qm unrelated
          git -C "$TEST_REPO" replace --graft master alpha
        fi
        old="$(git -C "$wt" rev-parse HEAD)"
        new="$(git -C "$TEST_REPO" commit-tree -p "$old" -m concurrent 'HEAD^{tree}')"
        export old new
        cat >"$FAKE_BIN/git" <<'SH'
#!/usr/bin/env bash
if [[ ! -e "$wt" ]]; then
  if [[ "$*" == *"update-ref --no-deref --stdin" ]]; then
    case "$reason" in
      'trunk moved') "$real" -C "$TEST_REPO" update-ref refs/heads/master "$old^" "$old" || exit 1 ;;
      moved) "$real" -C "$TEST_REPO" update-ref refs/heads/alpha "$new" "$old" || exit 1 ;;
      'checked out during'*)
        "$real" -C "$TEST_REPO" worktree add -q "$wt-new" alpha || exit 1
        if [[ "$reason" == *rebase ]]; then
          GIT_SEQUENCE_EDITOR=: "$real" -C "$wt-new" rebase -i --root --exec false || :
        fi ;;
    esac
  elif [[ "$reason" == 'cannot read git worktrees' && "$*" == *"worktree list --porcelain -z" ]]; then
    exit 128
  elif [[ "$reason" == 'cannot read the trunk' && "$*" == *symbolic-ref* ]]; then
    echo nonsense >"$TEST_REPO/.git/refs/heads/custom" || exit 1
  fi
fi
exec "$real" "$@"
SH
        chmod +x "$FAKE_BIN/git"`,
      reason,
    );
    await check('out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "cleanup: $out"');
    await check('[[ ! -e "$wt" ]] || fail "the worktree is removed"');
    await direct(String.raw`if [[ "$reason" == moved ]]; then expected="$new"; else expected="$old"; fi
      assert_eq "$expected" "$(git -C "$TEST_REPO" rev-parse "refs/heads/$branch")" "branch kept"
      if [[ "$reason" == *rebase ]]; then git -C "$wt-new" rebase --continue; fi`);
    await check('grep -Eq "branch $branch stays: .*${reason% rebase}" <<<"$out" || fail "missing reason: $out"');
  });
}

it("the local backlog previews every branch and requires an external restore file before deletion", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`declare repo="$WORK/widgets" backup="$WORK/restore" tip
    desk_space alpha
    git -C "$repo" commit -q --allow-empty -m landed
    git -C "$repo" branch landed master
    tip="$(git -C "$repo" rev-parse landed)"
    git -C "$repo" worktree add -q -b paused "$WORK/paused"
    GIT_SEQUENCE_EDITOR=: git -C "$WORK/paused" rebase -i --exec false HEAD^ || :
    assert_eq refs/heads/paused "$(cat "$(git -C "$WORK/paused" rev-parse --absolute-git-dir)/rebase-merge/head-name")" paused
    git -C "$repo" branch remote-only alpha
    backlog() { node "$ROOT/src/main.ts" cleanup branches "$@" -- "$repo"; }`);
  await check('out="$(backlog 2>&1)" || fail "preview: $out"');
  await direct(String.raw`assert_eq 5 "$(wc -l <<<"$out")" "one line per branch"
    assert_has "$out" "branch paused stays:" rebase
    assert_has "$out" "would delete branch landed at $tip" preview
    assert_has "$out" "branch master stays: it is the trunk" trunk
    assert_has "$out" "branch remote-only stays: not proven on master" unmerged
    assert_has "$out" "branch alpha stays:" active`);
  await direct('git clone -q --bare -b landed "$repo" "$WORK/bare"');
  await check('! node "$ROOT/src/main.ts" cleanup branches --apply "$backup" -- "$WORK/bare" && [[ ! -e "$backup" ]]');
  await direct('assert_eq "$tip" "$(git -C "$WORK/bare" rev-parse HEAD)" "bare HEAD kept"');
  await direct('mv -f "$WORK/widgets.alpha" "$WORK/moved"');
  await check('! backlog --apply "$WORK/moved/backup" && [[ ! -e "$WORK/moved/backup" ]]');
  await direct('git init -q "$WORK/widgets.alpha"');
  await check('! backlog --apply "$WORK/moved/backup" && [[ ! -e "$WORK/moved/backup" ]]');
  await direct('mv -f "$WORK/widgets.alpha" "$WORK/unrelated"; ln -s "$WORK/moved" "$WORK/widgets.alpha"');
  await check('! backlog --apply "$WORK/widgets.alpha/backup" && [[ ! -e "$WORK/moved/backup" ]]');
  await check('git -C "$repo" show-ref --verify --quiet refs/heads/landed || fail "removed before backup"');
  await check('out="$(backlog --apply "$backup" 2>&1)" || fail "backlog: $out"');
  await direct(String.raw`assert_has "$(<"$backup")" "landed $tip" restore
    assert_eq "" "$(git -C "$repo" branch --list landed)" removed
    assert_eq "alpha master paused remote-only" "$(git -C "$repo" branch --format='%(refname:short)' | sort | paste -sd' ')" kept`);
});

it("the backlog refuses a restore file in either half of a repository with a separate git directory", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`git clone -q --separate-git-dir="$WORK/meta" "$WORK/widgets" "$WORK/separate"
    git -C "$WORK/separate" worktree add -q -b linked "$WORK/linked"
    backlog() { node "$ROOT/src/main.ts" cleanup branches --apply "$WORK/$1/list" -- "$WORK/$2"; }`);
  await check('! backlog meta separate && [[ ! -e "$WORK/meta/list" ]]');
  await check('! backlog separate separate && [[ ! -e "$WORK/separate/list" ]]');
  await check('! backlog separate linked && [[ ! -e "$WORK/separate/list" ]]');
  await direct(String.raw`mv -f "$(git -C "$WORK/linked" rev-parse --absolute-git-dir)/gitdir" "$WORK/saved"
    out="$(node "$ROOT/src/main.ts" cleanup branches -- "$WORK/separate")"
    assert_has "$out" "branch linked stays: cannot read git worktrees" reason`);
  await check('! backlog linked separate && [[ ! -e "$WORK/linked/list" ]]');
});

it("cleanup removes nothing when git cannot answer one of its checks", async (ctx) => {
  const { direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt real
    desk_space alpha
    wt="$WORK/widgets.alpha"
    printf 'x\n' >"$wt/local.txt"
    git -C "$wt" add local.txt
    git -C "$wt" commit -qm "local only"
    real="$(command -v git)"
    printf '#!/bin/sh\nfor a; do [ "$a" = "$NO_GIT" ] && { echo "fatal: no $a" >&2; exit 128; }; done\nexec %q "$@"\n' "$real" \
      >"$FAKE_BIN/git"
    chmod +x "$FAKE_BIN/git"
    # refuses SUBCOMMAND STATUS WHY COMMAND...: cleanup with that git subcommand failing.
    refuses() {
      local rc=0 git="$1" status="$2" why="$3"
      shift 3
      out="$(NO_GIT="$git" "$@" "$wt" 2>&1)" || rc=$?
      assert_eq "$status" "$rc" "cleanup with no git $git: $out"
      assert_has "$out" "fatal: no $git" "git's own error"
      assert_has "$out" "$why" "the refusal names the cause"
      assert_kept alpha "git $git failed"
    }`);
  await direct(
    'refuses rev-list 1 "git cannot list the commits only it holds; nothing was removed" "$BERCAIL" cleanup',
  );
  await direct('refuses cherry 1 "git cherry refs/heads/master HEAD failed; nothing was removed" "$BERCAIL" cleanup');
  await direct('refuses patch-id 1 "git cannot read the patches on master; nothing was removed" "$BERCAIL" cleanup');
  await direct('git -C "$wt" push -q origin alpha');
  await direct('refuses status 128 "" "$BERCAIL" cleanup');
  await direct("refuses status 128 '' routine_check");
  await direct("refuses --git-common-dir 128 '' routine_check");
});

for (const fault of ["failed", "truncated", "malformed", "headless", "newline"]) {
  it(`cleanup explains a ${fault} worktree list to the CLI and the routine`, async (ctx) => {
    const { direct } = await fixture(ctx);
    await direct(
      String.raw`desk_space alpha
        wt="$WORK/widgets.alpha"
        export LIST="$1" real="$(command -v git)"
        cat >"$FAKE_BIN/git" <<'SH'
#!/usr/bin/env bash
if [[ "$*" == *"worktree list --porcelain -z" ]]; then
  case "$LIST" in
    failed) echo 'fatal: cannot list' >&2; exit 128 ;;
    truncated) "$real" "$@" | head -c -1 ;;
    malformed) "$real" "$@"; printf 'broken\0\0' ;;
    headless) "$real" "$@" | sed -z '/^HEAD /d' ;;
    newline) "$real" "$@" | sed '1s/widgets/widgets\nother/' ;;
  esac
  exit
fi
exec "$real" "$@"
SH
        chmod +x "$FAKE_BIN/git"
        for mode in --check routine ''; do
          rc=0
          if [[ "$mode" == routine ]]; then
            routine_check "$wt" >"$STATE/out" 2>"$STATE/err" || rc=$?
          else
            "$BERCAIL" cleanup $mode "$wt" >"$STATE/out" 2>"$STATE/err" || rc=$?
          fi
          err="$(<"$STATE/err")"
          if [[ "$LIST" == newline ]]; then
            assert_eq "$([[ "$mode" == routine ]] && echo 3 || echo 1)" "$rc" "$mode: $err"
            assert_has "$err" "main checkout's path contains a newline" "$mode"
          else
            assert_eq 2 "$rc" "$mode: $err"
            assert_has "$err" "error: git cannot list the worktrees" "$mode"
            [[ "$LIST" != failed ]] || assert_has "$err" 'fatal: cannot list' "$mode"
          fi
          [[ ! -s "$STATE/out" ]] || fail "$mode: unexpected preview"
          assert_kept alpha "$mode $LIST"
        done`,
      fault,
    );
  });
}

it("cleanup rejects malformed Git target data before copying evidence", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`desk_space alpha
    export real="$(command -v git)"
    cat >"$FAKE_BIN/git" <<'SH'
#!/bin/sh
case "$FAULT:$*" in
  branch:*'branch --show-current') printf 'a\nb\n' ;;
  tip:*'rev-parse --verify HEAD') echo short ;;
  common:*'--git-common-dir') echo / ;;
  *) exec "$real" "$@" ;;
esac
SH
    chmod +x "$FAKE_BIN/git"
    for fault in branch tip common; do
      rc=0
      out="$(FAULT="$fault" "$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || rc=$?
      assert_eq 2 "$rc" "$fault: $out"
      assert_kept alpha "$fault"
    done`);
});

for (const fault of [
  "bad space ID",
  "empty address",
  "control in address",
  "NUL in label",
  "unsafe start",
  "unsafe pid",
  "CDPATH clash",
]) {
  it(`cleanup rejects ${fault} before copying evidence`, async (ctx) => {
    const { direct } = await fixture(ctx);
    await direct(
      String.raw`desk_space alpha
        cd "$WORK"
        step=prepare
        case "$1" in
          'bad space ID')
            jq '.spaces[0] |= (.id = "bad id" | .tabs = [])' "$STATE/herdr.json" >"$STATE/bad"
            sed -i 's:cat "$st":cat "$STATE/bad":' "$HERDR_APP_BIN" ;;
          'empty address') set_term '' '{}' ;;
          'control in address') set_term $'bad\177id' '{}' ;;
          'NUL in label') set_term b-alpha '{labels:{"bercail.role":"bad\u0000role"}}' ;;
          'unsafe start') set_term b-alpha '{created_ms:1e21}' ;;
          'unsafe pid') set_term b-alpha '{pid:1e21}' ;;
          'CDPATH clash')
            mkdir "$STATE/widgets.alpha"
            export CDPATH="$STATE"
            step=target ;;
        esac
        rc=0
        out="$("$BERCAIL" cleanup widgets.alpha 2>&1)" || rc=$?
        assert_eq 2 "$rc" "$out"
        assert_kept alpha "$1"
        assert_eq "error: cleanup's $step did not finish; nothing was removed" "$out" refusal`,
      fault,
    );
  });
}

it("cleanup refuses real removal when its invoking Bash has nocasematch on", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`desk_space alpha
    wt="$WORK/widgets.alpha"
    mkdir -p "$WORK/WIDGETS.ALPHA" "$WORK/worktree-archives"
    printf 'shopt -s nocasematch\nshopt() { return 1; }\n' >"$STATE/startup"
    for option in BASHOPTS=nocasematch BASH_ENV="$STATE/startup"; do
      ln -s "$WORK/WIDGETS.ALPHA" "$ARCHIVE"
      out="$(env "$option" "$BERCAIL" cleanup --check "$wt" 2>&1)" || fail "$out"
      assert_has "$out" "cleanup would retire $wt" preview
      rc=0
      out="$(env "$option" "$BERCAIL" cleanup "$wt" 2>&1)" || rc=$?
      assert_eq 1 "$rc" "$out"
      assert_has "$out" "nocasematch" refusal
      [[ -z "$(ls -A "$ARCHIVE")" ]] || fail "copied before refusing"
      unlink "$ARCHIVE"
      assert_kept alpha "$option"
    done`);
});

it("cleanup exits 2, and says what it ended and what stays, when a later look or its stop cannot read", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  await direct(
    String.raw`stops() {
      local rc=0
      out="$("$BERCAIL" cleanup "$WORK/widgets.$1" 2>&1)" || rc=$?
      assert_eq 2 "$rc" "$1: $out"
      assert_has "$out" "$2" "$1"
      set_term "s-sp-$1" '{pid: 7}'
    }
    stays="the worktree and its space stay, and .bercail/ is archived in $ARCHIVE/"
    unread='map(if .address == "s-sp-NAME" then .pid = null else . end)'
    for name in alpha bravo charlie delta; do desk_space "$name"; done
    echo "\${unread/NAME/alpha}" >"$STATE/on-kill-d-alpha"
    stops alpha "cleanup stopped: hc could not read terminal s-sp-alpha; it ended d-alpha; $stays"
    echo "\${unread/NAME/bravo}" >"$STATE/on-kill-b-bravo"
    stops bravo "cleanup stopped: hc could not read terminal s-sp-bravo; it ended d-bravo b-bravo; $stays"
    # The second status call of a run is the focus read once the worktree is gone.
    rm -f "$STATE/statuses"
    echo "\${unread/NAME/charlie}" >"$STATE/on-status-2"
    stops charlie "removed worktree $WORK/widgets.charlie, but did not close Herdr space sp-charlie: hc could not read terminal s-sp-charlie; close it by hand"
    rm "$STATE/on-status-2"
    if grep -q space.close "$CALLS"; then fail "closed a space"; fi
    [[ -d "$WORK/widgets.alpha" && -d "$WORK/widgets.bravo" && ! -e "$WORK/widgets.charlie" ]] || fail "wrong worktrees"`.replaceAll(
      "\\${",
      "${",
    ),
  );
  if (!(await predicate('[[ "$(id -u)" != 0 ]]'))) return;
  await direct(String.raw`chmod 000 "$BERCAIL_PROC_DIR"
    stops delta "cleanup stopped: its last look, and its stop of what runs in $WORK/widgets.delta, did not finish; it ended d-delta b-delta; $stays"
    chmod 700 "$BERCAIL_PROC_DIR"
    [[ -d "$WORK/widgets.delta" ]] || fail "removed with its processes unread"`);
});

for (const stream of ["stdout", "stderr"]) {
  it(`cleanup finishes retirement when the ${stream} pipe closes during worktree removal`, async (ctx) => {
    const { direct } = await fixture(ctx);
    await direct(String.raw`desk_space alpha
      wt="$WORK/widgets.alpha"
      git -C "$WORK/widgets" merge -q --ff-only alpha
      export REAL_GIT="$(command -v git)"
      cat >"$FAKE_BIN/git" <<'SH'
#!/bin/bash -e
if [[ " $* " == *" worktree remove "* ]]; then
  : >"$STATE/removing"
  until [[ -e "$STATE/closed" ]]; do (( SECONDS < 30 )); sleep 0.01; done
fi
exec "$REAL_GIT" "$@"
SH
      chmod +x "$FAKE_BIN/git"
      sed -i '/"do space.close")/a\    echo closing >&2' "$HERDR_APP_BIN"
      set -o pipefail
      rc=0
      "$BERCAIL" cleanup "$wt" ${stream === "stderr" ? '2>&1 >"$STATE/out"' : ""} | bash -ec '
        until [[ -e "$STATE/removing" ]]; do (( SECONDS < 30 )); sleep 0.01; done
        exec 0<&-
        : >"$STATE/closed"
      ' || rc=$?
      [[ -e "$STATE/closed" && ! -e "$wt" ]] || fail "removal cut short (exit $rc)"
      jq -se --arg p "$wt" --arg r "$WORK/widgets" 'map(del(.at)) == [{v:1,path:$p,repo:$r,branch:"alpha"}]' \
        "$XDG_STATE_HOME/bercail/retired.jsonl" >/dev/null || fail "not recorded (exit $rc)"
      if git -C "$WORK/widgets" show-ref --verify --quiet refs/heads/alpha; then fail "landed branch stays"; fi
      jq -e '.spaces == []' "$STATE/herdr.json" >/dev/null || fail "space stays open (exit $rc)"
      [[ $rc == 0 || $rc == 141 ]] || fail "unexpected exit $rc"`);
  });
}

for (const [signal, code] of [
  ["TERM", 143],
  ["INT", 130],
]) {
  it(`cleanup sent ${signal} as git removes the worktree still records the retirement, and leaves the space`, async (ctx) => {
    const { direct } = await fixture(ctx);
    await direct(
      String.raw`desk_space alpha
        wt="$WORK/widgets.alpha"
        # As kill(1) on the pid the caller started: git itself gets no signal, and no
        # shell in between may take it.
        printf '#!/bin/bash\n[[ " $* " != *" worktree remove "* ]] || { kill -%s "$(<"$STATE/pid")"; sleep 0.5; }\nexec %q "$@"\n' "$1" "$(command -v git)" >"$FAKE_BIN/git"
        chmod +x "$FAKE_BIN/git"
        rc=0
        out="$(bash -c 'echo $$ >"$STATE/pid"; exec "$@"' _ "$BERCAIL" cleanup "$wt" 2>&1)" || rc=$?
        assert_eq "$2" "$rc" "$out"
        [[ ! -e "$wt" ]] || fail "removal cut short: $out"
        jq -e --arg p "$wt" '.path == $p' "$XDG_STATE_HOME/bercail/retired.jsonl" >/dev/null || fail "not recorded: $out"
        if grep -q space.close "$CALLS"; then fail "went on after $1"; fi`,
      `${signal}`,
      `${code}`,
    );
  });
}

it("cleanup --check reports an unread check when only its git is interrupted, and a removal exits 130", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`desk_space alpha
    printf '#!/bin/bash\n[[ " $* " != *" $INTERRUPTED"* ]] || kill -INT "$$"\nexec %q "$@"\n' "$(command -v git)" >"$FAKE_BIN/git"
    chmod +x "$FAKE_BIN/git"
    for INTERRUPTED in --show-toplevel --git-common-dir; do
      export INTERRUPTED
      rc=0
      out="$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" || rc=$?
      assert_eq 2 "$rc" "$INTERRUPTED: $out"
      assert_eq "error: cleanup's prepare did not finish; nothing was removed" "$out" "$INTERRUPTED"
      rc=0
      out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || rc=$?
      assert_eq 130 "$rc" "$INTERRUPTED: $out"
      assert_kept alpha "$INTERRUPTED"
    done`);
});

it("cleanup sent TERM as it copies the evidence finishes the copy, then stops", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`desk_space alpha
    # As kill(1) on the pid the caller started, with the copy begun under its final name.
    printf '#!/bin/bash\nmkdir "$3/.bercail" && kill -TERM "$(<"$STATE/pid")" && sleep 0.5\nexec %q "$@"\n' "$(command -v cp)" >"$FAKE_BIN/cp"
    chmod +x "$FAKE_BIN/cp"
    rc=0
    out="$(bash -c 'echo $$ >"$STATE/pid"; exec "$@"' _ "$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || rc=$?
    assert_eq 143 "$rc" "$out"
    diff -r "$WORK/widgets.alpha/.bercail" "$(echo "$ARCHIVE"/*/.bercail)" || fail "left a partial copy: $out"
    mv "$ARCHIVE" "$STATE/saved"
    assert_kept alpha TERM`);
});

it("cleanup reports a changed space label containing a tab as a refusal, not a failed read", async (ctx) => {
  const { direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare rc=0
    desk_space alpha
    printf '%s\n' 'map(if .address == "b-alpha" then .labels["bercail.space"] = "sp-alpha\tother" else . end)' >"$STATE/on-kill-d-alpha"
    out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || rc=$?
    assert_eq 1 "$rc" "the terminal changed: $out"
    assert_has "$out" $'terminal b-alpha has another parent or space now (parent none, space sp-alpha\tother)' "the reason"`);
});

it("cleanup --check prints process names by byte in C and by character in UTF-8, unless the kernel cut one short", async (ctx) => {
  const { direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt="$WORK/widgets.alpha" proc="$BERCAIL_PROC_DIR/123456"
    desk_space alpha
    mkdir "$proc"
    ln -s "$wt" "$proc/cwd"
    printf '123456 (test) S 1 1 1 %s42 0\n' "$(printf '0 %.0s' {1..15})" >"$proc/stat"
    printf 'café\n' >"$proc/comm"
    out="$(LC_ALL=C "$BERCAIL" cleanup --check "$wt")"
    assert_has "$out" "process 123456 (caf??)" "C"
    out="$(LC_ALL=C.UTF-8 "$BERCAIL" cleanup --check "$wt")"
    assert_has "$out" "process 123456 (café)" "UTF-8"
    printf 'aaaaaaaaaaaaa\342\202\n' >"$proc/comm"
    out="$(LC_ALL=C.UTF-8 "$BERCAIL" cleanup --check "$wt")"
    assert_has "$out" "process 123456 (aaaaaaaaaaaaa??)" "cut name"`);
});

it("cleanup refuses a path that is not UTF-8, and does not check the folder it would be read as", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt="$WORK/widgets.a"$'\351' repo="$WORK/r"$'\351'
    # Its path as Node reads it names a clean worktree. This one's commit is nowhere else.
    git -C "$WORK/widgets" worktree add -q --detach "$wt"
    git -C "$wt" commit -q --allow-empty -m "only here"
    git -C "$WORK/widgets" worktree add -q --detach "$WORK/widgets.clean"
    git -C "$WORK/widgets" worktree move "$WORK/widgets.clean" "$WORK/widgets.a"$'\357\277\275'`);
  await check('if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "its commit is lost: $out"; fi');
  await direct(`assert_has "$out" "its path or its repo's is not UTF-8" "the refusal names the cause"`);
  await check('[[ -d "$wt" ]] || fail "the worktree is removed"');
  await direct(String.raw`desk_space alpha
    # The archive is a file, under a HOME that is not UTF-8.
    mkdir -p "$WORK/h"$'\351'/Work
    : >"$WORK/h"$'\351'/Work/worktree-archives`);
  await check(
    `if out="$(HOME="$WORK/h"$'\\351' "$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)"; then fail "its archive is not checked: $out"; fi`,
  );
  await direct('assert_has "$out" "worktree-archives/widgets is not UTF-8" "the refusal names the archive"');
  await direct(String.raw`# Its lock is in a repo whose path is not UTF-8.
    git -C "$WORK/widgets" worktree lock "$WORK/widgets.alpha"
    mv "$WORK/widgets" "$repo"
    git -C "$repo" worktree repair "$WORK/widgets.alpha" 2>/dev/null`);
  await check(
    'if out="$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)"; then fail "its lock is missed: $out"; fi',
  );
  await direct(`assert_has "$out" "its path or its repo's is not UTF-8" "the refusal names the cause"`);
});

it("cleanup preserves Unicode spaces in the branch name in both modes", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`branch=$'a\343\200\200b'
    wt="$WORK/widgets.topic"
    git -C "$WORK/widgets" worktree add -q -b "$branch" "$wt"
    tip="$(git -C "$wt" rev-parse HEAD)"
    out="$(routine_check "$wt")" || fail "preview: $out"
    assert_has "$out" "would delete branch $branch at $tip" "preview"
    out="$("$BERCAIL" cleanup "$wt")" || fail "cleanup: $out"
    assert_has "$out" "deleted branch $branch at $tip" "removal"`);
});

it("cleanup never prepares a sibling in place of a checkout ending in a newline", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`desk_space alpha
    wt="$WORK/widgets.alpha"$'\n'
    git -C "$WORK/widgets" worktree add -q --detach "$wt"
    printf 'keep\n' >"$wt/local"
    check_agrees "$wt" "a dirty sibling ending in LF"
    assert_kept alpha "the clean sibling"`);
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

it("cleanup closes this machine's space and ends its terminals, not another machine's on the same path", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`desk_space alpha
    jq --arg f "$WORK/widgets.alpha" '.spaces = [{id: "laptop/sp-9", name: "Alpha_Widgets", folder: $f, machine: "laptop", tabs: []}] + .spaces' \
      "$STATE/herdr.json" >"$STATE/h.tmp" && mv "$STATE/h.tmp" "$STATE/herdr.json"
    set_term laptop/d9 '{labels: {"bercail.space": "sp-alpha"}}'`);
  await check('out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup: $out"');
  await direct(
    String.raw`assert_eq "laptop/sp-9" "$(jq -r '[.spaces[].id] | join(" ")' "$STATE/herdr.json")" "only the local space closes"`,
  );
  await check('if grep -q "^hc kill laptop/" "$CALLS"; then fail "it ends a terminal on another machine"; fi');
});

it("cleanup takes a pane with no terminal, a mod's, in the worktree's space or another", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`desk_space alpha
    desk_space bravo
    jq '.spaces |= map(.tabs[0].terminals += [{pane: "p9", terminal: null, mod: "files"}])' "$STATE/herdr.json" \
      >"$STATE/h.tmp" && mv "$STATE/h.tmp" "$STATE/herdr.json"`);
  await check('out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup: $out"');
  await direct(
    String.raw`assert_eq "sp-bravo" "$(jq -r '[.spaces[].id] | join(" ")' "$STATE/herdr.json")" "only alpha's space closes"`,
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

for (const mode of ["--check", ""]) {
  it(`cleanup ignores a missing or broken layout and preserves focus (${mode || "real"})`, async (ctx) => {
    const { direct } = await fixture(ctx);
    await direct(
      String.raw`desk_space missing
        desk_space broken
        printf 'touch "$STATE/sourced"\nreturn 1\n' >"$STATE/broken"
        echo '{"space":"other"}' >"$STATE/other"
        sed -i '/"status ")/a\    if grep -q space.close "$CALLS"; then cat "$STATE/other"; exit; fi' "$HERDR_APP_BIN"
        for name in missing broken; do
          : >"$CALLS"
          wt="$WORK/widgets.$name"
          out="$(BERCAIL_HERDR_LAYOUT="$STATE/$name" "$BERCAIL" cleanup $1 "$wt" 2>&1)" || fail "$out"
          [[ ! -e "$STATE/sourced" ]] || fail "sourced broken layout"
          if [[ -n "$1" ]]; then
            assert_has "$out" "cleanup would retire $wt" preview
            assert_kept "$name" preview
          else
            [[ ! -e "$wt" ]] || fail "$out"
            grep -qx 'herdr-app do space.select --id sp-main' "$CALLS" || fail "focus not restored"
          fi
          unset HC_BIN HERDR_APP_BIN
        done`,
      mode,
    );
  });

  it(`cleanup refuses the main checkout with a separate Git directory (${mode || "real"})`, async (ctx) => {
    const { direct } = await fixture(ctx);
    await direct(
      String.raw`wt="$WORK/widgets"
        git -C "$wt" init -q --separate-git-dir "$WORK/meta"
        mkdir "$wt/.bercail"
        tip="$(git -C "$wt" rev-parse HEAD)"
        rc=0
        "$BERCAIL" cleanup $1 "$wt" >"$STATE/out" 2>"$STATE/err" || rc=$?
        assert_eq 1 "$rc" "cleanup: $(<"$STATE/err")"
        assert_eq "error: refusing to clean up $wt: it is the repo's main checkout" "$(<"$STATE/err")" refusal
        assert_eq "$tip" "$(git -C "$wt" rev-parse HEAD)" "checkout stays"
        [[ ! -s "$STATE/out" && ! -s "$CALLS" ]] || fail "unexpected preview or Herdr call"
        [[ -d "$wt/.bercail" && ! -e "$WORK/worktree-archives" && ! -e "$XDG_STATE_HOME/bercail/retired.jsonl" ]] || fail "archived or retired"`,
      mode,
    );
  });

  it(`cleanup refuses a linked checkout omitted from a successful list (${mode || "real"})`, async (ctx) => {
    const { direct } = await fixture(ctx);
    await direct(
      String.raw`desk_space alpha
        wt="$WORK/widgets.alpha"
        backlink="$(git -C "$wt" rev-parse --absolute-git-dir)/gitdir"
        mv "$backlink" "$STATE/saved"
        listing="$(git -C "$wt" worktree list --porcelain)"
        [[ "$listing" != *"worktree $wt"* ]] || fail "git still lists $wt: $listing"
        rc=0
        "$BERCAIL" cleanup $1 "$wt" >"$STATE/out" 2>"$STATE/err" || rc=$?
        assert_eq 2 "$rc" "cleanup: $(<"$STATE/err")"
        assert_eq "error: git cannot list the worktrees of $wt; nothing was removed" "$(<"$STATE/err")" refusal
        [[ ! -s "$STATE/out" && ! -s "$CALLS" ]] || fail "unexpected preview or Herdr call"
        mv "$STATE/saved" "$backlink"
        assert_kept alpha "omitted worktree"`,
      mode,
    );
  });

  it(`cleanup refuses its own desk even when Bash startup unexports the caller (${mode || "real"})`, async (ctx) => {
    const { direct } = await fixture(ctx);
    await direct(
      String.raw`desk_space alpha
        wt="$WORK/widgets.alpha"
        printf 'export -n HC_TERMINAL_ID\n' >"$STATE/startup"
        sed -i '1s:/bin/sh:/bin/bash:' "$FAKE_BIN/node"
        rc=0
        out="$(BASH_ENV="$STATE/startup" HC_TERMINAL_ID=d-alpha "$BERCAIL" cleanup $1 "$wt" 2>&1)" || rc=$?
        assert_eq 1 "$rc" "$out"
        assert_eq "error: refusing to clean up $wt from its own space (d-alpha); run it from Shep or another shell" "$out" refusal
        assert_kept alpha "own desk"`,
      mode,
    );
  });

  it(`cleanup uses the invoking HOME, caller and question ledger, not the layout (${mode || "real"})`, async (ctx) => {
    const { direct } = await fixture(ctx);
    await direct(
      String.raw`desk_space alpha
        wt="$WORK/widgets.alpha"
        alt="$STATE/alternate"
        assert_eq Q1@1 "$(XDG_STATE_HOME="$alt" card "$wt" plan)" "alternate ledger"
        ledger="$alt/bercail/shep/questions.json"
        cp "$ledger" "$STATE/before"
        export BERCAIL_HERDR_LAYOUT="$STATE/layout"
        printf 'source %q\nexport XDG_STATE_HOME=%q HC_TERMINAL_ID=outside\n' "$ROOT/config/worktrunk/herdr-layout.sh" "$XDG_STATE_HOME" >"$STATE/layout"
        rc=0
        XDG_STATE_HOME="$alt" "$BERCAIL" cleanup $1 "$wt" >"$STATE/out" 2>"$STATE/err" || rc=$?
        assert_eq 1 "$rc" "cleanup: $(<"$STATE/out") $(<"$STATE/err")"
        assert_has "$(<"$STATE/err")" "refusing to clean up $wt: Shep's question Q1@1 (planning) still waits on it" "refusal"
        [[ ! -s "$STATE/out" ]] || fail "unexpected preview or action"
        cmp "$STATE/before" "$ledger" || fail "question changed"
        assert_kept alpha "default state"
        XDG_STATE_HOME="$alt" assert_kept alpha "alternate state"
        for self in d-alpha s-sp-alpha; do
          rc=0
          out="$(HC_TERMINAL_ID="$self" "$BERCAIL" cleanup $1 "$wt" 2>&1)" || rc=$?
          assert_eq 1 "$rc" "$out"
          assert_eq "error: refusing to clean up $wt from its own space ($self); run it from Shep or another shell" "$out" refusal
          assert_kept alpha "$self"
        done
        for home in relative '' "$STATE/raw"$'\351'; do
          rc=0
          out="$(HOME="$home" "$BERCAIL" cleanup $1 "$wt" 2>&1)" || rc=$?
          case "$home" in
            /*) assert_eq 1 "$rc" "$out"; assert_has "$out" 'is not UTF-8' archive ;;
            *) assert_eq 2 "$rc" "$out"; assert_has "$out" 'absolute HOME' refusal ;;
          esac
          assert_kept alpha "HOME $home"
        done
        printf 'touch "$STATE/sourced"\nexport XDG_STATE_HOME=%q HC_TERMINAL_ID=d-alpha HOME=%q\n' "$alt" "$STATE/other" >"$STATE/layout"
        out="$("$BERCAIL" cleanup $1 "$wt" 2>&1)" || fail "$out"
        [[ ! -e "$STATE/sourced" && ! -e "$STATE/other" ]] || fail "used the layout"
        if [[ -n "$1" ]]; then
          assert_has "$out" "cleanup would retire $wt" preview
          assert_kept alpha preview
        else
          [[ ! -d "$wt" && -f "$(find "$ARCHIVE" -name description.md)" ]] || fail "archive under HOME: $out"
        fi`,
      mode,
    );
  });
}

it("cleanup --check refuses each worktree cleanup refuses, with the same reason, and changes nothing", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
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
  await direct('check_agrees "$wt" "an archive that is a file"');
  await direct(String.raw`rm "$HOME/Work/worktree-archives"
    mkdir -m 500 "$HOME/Work/worktree-archives"`);
  if (await predicate('[[ "$(id -u)" != 0 ]]')) await direct('check_agrees "$wt" "an archive it cannot write"');
  await direct(String.raw`rmdir "$HOME/Work/worktree-archives"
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
    git -C "$WORK/widgets" merge -q --ff-only alpha
    : >"$CALLS"`);
  await check(
    'out="$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" || fail "--check refuses a landed worktree: $out"',
  );
  await direct('assert_has "$out" "cleanup would retire $WORK/widgets.alpha" "it names the worktree"');
  await direct('assert_has "$out" "end d-alpha b-alpha" "it names the terminals it would end"');
  await direct('assert_has "$out" "close Herdr space sp-alpha" "it names the space it would close"');
  await direct('assert_has "$out" "delete branch alpha" "preview the merged branch deletion"');
  await check('git -C "$WORK/widgets" show-ref --verify --quiet refs/heads/alpha || fail "--check deleted alpha"');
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

it("cleanup stops a dev server still writing in the worktree, which no terminal holds, and what the window's shell runs, names them but not their argv, and spares the shell and another space's desk", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt writer deaf odd beside shell job foreign leaf mine left
    desk_space alpha
    desk_space bravo
    wt="$WORK/widgets.alpha"
    printf '.vite/\n' >>"$WORK/widgets/.git/info/exclude"
    export BERCAIL_PROC_DIR=/proc
    # Its argv holds a token, and a newline that would make a line of its own.
    writer="$(in_worktree "$wt" timeout 30 bash -c 'w=$PWD; while :; do mkdir -p "$w/.vite/deps" && : >"$w/.vite/deps/x"; sleep 0.05; done' \
      dev "tok-s3cr3t"$'\n'"1 1 init")"
    # One deaf to TERM gets KILL.
    deaf="$(in_worktree "$wt" timeout -s KILL 30 bash -c 'trap "" TERM; exec sleep 30')"
    # One's name would make a line of its own; one is in a folder that starts as the worktree's does.
    printf '#!/bin/bash\nsleep 30\n:\n' >"$BATS_TEST_TMPDIR/x"$'\n'"1 init"
    chmod +x "$BATS_TEST_TMPDIR/x"$'\n'"1 init"
    odd="$(in_worktree "$wt" "$BATS_TEST_TMPDIR/x"$'\n'"1 init")"
    mkdir "$wt-2"
    beside="$(in_worktree "$wt-2" sleep 30)"
    # The window's shell runs a job there; another space's desk, from elsewhere,
    # runs one there two levels down.
    shell="$(in_worktree "$wt" bash -c 'sleep 30 & echo $! >"$1"; wait; exec sleep 30' sh "$BATS_TEST_TMPDIR/job.pid")"
    set_term s-sp-alpha "{pid: $shell}"
    foreign="$(in_worktree "$BATS_TEST_TMPDIR" bash -c '( (cd "$1" && exec sleep 30) & echo $! >"$2"; wait ); :' desk "$wt" "$BATS_TEST_TMPDIR/leaf.pid")"
    set_term d-bravo "{pid: $foreign, status: {app: \"pi\", state: \"working\"}}"
    # The desk cleanup ends, in the worktree, runs one there that outlives it, as a detached one does.
    mine="$(in_worktree "$wt" bash -c '( sleep 30 & echo $! >"$1"; wait ); :' desk "$BATS_TEST_TMPDIR/left.pid")"
    set_term d-alpha "{pid: $mine}"
    job="$(pid_of job)"
    leaf="$(pid_of leaf)"
    left="$(pid_of left)"`);
  await direct('for _ in {1..50}; do [[ ! -e "$wt/.vite/deps/x" ]] || break; sleep 0.1; done');
  await check('[[ -e "$wt/.vite/deps/x" ]] || fail "the dev server never wrote"');
  await check('out="$("$BERCAIL" cleanup --check "$wt" 2>&1)" || fail "--check: $out"');
  await direct('assert_has "$out" "process $writer (timeout)" "--check names what it would stop"');
  await direct('assert_has "$out" "process $odd (x?1?init)" "--check shows no newline"');
  await check('[[ "$out" != *s3cr3t* ]] || fail "--check shows no argv: $out"');
  await check(String.raw`[[ "$out" == *"process $job "* && "$out" == *"process $left "* && "$out" != *"process $mine "* \
      && "$out" != *"process $foreign "* && "$out" != *"process $leaf "* \
      && "$out" != *"process $beside "* ]] \
      || fail "--check names what the sweep stops, and spares what it spares: $out"`);
  await check('running "$writer" || fail "--check stops nothing"');
  await check('out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "cleanup: $out"');
  await direct('assert_has "$out" "process $writer (timeout)" "the report names what it stopped"');
  await direct(
    'assert_eq "process $deaf (timeout)" "$(grep -oF "process $deaf (timeout)" <<<"$out")" "the report names the one KILL stopped, once"',
  );
  await check('[[ "$out" != *s3cr3t* && "$out" != *"process 1 "* ]] || fail "the report shows no argv: $out"');
  await check(
    String.raw`[[ "$out" != *"process $shell "* ]] || fail "the window's shell, which closing the space ends, is not named: $out"`,
  );
  await check('[[ ! -e "$wt" ]] || fail "the worktree is gone, not recreated: $(find "$wt")"');
  await check(
    'if running "$writer" || running "$deaf"; then fail "the dev server and the one deaf to TERM are stopped"; fi',
  );
  await check(String.raw`running "$shell" || fail "the window's shell is left for the space's close"`);
  await check(
    String.raw`if running "$job" || running "$left"; then fail "what the window's shell runs there, and what outlived the desk, are stopped"; fi`,
  );
  await check(
    String.raw`running "$foreign" && running "$leaf" && running "$beside" || fail "another space's working desk, what it runs and what runs beside the worktree are not cleanup's to stop"`,
  );
  await check(
    String.raw`jq -e 'all(.spaces[]; .id != "sp-alpha")' "$STATE/herdr.json" >/dev/null || fail "the space closes"`,
  );
});

const assertWait = String.raw`assert_eq 1 "$(grep -c '^→ waiting ' <<<"$out")" "one wait notice: $out"
    assert_has "$(grep '^→ waiting ' <<<"$out")" "process $late (bash)" "what cleanup waits for"`;

it("cleanup signals no process it did not find, one started as it stopped the rest, and keeps the worktree when it outlives the wait", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt first late
    desk_space alpha
    wt="$WORK/widgets.alpha"
    export BERCAIL_PROC_DIR=/proc BERCAIL_TEST_BOUND_MS=300
    first="$(in_worktree "$wt" setsid bash "$(exiting)" "$BATS_TEST_TMPDIR/late")"
    pid_of late-ready >/dev/null`);
  await check(
    'if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup removes it with a process it never saw: $out"; fi',
  );
  await direct('late="$(pid_of late)"');
  await direct(
    'assert_has "$out" "cleanup stopped: process $late (bash) still runs in $wt after it sent TERM to process $first (bash)" "the reason"',
  );
  await direct(assertWait);
  await check('running "$late" || fail "the one it did not find is not signalled"');
  await check('[[ -d "$wt/.bercail" ]] || fail "the worktree stays"');
});

for (const session of ["private", "shared"]) {
  it(`cleanup waits for a late child in a ${session} session without signalling it`, async (ctx) => {
    const { direct } = await fixture(ctx);
    await direct(String.raw`desk_space alpha
      wt="$WORK/widgets.alpha"
      export BERCAIL_PROC_DIR=/proc
      stem="$BATS_TEST_TMPDIR/late"
      # Without setsid the child shares the test shell's session outside the worktree.
      first="$(in_worktree "$wt" ${session === "private" ? "setsid" : ""} bash "$(exiting)" "$stem")"
      pid_of late-ready >/dev/null
      set -o pipefail
      out="$("$BERCAIL" cleanup "$wt" 2>&1 | while IFS= read -r line; do
        echo "$line"
        if [[ $line == '→ waiting '* ]]; then echo 1<>"$stem.fifo"; fi
      done)" || fail "cleanup stopped: $out"
      late="$(pid_of late)"
      assert_has "$out" "stopped process $first (bash)" "the report names what it stopped"
      ${assertWait}
      [[ -e "$stem.done" && ! -e "$wt" ]] || fail "child did not finish or worktree stays: $out"`);
  });
}

it("cleanup does not send KILL to a process that left the worktree on TERM", async (ctx) => {
  const { direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt="$WORK/widgets.alpha" pid
    desk_space alpha
    export BERCAIL_PROC_DIR=/proc
    pid="$(in_worktree "$wt" bash -c '
      trap "cd ..; exec sleep 60" TERM
      sleep 30 & echo $! >"$1/ready.pid"
      wait' worker "$BATS_TEST_TMPDIR")"
    pid_of ready >/dev/null
    out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "cleanup: $out"
    assert_has "$out" "process $pid (bash)" "the process received TERM"
    assert_eq "$WORK" "$(readlink "/proc/$pid/cwd")" "it lives outside the worktree"`);
});

it("cleanup spares every live terminal's process in the worktree, with no space on it, or one that came as it ended the last", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt foreign late mode bad
    desk_space alpha
    desk_space bravo
    wt="$WORK/widgets.charlie"
    git -C "$WORK/widgets" worktree add -q -b charlie "$wt" master
    export BERCAIL_PROC_DIR=/proc
    foreign="$(in_worktree "$wt" sleep 30)"`);
  await direct(String.raw`# A live terminal hc gives no whole pid could be any process: nothing is signalled.
    for bad in null 1.5; do
      set_term d-bravo "{pid: $bad}"
      for mode in --check ""; do
        out="$("$BERCAIL" cleanup $mode "$wt" 2>&1)" && fail "cleanup $mode with a terminal of pid $bad: $out"
        assert_eq 2 "$?" "cleanup $mode, pid $bad: exits 2"
        assert_has "$out" "hc could not read terminal d-bravo" "cleanup $mode, pid $bad: the reason"
      done
    done`);
  await check('running "$foreign" || fail "nothing is signalled on a guess"');
  await check('[[ -d "$wt" ]] || fail "the worktree stays"');
  await direct(String.raw`# A whole pid spelled as a decimal is still that process.
    set_term d-bravo "{pid: $foreign.0, status: {app: \"pi\", state: \"working\"}}"`);
  await check('out="$("$BERCAIL" cleanup --check "$wt" 2>&1)" || fail "--check with no space: $out"');
  await check('[[ "$out" != *"process $foreign "* ]] || fail "--check with no space would stop that desk: $out"');
  await check('out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "cleanup with no space: $out"');
  await direct('assert_has "$out" "no Herdr space was open on $wt" "no space"');
  await check(
    String.raw`running "$foreign" || fail "with no space on the worktree, another space's working desk is spared: $out"`,
  );
  await direct(String.raw`# One of bravo's that came as cleanup ended alpha's last terminal.
    wt="$WORK/widgets.alpha"
    late="$(in_worktree "$wt" sleep 30)"
    printf '. + [{address: "late-bravo", state: "live", cwd: "%s", pid: %s, labels: {"bercail.space": "sp-bravo"}, status: {state: "working"}}]\n' \
      "$wt" "$late" >"$STATE/on-rm-b-alpha"`);
  await check('out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "cleanup: $out"');
  await check('running "$late" || fail "a terminal of another space that came meanwhile is spared: $out"');
});

it("cleanup stops nothing in the worktree when a terminal at work joins the space as it ends the last one", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt late
    desk_space alpha
    wt="$WORK/widgets.alpha"
    export BERCAIL_PROC_DIR=/proc
    late="$(in_worktree "$wt" sleep 30)"
    printf '. + [{address: "late", state: "live", cwd: "%s", pid: %s, labels: {"bercail.space": "sp-alpha"}, status: {state: "working"}}]\n' \
      "$wt" "$late" >"$STATE/on-rm-b-alpha"`);
  await check(
    'if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup removes it with a worker in its space: $out"; fi',
  );
  await direct(
    'assert_has "$out" "terminal late joined the space after cleanup checked it, and is working" "the reason"',
  );
  await check('[[ "$out" != *"stopped process"* ]] || fail "it stops nothing: $out"');
  await check(String.raw`running "$late" || fail "the late terminal's process runs on"`);
  await check('[[ -d "$wt/.bercail" ]] || fail "the worktree stays"');
});

it("cleanup signals nothing and keeps the worktree when a terminal at work has joined the space by its last look", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt late job
    desk_space alpha
    wt="$WORK/widgets.alpha"
    export BERCAIL_PROC_DIR=/proc
    # The terminal runs a job of its own there.
    late="$(in_worktree "$wt" bash -c 'sleep 30 & echo $! >"$1"; wait' late "$BATS_TEST_TMPDIR/job.pid")"
    job="$(pid_of job)"
    # The first ls after the builder's record goes is the last look, before any
    # signal; the second, the look after the stop.
    touch "$STATE/arm-ls-b-alpha"
    printf '. + [{address: "late", state: "live", cwd: "%s", pid: %s, labels: {"bercail.space": "sp-alpha"}, status: {state: "working"}}]\n' \
      "$wt" "$late" >"$STATE/on-ls-1"`);
  await check(
    'if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup removes it with a worker in its space: $out"; fi',
  );
  await direct(
    'assert_has "$out" "terminal late joined the space after cleanup checked it, and is working" "the reason"',
  );
  await check(
    '[[ "$out" != *"stopped process"* && "$out" != *"removed worktree"* ]] || fail "it signals and removes nothing: $out"',
  );
  await check('running "$late" && running "$job" || fail "the joined terminal and its job run on"');
  await check('[[ -d "$wt/.bercail" ]] || fail "the worktree stays"');
  await check('[[ ! -e "$XDG_STATE_HOME/bercail/retired.jsonl" ]] || fail "nothing is recorded as retired"');
});

it("cleanup keeps the worktree when a terminal at work joins the space after its last look, with nothing to stop", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`desk_space alpha
    # The second ls after the builder's record goes: the look after the stop.
    touch "$STATE/arm-ls-b-alpha"
    printf '. + [{address: "late", state: "live", pid: 80, labels: {"bercail.space": "sp-alpha"}, status: {state: "working"}}]\n' \
      >"$STATE/on-ls-2"`);
  await check(
    'if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "cleanup removes it with a worker in its space: $out"; fi',
  );
  await direct(
    'assert_has "$out" "terminal late joined the space after cleanup checked it, and is working" "the reason"',
  );
  await check('[[ "$out" != *"removed worktree"* ]] || fail "it removes nothing: $out"');
  await check('[[ -d "$WORK/widgets.alpha/.bercail" ]] || fail "the worktree stays"');
  await check('[[ ! -e "$XDG_STATE_HOME/bercail/retired.jsonl" ]] || fail "nothing is recorded as retired"');
});

it("cleanup with no window signals nothing when a terminal at work there takes another space's labels by its last look", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt late job
    desk_space alpha
    wt="$WORK/widgets.alpha"
    touch "$STATE/down"
    export BERCAIL_PROC_DIR=/proc
    late="$(in_worktree "$wt" bash -c 'sleep 30 & echo $! >"$1"; wait' late "$BATS_TEST_TMPDIR/job.pid")"
    job="$(pid_of job)"
    set_term fresh "{cwd: \"$wt\", pid: $late, status: {state: \"working\"}}"
    # After the kept Shell's record goes, the last look reads the terminals,
    # then which space is on the worktree: the desk's labels come in between.
    touch "$STATE/arm-ls-s-sp-alpha"
    printf 'map(if .address == "fresh" then .labels = {"bercail.role": "agent", "bercail.space": "sp-fresh"} else . end)\n' \
      >"$STATE/on-ls-2"`);
  await check(
    'if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup removes a worktree another desk claimed: $out"; fi',
  );
  await direct('assert_has "$out" "the Herdr space on the worktree is sp-fresh now, not sp-alpha" "the reason"');
  await check('[[ "$out" != *"stopped process"* ]] || fail "it signals nothing: $out"');
  await check('running "$late" && running "$job" || fail "the desk and its job run on"');
  await check('[[ -d "$wt/.bercail" ]] || fail "the worktree stays"');
});

it("cleanup signals nothing a terminal at work there runs once it joins the space by its last look, as its desk or in the window", async (ctx) => {
  const { direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct("declare wt late job mode");
  await direct(String.raw`for mode in desk window; do
      desk_space "$mode"
      wt="$WORK/widgets.$mode"
      late="$(BERCAIL_PROC_DIR=/proc in_worktree "$wt" bash -c 'sleep 30 & echo $! >"$1"; wait' late "$BATS_TEST_TMPDIR/job-$mode.pid")"
      job="$(pid_of "job-$mode")"
      set_term "fresh-$mode" "{cwd: \"$wt\", pid: $late, status: {state: \"working\"}}"
      rm -f "$STATE/ls-armed" "$STATE"/on-ls-* "$STATE"/herdr-on-ls-* "$STATE"/arm-ls-*
      if [[ "$mode" == desk ]]; then
        # No window: it takes the space's desk labels between the last look's two reads.
        touch "$STATE/down" "$STATE/arm-ls-s-sp-desk"
        printf 'map(if .address == "fresh-desk" then .labels = {"bercail.role": "agent", "bercail.space": "sp-desk"} else . end)\n' \
          >"$STATE/on-ls-2"
      else
        # It joins the space's tab as the last look reads the terminals.
        rm -f "$STATE/down"
        touch "$STATE/arm-ls-b-window"
        printf '(.spaces[] | select(.id == "sp-window") | .tabs[0].terminals) += [{terminal: "fresh-window"}]\n' >"$STATE/herdr-on-ls-1"
      fi
      if out="$(BERCAIL_PROC_DIR=/proc "$BERCAIL" cleanup "$wt" 2>&1)"; then fail "$mode: cleanup removes it with a worker in its space: $out"; fi
      assert_has "$out" "terminal fresh-$mode joined the space after cleanup checked it" "$mode: the reason"
      [[ "$out" != *"stopped process"* ]] || fail "$mode: it signals nothing: $out"
      running "$late" && running "$job" || fail "$mode: the terminal and its job run on"
      [[ -d "$wt/.bercail" ]] || fail "$mode: the worktree stays"
    done`);
});

it("cleanup with no window and no space signals nothing when a desk at work claims the worktree by its last look", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt late job
    desk_space bravo
    wt="$WORK/widgets.charlie"
    git -C "$WORK/widgets" worktree add -q -b charlie "$wt" master
    touch "$STATE/down"
    export BERCAIL_PROC_DIR=/proc
    late="$(in_worktree "$wt" bash -c 'sleep 30 & echo $! >"$1"; wait' late "$BATS_TEST_TMPDIR/job.pid")"
    job="$(pid_of job)"
    # ls 1 finds no space on it; 2 and 3 are the last look: what to spare, then
    # which space is on it.
    echo 0 >"$STATE/ls-armed"
    printf '. + [{address: "fresh", state: "live", cwd: "%s", pid: %s, labels: {"bercail.role": "agent", "bercail.space": "sp-fresh"}, status: {state: "working"}}]\n' \
      "$wt" "$late" >"$STATE/on-ls-3"`);
  await check(
    'if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup removes a worktree a desk claimed: $out"; fi',
  );
  await direct('assert_has "$out" "Herdr space sp-fresh is on the worktree now" "the reason"');
  await check('[[ "$out" != *"stopped process"* ]] || fail "it signals nothing: $out"');
  await check('running "$late" && running "$job" || fail "the desk and its job run on"');
  await check('[[ -d "$wt" ]] || fail "the worktree stays"');
});

it("cleanup spares the processes it runs under, a terminal among them or not", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare wt
    desk_space bravo
    wt="$WORK/widgets.charlie"
    git -C "$WORK/widgets" worktree add -q -b charlie "$wt" master
    export BERCAIL_PROC_DIR=/proc
    # An outer shell runs one that hc knows as a terminal of bravo, which runs
    # cleanup --check; both from the worktree.
    cat >"$BATS_TEST_TMPDIR/inner" <<SH
#!/usr/bin/env bash
jq --argjson p \$\$ '. + [{address: "inner", state: "live", pid: \$p, created_ms: 1, labels: {"bercail.space": "sp-bravo"}}]' \
  "$STATE/hc.json" >"$STATE/c.tmp" && mv "$STATE/c.tmp" "$STATE/hc.json"
exec "$BERCAIL" cleanup --check "$wt"
SH
    chmod +x "$BATS_TEST_TMPDIR/inner"`);
  await check(
    String.raw`out="$(cd "$wt" && bash -c '"$1"; exit $?' outer "$BATS_TEST_TMPDIR/inner" 2>&1)" || fail "--check: $out"`,
  );
  await direct('assert_has "$out" "cleanup would retire $wt" "--check"');
  await check('[[ "$out" != *"stop process"* ]] || fail "neither shell it runs under is listed: $out"');
});

it("cleanup keeps a folder git left, written to as it removed it, and its space, and says how to finish with --gone", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(`declare wt real how name handoffs="$XDG_STATE_HOME/bercail/handoffs.jsonl"
    desk_space alpha
    desk_space bravo
    wt="$WORK/widgets.alpha"
    real="$(command -v git)"
    # git as it ran in the incident: the worktree dropped, then a file written
    # meanwhile keeps its folder. With $STATE/git-ok it exits 0 all the same.
    cat >"$FAKE_BIN/git" <<SH
#!/usr/bin/env bash
[[ " \\$* " == *" worktree remove "* ]] || exec "$real" "\\$@"
"$real" "\\$@" || exit
wt="\\\${*: -1}"
mkdir -p "\\$wt/apps/api/.vite" && : >"\\$wt/apps/api/.vite/deps"
[[ ! -f "$STATE/git-ok" ]] || exit 0
echo "error: failed to delete '\\$wt': Directory not empty" >&2
exit 255
SH
    chmod +x "$FAKE_BIN/git"
    how="once git worktree list in its repo does not name it, stop what still writes there, move the folder aside, close its Herdr space by hand, then run bercail cleanup --gone"`);
  await check('if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup takes a folder git left: $out"; fi');
  await direct('assert_has "$out" "could not remove the worktree $wt" "the failure"');
  await direct('assert_has "$out" "if git removed it partway, $how $wt" "the how"');
  await direct('touch "$STATE/git-ok"');
  await check(
    'if out="$("$BERCAIL" cleanup "$WORK/widgets.bravo" 2>&1)"; then fail "cleanup takes a folder made again: $out"; fi',
  );
  await direct(
    'assert_has "$out" "git removed the worktree $WORK/widgets.bravo, but something wrote its folder again; its space stays; $how" "made again"',
  );
  await direct(String.raw`for name in alpha bravo; do
      [[ -f "$WORK/widgets.$name/apps/api/.vite/deps" ]] || fail "$name: what was written there stays"
      jq -e --arg id "sp-$name" 'any(.spaces[]; .id == $id)' "$STATE/herdr.json" >/dev/null || fail "$name: its space stays"
    done`);
  await check('[[ ! -e "$XDG_STATE_HOME/bercail/retired.jsonl" ]] || fail "neither is recorded as retired"');
  await check(String.raw`# The rerun of the incident and --gone say how; once the folder is aside, --gone records it.
    if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "a folder git does not know is cleaned up: $out"; fi`);
  await direct('assert_has "$out" "not a git worktree; if a cleanup removed it partway, $how $wt" "the rerun"');
  await check(
    'if out="$("$BERCAIL" cleanup --gone "$wt" 2>&1)"; then fail "--gone records a folder still there: $out"; fi',
  );
  await direct(
    'assert_has "$out" "$wt is still there, but holds no checkout; if a cleanup removed it partway, $how $wt" "--gone"',
  );
  await direct(String.raw`mv "$wt" "$BATS_TEST_TMPDIR/aside"
    mkdir -p "$(dirname "$handoffs")"
    jq -nc --arg p "$wt" --arg r "$WORK/widgets" '{at:"2026-11-20T10:00:00Z",path:$p,branch:"alpha",issue:"w-1",desk:"d-alpha",repo:$r}' >"$handoffs"`);
  await check('out="$("$BERCAIL" cleanup --gone "$wt" 2>&1)" || fail "cleanup --gone: $out"');
  await direct('assert_has "$out" "recorded $wt as retired" "--gone"');
});

for (const when of ["on the first look", "before the first kill"]) {
  it(`cleanup refuses a desk whose Pi reports working ${when} despite hc saying idle`, async (ctx) => {
    const { direct, localOut } = await fixture(ctx);
    await localOut("child");
    await direct(String.raw`desk_space alpha
      set_term d-alpha "{pid: $$, status: {app: \"pi\", state: \"idle\"}}"
      export REPORT="$XDG_STATE_HOME/bercail/runtime/$$.json"
      mkdir -p "$(dirname "$REPORT")"
      jq -nc --argjson pid "$$" --arg ticks "$(awk '{print $22}' /proc/$$/stat)" \
        '{desk:"d-alpha", pid:$pid, start_ticks:$ticks, idle:false}' >"$STATE/working"`);
    if (when === "on the first look") {
      await direct('cp "$STATE/working" "$REPORT"');
    } else {
      await direct(String.raw`jq '.start_ticks += "0"' "$STATE/working" >"$REPORT"
        # Between the first look and the first kill, cleanup copies .bercail/.
        printf '#!/bin/sh -e\n%q "$@"\ncat "$STATE/working" >"$REPORT"\n' "$(command -v cp)" >"$FAKE_BIN/cp"
        chmod +x "$FAKE_BIN/cp"`);
    }
    await direct(String.raw`rc=0
      out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || rc=$?
      assert_eq 1 "$rc" "working Pi: $out"
      [[ -d "$WORK/widgets.alpha" ]] || fail "the worktree is removed"
      if grep -q '^hc kill' "$CALLS"; then fail "a terminal was ended"; fi`);
    if (when === "on the first look") {
      await direct('assert_has "$out" "terminal d-alpha is working; nothing was removed" "first look"');
      await direct('assert_kept alpha "working Pi"');
    } else {
      await direct('assert_has "$out" "terminal d-alpha is working now" "only the matching report counts"');
    }
  });
}

it("cleanup refuses to end a terminal that is working or blocked, and --check says so", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare state
    desk_space alpha`);
  await direct(String.raw`for state in working blocked; do
      jq --arg s "$state" 'map(if .address == "b-alpha" then .status = {app: "pi", state: $s} else . end)' "$STATE/hc.json" \
        >"$STATE/c.tmp" && mv "$STATE/c.tmp" "$STATE/hc.json"
      check_agrees "$WORK/widgets.alpha" "a $state builder"
      assert_has "$(grep '^error:' <<<"$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)")" "terminal b-alpha is $state" \
        "the refusal names the terminal"
    done`);
  await direct(String.raw`# The window's own terminal in the space closes with it.
    jq 'map(if .address == "b-alpha" then .status = {app: "pi", state: "idle"}
        elif .address == "s-sp-alpha" then .status = {app: "pi", state: "working"} else . end)' "$STATE/hc.json" \
      >"$STATE/c.tmp" && mv "$STATE/c.tmp" "$STATE/hc.json"`);
  await direct(String.raw`check_agrees "$WORK/widgets.alpha" "a working terminal in the window's tab"`);
  await direct('assert_kept alpha "a builder at work"');
  await direct(String.raw`jq 'map(if .address == "s-sp-alpha" then .status = null else . end)' "$STATE/hc.json" >"$STATE/c.tmp" \
      && mv "$STATE/c.tmp" "$STATE/hc.json"`);
  await direct(String.raw`# So does what dies with it.
    set_term w-alpha '{parent: "s-sp-alpha", die_with_parent: true, status: {app: "pi", state: "working"}}'
    check_agrees "$WORK/widgets.alpha" "a working terminal the window's own started"
    assert_kept alpha "a terminal at work under the window's own"
    set_term w-alpha '{status: {state: "idle"}}'`);
  await check('out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "an idle builder holds it back: $out"');
});

it("cleanup ends each parent before what it started, so no child's end wakes a terminal it still has to end", async (ctx) => {
  const { direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct("declare name");
  await direct(String.raw`for name in alpha bravo; do
      : >"$CALLS"
      desk_space "$name"
      # The builder outlives the desk; its judge dies with it, and hc lists the
      # judge first. bravo's judge ends a moment after its builder.
      set_term "b-$name" '{parent: "d-'"$name"'", notify: true, status: {app: "pi", state: "idle"}}'
      set_term "j-$name" '{parent: "b-'"$name"'", die_with_parent: true, notify: true, status: {app: "pi", state: "idle"},
        labels: {"bercail.role": "bstack-judge", "bercail.space": "sp-'"$name"'"}}'
      jq --arg b "b-$name" 'sort_by(.address == $b)' "$STATE/hc.json" >"$STATE/c.tmp" && mv "$STATE/c.tmp" "$STATE/hc.json"
      [[ "$name" == alpha ]] || touch "$STATE/lag"
      out="$("$BERCAIL" cleanup --check "$WORK/widgets.$name" 2>&1)" || fail "--check: $out"
      assert_has "$out" "end d-$name b-$name j-$name" "$name: parents come before what they started"
      out="$("$BERCAIL" cleanup "$WORK/widgets.$name" 2>&1)" || fail "$name: cleanup: $out"
      if grep -q '^killed working' "$CALLS"; then fail "$name: a child's end woke its parent, and cleanup ended it at work"; fi
      [[ ! -e "$WORK/widgets.$name" ]] || fail "$name: the worktree is removed"
    done`);
  await direct(String.raw`assert_eq "hc kill d-bravo"$'\n'"hc kill b-bravo" "$(grep '^hc kill' "$CALLS")" \
      "a judge on its way out with its builder is not ended again"`);
});

it("cleanup waits for a judge that dies with the desk it ended, and does not read it as gone silent", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  // As hc does: once the desk is killed, its judge is live a moment with no
  // status, then finished, killed, status null.
  await localOut("child");
  await direct(String.raw`desk_space alpha
    set_term j-alpha '{parent: "d-alpha", die_with_parent: true, notify: true, status: {app: "pi", state: "idle"},
      labels: {"bercail.role": "bstack-judge", "bercail.space": "sp-alpha"}}'
    touch "$STATE/lag"`);
  await check('out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup stops: $out"');
  await check('[[ ! -e "$WORK/widgets.alpha" ]] || fail "the worktree is removed"');
  await direct('assert_has "$out" "terminal j-alpha had ended already" "the judge ended with the desk"');
  await check(String.raw`if grep -q '^hc kill j-alpha' "$CALLS"; then fail "the judge is not ended again"; fi`);
});

it("cleanup ends nothing the judge's builder took with it, and says it ended already", async (ctx) => {
  const { direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct("declare name");
  await direct(String.raw`# bravo's judge is still listed once its builder ends, but hc no longer knows it.
    for name in alpha bravo; do
      : >"$CALLS"
      desk_space "$name"
      set_term "b-$name" '{parent: "d-'"$name"'", notify: true}'
      set_term "j-$name" '{parent: "b-'"$name"'", die_with_parent: true, notify: true, labels: {"bercail.space": "sp-'"$name"'"}}'
      [[ "$name" == alpha ]] || printf 'map(if .address == "j-bravo" then .state = "live" | .gone = true else . end)\n' >"$STATE/on-kill-b-bravo"
      out="$("$BERCAIL" cleanup "$WORK/widgets.$name" 2>&1)" || fail "$name: cleanup: $out"
      assert_eq "hc kill d-$name"$'\n'"hc kill b-$name" "$(grep '^hc kill' "$CALLS")" "$name: the judge ended with its builder"
      assert_has "$out" "terminal j-$name had ended already" "$name: the report says so"
    done`);
});

it("cleanup reads a terminal hc forgot once it ended as gone, and prints nothing of hc's not_found", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  // Cleanup ends and removes each terminal, then looks again: hc no longer knows it.
  await localOut("child");
  await direct("desk_space alpha");
  await check('out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup: $out"');
  await check('[[ ! -e "$WORK/widgets.alpha" ]] || fail "the worktree is removed"');
  await check(
    String.raw`if grep -qF not_found <<<"$out"; then fail "hc's raw error is not in the output:"$'\n'"$out"; fi`,
  );
});

it("cleanup asks hc by name for each terminal it found, and ends one still live that hc's list leaves out", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`desk_space alpha
    printf 'map(if .address == "b-alpha" then .unlisted = true else . end)\n' >"$STATE/on-kill-d-alpha"`);
  await check('out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup: $out"');
  await direct('assert_has "$out" "ended terminal b-alpha" "the builder is ended, not taken for one that had"');
  await check(`grep -qx 'hc kill b-alpha' "$CALLS" || fail "the builder outlives its worktree"`);
});

it("cleanup checks and ends what a sibling started, labelled or not, and refuses one at work", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`desk_space alpha
    set_term u-alpha '{parent: "b-alpha", die_with_parent: true, status: {app: "pi", state: "working"}}'`);
  await direct('check_agrees "$WORK/widgets.alpha" "a working terminal the builder started"');
  await direct(
    'assert_has "$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" "terminal u-alpha is working" "the refusal names it"',
  );
  await direct('assert_kept alpha "a working terminal the builder started"');
  await direct(String.raw`set_term u-alpha '{status: {app: "pi", state: "idle"}}'`);
  await direct(
    'assert_has "$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" "end d-alpha b-alpha u-alpha" "--check names it"',
  );
  await check('out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup: $out"');
  await check('[[ ! -e "$WORK/widgets.alpha" ]] || fail "the worktree is removed"');
  await check(String.raw`jq -e 'any(.[]; .address == "u-alpha" and .state == "live") | not' "$STATE/hc.json" >/dev/null \
      || fail "the terminal the builder started is ended"`);
});

it("cleanup stops, keeps the worktree and its space, and gives the reasons, when a terminal changed since it checked", async (ctx) => {
  const { direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare name
    declare -A said=()
    # alpha: ending its builder wakes the agent in the window's tab, which closing the space would end.
    desk_space alpha
    set_term s-sp-alpha '{status: {app: "pi", state: "idle"}}'
    set_term b-alpha '{parent: "s-sp-alpha", notify: true}'
    # bravo: once the desk ends, hc has brought its builder back in place, and it is at work.
    desk_space bravo
    set_term b-bravo '{pid: 2, created_ms: 100}'
    printf 'map(if .address == "b-bravo" then .created_ms = 200 | .status.state = "working" else . end)\n' >"$STATE/on-kill-d-bravo"
    # charlie: once the desk ends, its builder is at work and a new terminal joins the space.
    desk_space charlie
    printf '%s\n' '. + [{address: "n-charlie", state: "live", pid: 60, labels: {"bercail.space": "sp-charlie"}, status: {state: "idle"}}]' \
      '| map(if .address == "b-charlie" then .status = {state: "working"} else . end)' >"$STATE/on-kill-d-charlie"
    # delta: the desk started an unlabelled terminal that outlives it, just before it ended.
    desk_space delta
    printf '%s\n' '. + [{address: "late", state: "live", pid: 70, parent: "d-delta", labels: {}, status: {state: "working"}}]' \
      >"$STATE/on-kill-d-delta"
    # echo: once the desk ends, its builder belongs to another space.
    desk_space echo
    set_term c-echo '{parent: "b-echo"}'
    printf 'map(if .address == "b-echo" then .labels["bercail.space"] = "sp-elsewhere" else . end)\n' >"$STATE/on-kill-d-echo"
    # foxtrot: once the desk ends, the space is on another folder, and its Shell left the window's tab.
    desk_space foxtrot
    printf '.spaces |= map(if .id == "sp-foxtrot" then .folder = "/elsewhere" | .tabs = [] else . end)\n' >"$STATE/herdr-on-kill-d-foxtrot"
    # golf: once the desk ends, its builder no longer reports a status.
    desk_space golf
    set_term b-golf '{status: {app: "pi", state: "idle"}}'
    printf 'map(if .address == "b-golf" then .status = null else . end)\n' >"$STATE/on-kill-d-golf"
    # hotel, india, juliett: once the desk ends, its builder has another pid, another parent, or a new label.
    desk_space hotel
    set_term b-hotel '{pid: 2, created_ms: 100}'
    printf 'map(if .address == "b-hotel" then .pid = 3 else . end)\n' >"$STATE/on-kill-d-hotel"
    desk_space india
    printf 'map(if .address == "b-india" then .parent = "s-sp-india" else . end)\n' >"$STATE/on-kill-d-india"
    desk_space juliett
    printf 'map(if .address == "b-juliett" then .labels["herdr.space"] = "sp-juliett" else . end)\n' >"$STATE/on-kill-d-juliett"
    # kilo: once the desk ends, its builder has started a terminal of another space, which would end with it.
    desk_space kilo
    printf '%s\n' '. + [{address: "far", state: "live", pid: 80, parent: "b-kilo", die_with_parent: true, labels: {"bercail.space": "sp-far"}}]' \
      >"$STATE/on-kill-d-kilo"`);
  await direct(String.raw`for name in alpha bravo charlie delta echo foxtrot golf hotel india juliett kilo; do
      : >"$CALLS"
      if out="$("$BERCAIL" cleanup "$WORK/widgets.$name" 2>&1)"; then fail "$name: cleanup goes on: $out"; fi
      [[ -d "$WORK/widgets.$name/.bercail" ]] || fail "$name: the worktree stays"
      jq -e --arg id "sp-$name" 'any(.spaces[]; .id == $id)' "$STATE/herdr.json" >/dev/null || fail "$name: its space stays open"
      if grep -q 'space.close\|^killed working' "$CALLS"; then fail "$name: nothing at work is ended or closed"; fi
      [[ ! -e "$XDG_STATE_HOME/bercail/retired.jsonl" ]] || fail "$name: nothing is recorded as retired"
      assert_has "$out" "the worktree and its space stay, and .bercail/ is archived in $ARCHIVE/" "$name: what stays"
      if [[ "$name" != alpha ]] && grep -q "^hc kill [bn]-$name" "$CALLS"; then fail "$name: what changed is not ended"; fi
      said[$name]="$out"
    done`);
  await direct(
    'assert_has "${said[alpha]}" "cleanup stopped: terminal s-sp-alpha is working now; it ended d-alpha b-alpha;" "a woken parent"',
  );
  await direct(`assert_has "\${said[bravo]}" "terminal b-bravo is not the process cleanup checked (pid 2 from 100, now pid 2 from 200); terminal b-bravo is working now; it ended d-bravo;" \\
      "a replaced builder, and every reason it fails"`);
  await direct(`assert_has "\${said[charlie]}" "terminal b-charlie is working now; terminal n-charlie joined the space after cleanup checked it; it ended d-charlie;" \\
      "every reason, not the first"`);
  await direct(`assert_has "\${said[delta]}" "terminal late joined the space after cleanup checked it, and is working; it ended d-delta;" \\
      "a child of a desk that ended"`);
  await direct(`assert_has "\${said[echo]}" "terminal b-echo has another parent or space now (parent none, space sp-elsewhere); terminal c-echo is no longer where cleanup found it in space sp-echo; it ended d-echo;" \\
      "a builder bound elsewhere, and what it started"`);
  await direct(`assert_has "\${said[foxtrot]}" "cleanup stopped: the Herdr space on the worktree is none now, not sp-foxtrot; terminal s-sp-foxtrot is no longer where cleanup found it in space sp-foxtrot; it ended d-foxtrot;" \\
      "a space moved off the worktree"`);
  await direct(
    'assert_has "${said[golf]}" "terminal b-golf no longer reports its status; it ended d-golf;" "an agent gone silent"',
  );
  await direct(`assert_has "\${said[hotel]}" "terminal b-hotel is not the process cleanup checked (pid 2 from 100, now pid 3 from 100); it ended d-hotel;" \\
      "another process"
    assert_has "\${said[india]}" "terminal b-india has another parent or space now (parent s-sp-india, space sp-india); it ended d-india;" \\
      "another parent"
    assert_has "\${said[juliett]}" "terminal b-juliett has another parent or space now (parent none, space sp-juliett); it ended d-juliett;" \\
      "another label"
    assert_has "\${said[kilo]}" "cleanup stopped: terminal far of space sp-far would end with b-kilo; it ended d-kilo;" \\
      "a terminal another space owns"`);
});

it("cleanup refuses a terminal labelled for two spaces, a hidden grandchild at work, two desks, and a status it cannot read", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare rc
    desk_space alpha
    desk_space bravo
    # With no window, bravo's builder carries alpha's Shell label too.
    touch "$STATE/down"
    set_term b-bravo '{labels: {"herdr.space": "sp-alpha"}}'`);
  await direct('check_agrees "$WORK/widgets.alpha" "a terminal labelled for two spaces"');
  await direct(String.raw`assert_has "$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" \
      "terminal b-bravo is labelled for another space (bercail.space sp-bravo, herdr.space sp-alpha)" "the refusal names both labels"`);
  await direct(String.raw`set_term b-bravo '{labels: {"herdr.space": null}}'
    rm "$STATE/down"
    # The window lists bravo's desk in alpha's tab.
    jq '.spaces |= map(if .id == "sp-alpha" then .tabs[0].terminals += [{terminal: "d-bravo"}] else . end)' "$STATE/herdr.json" \
      >"$STATE/h.tmp" && mv "$STATE/h.tmp" "$STATE/herdr.json"`);
  await direct(String.raw`check_agrees "$WORK/widgets.alpha" "another space's desk in the window's tab"`);
  await direct(String.raw`jq '.spaces |= map(if .id == "sp-alpha" then .tabs[0].terminals |= map(select(.terminal != "d-bravo")) else . end)' "$STATE/herdr.json" \
      >"$STATE/h.tmp" && mv "$STATE/h.tmp" "$STATE/herdr.json"
    # The builder's helper finished; the terminal it started is at work.
    set_term i-alpha '{parent: "b-alpha", state: "finished"}'
    set_term u-alpha '{parent: "i-alpha", status: {app: "pi", state: "working"}}'`);
  await direct('check_agrees "$WORK/widgets.alpha" "a grandchild under a finished helper"');
  await direct(
    'assert_has "$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" "terminal u-alpha is working" "the refusal names it"',
  );
  await direct(String.raw`set_term u-alpha '{state: "finished"}'
    # The desk finished; the unlabelled terminal it started is at work.
    set_term d-alpha '{state: "finished"}'
    set_term v-alpha '{parent: "d-alpha", status: {app: "pi", state: "working"}}'`);
  await direct('check_agrees "$WORK/widgets.alpha" "a child of a finished desk"');
  await direct(
    'assert_has "$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" "terminal v-alpha is working" "the refusal names it"',
  );
  await direct(String.raw`set_term v-alpha '{state: "finished"}'
    set_term d-alpha '{state: "live"}'
    set_term d2-alpha '{labels: {"bercail.role": "agent", "bercail.space": "sp-alpha"}}'`);
  await direct('check_agrees "$WORK/widgets.alpha" "two desks"');
  await direct(
    'assert_has "$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" "two desks claim space sp-alpha: d-alpha, d2-alpha" "both named"',
  );
  await direct(String.raw`set_term d2-alpha '{state: "finished"}'
    set_term b-alpha '{status: {app: "pi"}}'`);
  await direct('check_agrees "$WORK/widgets.alpha" "a builder with no state"');
  await direct(
    'assert_has "$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" "terminal b-alpha is unknown" "the refusal names it"',
  );
  await direct(String.raw`set_term b-alpha '{status: null}'
    touch "$STATE/bad-row"
    rc=0
    out="$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" || rc=$?`);
  await direct('assert_eq 2 "$rc" "a list with a row it cannot read is not a refusal"');
  await direct('assert_has "$out" "hc listed a terminal without its address or state" "it says so"');
  await direct(String.raw`touch "$STATE/down"
    rc=0
    "$BERCAIL" cleanup --check "$WORK/widgets.alpha" >/dev/null 2>&1 || rc=$?`);
  await direct('assert_eq 2 "$rc" "with no window, a row it cannot read does not mean no space"');
  await direct('rm "$STATE/bad-row" "$STATE/down"');
  await check(
    '"$BERCAIL" cleanup --check "$WORK/widgets.alpha" >/dev/null 2>&1 || fail "alpha passes once each is settled"',
  );
});

it("cleanup with no window stops before removing when a terminal at work joins the space as it ends the desk", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`desk_space alpha
    touch "$STATE/down"
    printf '. + [{address: "w-alpha", state: "live", pid: 80, labels: {"bercail.space": "sp-alpha"}, status: {state: "working"}}]\n' \
      >"$STATE/on-rm-d-alpha"`);
  await check(
    'if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "cleanup removes it with a worker in its space: $out"; fi',
  );
  await direct(
    'assert_has "$out" "terminal w-alpha joined the space after cleanup checked it, and is working; it ended d-alpha;" "the reason"',
  );
  await check('[[ -d "$WORK/widgets.alpha/.bercail" ]] || fail "the worktree stays"');
});

it("cleanup removes no record between a look and the kill it guards", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`desk_space alpha
    set_term b-alpha '{status: {app: "pi", state: "idle"}}'
    set_term j-alpha '{parent: "d-alpha", die_with_parent: true}'
    printf 'map(if .address == "b-alpha" then .status.state = "working" else . end)\n' >"$STATE/on-rm-j-alpha"`);
  await check('out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup: $out"');
  await check(
    String.raw`if grep -q '^killed working' "$CALLS"; then fail "a record removed after the look let a working builder be ended"; fi`,
  );
  await direct(String.raw`assert_has "$out" "terminal j-alpha had ended already" "the desk's helper ended with it"`);
});

it("cleanup leaves a terminal another space owns, and refuses when it would end with one of its own", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`desk_space alpha
    desk_space bravo
    desk_space charlie
    # alpha's builder started bravo's desk, which outlives it; bravo's builder
    # started charlie's desk, which dies with it.
    set_term d-bravo '{parent: "b-alpha"}'
    set_term d-charlie '{parent: "b-bravo", die_with_parent: true}'`);
  await direct(
    String.raw`assert_has "$("$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" "end d-alpha b-alpha, remove" "--check leaves bravo's desk"`,
  );
  await check('out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)" || fail "cleanup: $out"');
  await direct(
    String.raw`assert_eq "hc kill d-alpha"$'\n'"hc kill b-alpha" "$(grep '^hc kill' "$CALLS")" "bravo's desk is not ended"`,
  );
  await direct(': >"$CALLS"');
  await check(
    String.raw`if out="$("$BERCAIL" cleanup "$WORK/widgets.bravo" 2>&1)"; then fail "cleanup ends charlie's desk with bravo's builder: $out"; fi`,
  );
  await direct(String.raw`assert_has "$out" "refusing to clean up $WORK/widgets.bravo: terminal d-charlie of space sp-charlie would end with b-bravo; nothing was removed" \
      "the refusal names it"`);
  await check(String.raw`[[ -d "$WORK/widgets.bravo/.bercail" ]] || fail "bravo's worktree stays"`);
  await check(String.raw`if grep -q '^hc kill' "$CALLS"; then fail "nothing is ended"; fi`);
});

it("cleanup keeps the space open, and says the worktree is gone, when the window's terminal is at work by the close", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`desk_space alpha
    set_term s-sp-alpha '{status: {app: "pi", state: "idle"}}'
    # The second status call is the focus read once the worktree is gone.
    printf 'map(if .address == "s-sp-alpha" then .status.state = "working" else . end)\n' >"$STATE/on-status-2"`);
  await check(
    'if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "cleanup closes a space at work: $out"; fi',
  );
  await direct(String.raw`assert_has "$out" "removed worktree $WORK/widgets.alpha, but left Herdr space sp-alpha open: terminal s-sp-alpha is working now" \
      "the report says what is gone and what stays"`);
  await check('[[ ! -e "$WORK/widgets.alpha" ]] || fail "the worktree is gone"');
  await check(
    String.raw`jq -e 'any(.spaces[]; .id == "sp-alpha")' "$STATE/herdr.json" >/dev/null || fail "the space stays open"`,
  );
  await check(String.raw`if grep -q 'space.close' "$CALLS"; then fail "the space is not closed"; fi`);
});

it("cleanup --check exits 1 on a refusal, and 2 when hc does not answer", async (ctx) => {
  const { direct } = await fixture(ctx);
  await direct(String.raw`declare rc=0
    desk_space alpha
    printf 'more\n' >>"$WORK/widgets.alpha/alpha.txt"
    "$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>/dev/null || rc=$?`);
  await direct('assert_eq 1 "$rc" "a changed file is a refusal"');
  await direct(String.raw`git -C "$WORK/widgets.alpha" checkout -q alpha.txt
    rc=0
    HC_BLANK="get b-alpha --json" "$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>/dev/null || rc=$?`);
  await direct('assert_eq 2 "$rc" "a blank read of its builder is not a refusal"');
  await direct(String.raw`rc=0
    : >"$STATE/blank-ls"
    "$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>/dev/null || rc=$?`);
  await direct('assert_eq 2 "$rc" "a window that lists nothing is not one with no spaces"');
  await direct(String.raw`rm "$STATE/blank-ls"
    jq --arg f "$WORK/widgets.alpha" '.spaces += [{id: "sp-two", name: "Two", folder: $f, machine: null, tabs: []}]' \
      "$STATE/herdr.json" >"$STATE/h.tmp" && mv "$STATE/h.tmp" "$STATE/herdr.json"
    rc=0
    "$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>/dev/null || rc=$?`);
  await direct('assert_eq 1 "$rc" "two spaces on the worktree is a refusal"');
});

it("cleanup --check takes one worktree, like cleanup", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await check('if out="$("$BERCAIL" cleanup --check 2>&1)"; then fail "--check with no worktree passes: $out"; fi');
  await direct('assert_has "$out" "usage: bercail cleanup [--check] <worktree>" "the usage names --check"');
  await direct(String.raw`exits() {
      local want="$1" rc=0
      shift
      "$BERCAIL" cleanup "$@" >"$STATE/out" 2>"$STATE/err" || rc=$?
      assert_eq "$want" "$rc" "cleanup $*: $(<"$STATE/err")"
      assert_eq "0 1" "$(wc -l <"$STATE/out") $(wc -l <"$STATE/err")" "one line on stderr for: $*"
    }
    for args in "" "--check" "a b" "--gone" "--gone relative" "--nosuch" "--check --gone /a" "branches -- $WORK" "run -- off a"; do
      # shellcheck disable=SC2086
      exits 2 $args
    done
    # A private step's name is a path like any other.
    exits 1 space
    exits 1 "$WORK/absent"`);
});

it("cleanup refuses, and changes nothing, while a question to the person is about the worktree or its desk", async (ctx) => {
  const { check, direct, localOut } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare check wt token rc=0 ledger="$XDG_STATE_HOME/bercail/shep/questions.json"
    desk_space alpha
    wt="$WORK/widgets.alpha"
    token="$(card "$wt" plan)"`);
  await check('[[ "$token" == Q1@1 ]] || fail "no card: $token"');
  await direct(String.raw`card "$WORK/widgets" elsewhere >/dev/null
    check="$("$BERCAIL" cleanup --check "$wt" 2>&1)" || rc=$?`);
  await direct('assert_eq 1 "$rc" "--check refuses under a pending card: $check"');
  await check(
    'if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup takes a worktree a card is about: $out"; fi',
  );
  await direct(
    String.raw`assert_has "$out" "refusing to clean up $wt: Shep's question Q1@1 (planning) still waits on it" "the refusal names the card"`,
  );
  await direct(
    String.raw`assert_eq "$(grep '^error:' <<<"$out")" "$(grep '^error:' <<<"$check")" "--check gives cleanup's reason"`,
  );
  await direct('assert_kept alpha "a pending card"');
  await direct(String.raw`# A guard card binds the folder it acts in. The other card is on a folder whose name starts as the worktree's.
    jq --arg sub "$wt/sub" --arg beside "$wt-2" '.questions[0].target.worktree = $sub | .questions[1].target.worktree = $beside' "$ledger" >"$ledger.tmp" && mv "$ledger.tmp" "$ledger"`);
  await check(
    'if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup takes a worktree a card on its folder is about: $out"; fi',
  );
  await direct(
    String.raw`assert_has "$out" "Shep's question Q1@1 (planning) still waits on it" "the refusal names the folder's card"`,
  );
  await check(String.raw`jq -nc --arg t "$token" '{requestId: "w-1", token: $t, reason: "moot"}' | "$BERCAIL" shep question withdraw >/dev/null \
      || fail "the card is not withdrawn"`);
  await direct(String.raw`# A card about its desk, asked from another checkout.
    token="$(card "$WORK/widgets" desk d-alpha)"`);
  await check(String.raw`jq -e --arg w "$WORK/widgets" '.questions[-1].target | .desk == "d-alpha" and .worktree == $w' "$ledger" >/dev/null \
      || fail "the card is not on the desk alone: $(jq -c '.questions[-1].target' "$ledger")"`);
  await direct(String.raw`rc=0
    check="$("$BERCAIL" cleanup --check "$wt" 2>&1)" || rc=$?`);
  await direct('assert_eq 1 "$rc" "--check refuses under a card on its desk: $check"');
  await check('if out="$("$BERCAIL" cleanup "$wt" 2>&1)"; then fail "cleanup takes a desk a card is about: $out"; fi');
  await direct(
    String.raw`assert_has "$out" "Shep's question $token (planning) still waits on it" "the refusal names the desk's card"`,
  );
  await direct('assert_kept alpha "a card on its desk"');
  await check(String.raw`jq -nc --arg t "$token" '{requestId: "w-2", token: $t, reason: "moot"}' | "$BERCAIL" shep question withdraw >/dev/null \
      || fail "the desk's card is not withdrawn"`);
  await check('out="$("$BERCAIL" cleanup "$wt" 2>&1)" || fail "cleanup refuses once the card is withdrawn: $out"');
  await check('[[ ! -e "$wt" ]] || fail "the worktree is removed"');
});

it("cleanup removes nothing, and --check exits 2, when Shep's questions cannot be read", async (ctx) => {
  const { check, direct, localOut, needNode, predicate } = await fixture(ctx);
  await localOut("child");
  await direct(String.raw`declare rc=0
    desk_space alpha
    card "$WORK/widgets" elsewhere >/dev/null
    # Only the question ledger's Node fails: cleanup's own checks run.
    sed -i '2i case "$*" in *question-cli*) exit 1 ;; esac' "$FAKE_BIN/node"
    "$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>/dev/null || rc=$?`);
  await direct('assert_eq 2 "$rc" "an unread ledger is not a refusal"');
  await check(
    'if out="$("$BERCAIL" cleanup "$WORK/widgets.alpha" 2>&1)"; then fail "cleanup went on without the questions: $out"; fi',
  );
  await direct(
    String.raw`assert_has "$out" "could not read Shep's questions (bercail shep questions --json); nothing was removed" "the error"`,
  );
  await direct('assert_kept alpha "an unread ledger"');
  // An answer with a question it cannot place, and a ledger Node would read from another folder.
  needNode();
  await direct(String.raw`declare odd="$BATS_TEST_TMPDIR/state-"$'\351' run
    echo '{"pending": [{"id": "Q1", "revision": 1, "kind": "planning", "target": 7}]}' >"$STATE/questions"
    sed -i '2i case "$*" in *question-cli*) exec cat "$STATE/questions" ;; esac' "$FAKE_BIN/node"
    for run in "$BERCAIL cleanup --check" routine_check; do
      rc=0
      out="$($run "$WORK/widgets.alpha" 2>&1)" || rc=$?
      assert_eq 2 "$rc" "$run, on a question it cannot place: $out"
    done`);
  needNode();
  await direct(String.raw`mkdir -p "$odd/bercail/shep"
    cp "$XDG_STATE_HOME/bercail/shep/questions.json" "$odd/bercail/shep/"
    cp -R "$odd" "$BATS_TEST_TMPDIR/state-"$'\357\277\275'
    rc=0
    out="$(XDG_STATE_HOME="$odd" "$BERCAIL" cleanup --check "$WORK/widgets.alpha" 2>&1)" || rc=$?
    assert_eq 2 "$rc" "a ledger whose path is not UTF-8: $out"
    assert_has "$out" "could not read Shep's questions" "the error"`);
  // A folder on the ledger's way it may not search, there or behind a link, is not one with no ledger.
  if (!(await predicate('[[ "$(id -u)" != 0 ]]'))) return;
  needNode();
  await direct('unreached "$XDG_STATE_HOME/bercail"');
  await direct(String.raw`mkdir "$BATS_TEST_TMPDIR/private"
    mv "$XDG_STATE_HOME/bercail" "$BATS_TEST_TMPDIR/private/state"
    ln -s "$BATS_TEST_TMPDIR/private/state" "$XDG_STATE_HOME/bercail"`);
  await direct('unreached "$BATS_TEST_TMPDIR/private"');
});

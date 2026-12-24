#!/usr/bin/env bats
# bercail land --reviewed-by NAME names the person as the change's reviewer, so
# it needs their LGTM of the staged tree on record: their newest answer on that
# tree, on a review or action card that commits, merges or lands, is a choice
# that starts with LGTM. A planning pick approves a plan, not a diff
# (bercail-m7fq). The fixture is tests/land_card.bash.

setup() {
  load test_helper
  isolate
  load land_card
  land_setup
}

# A card of KIND on the desk's worktree, LGTM or Not yet; prints its token.
asked() {
  jq -nc --arg wt "$WT" --arg k "$1" '{requestId: "r-\($k)-\(now)", kind: $k, prompt: "Merge it?",
      options: ["LGTM, merge to master", "Not yet"], origin: {event: "chat", session: "shep", entry: null},
      repo: $wt, issue: "app-1", topic: "app-1-\($k)-\(now)", desk: "t9", base: "origin/master",
      action: (if $k == "planning" then null else "merge" end)}' \
    | question create | jq -r '"\(.id)@\(.revision)"'
}
# The repo's policy says rebase_keeps_pick, trusted, and the desk's change is staged on that trunk.
keeps_pick() {
  printf 'rebase_keeps_pick = true\n%s' "${1:-}" >>"$MAIN/.bercail/policy.toml"
  git -C "$MAIN" commit -qam "policy: keep picks"
  git -C "$MAIN" push -q origin master
  "$BERCAIL" policy trust "$MAIN" >/dev/null
  git -C "$WT" merge -q --ff-only master
  described "$WT" "file: add a line"
}
# Another desk's change (FILE) lands on the trunk, and the desk replays its staged patch onto it.
replayed() {
  local file="${1:-other.txt}"
  printf 'trunk\n' >"$MAIN/$file"
  git -C "$MAIN" add "$file"
  git -C "$MAIN" commit -qm "$file: add"
  git -C "$MAIN" push -q origin master
  git -C "$WT" merge -q --ff-only master
  described "$WT" "file: add a line"
}
# A card of KIND, picked CHOICE by the person; prints its token.
picked() {
  local token
  token="$(asked "$1")"
  pick "$token" "$2" >/dev/null
  printf '%s\n' "$token"
}

@test "land --reviewed-by refuses with no LGTM of the staged tree on record, and commits nothing" {
  local head token tree out
  head="$(git -C "$WT" rev-parse HEAD)" tree="$(git -C "$WT" write-tree)"
  out="$("$BERCAIL" land "$WT" --reviewed-by Simon 2>&1)" && fail "landed with no card: $out"
  [[ "$out" == *"refusing --reviewed-by Simon: no answered review, action or land card in this repo is the person's LGTM of the staged tree ${tree:0:12}; ask them"* ]] \
    || fail "no card: $out"
  # A planning pick approves a plan, whatever its words.
  token="$(picked planning "LGTM, merge to master")"
  out="$("$BERCAIL" land "$WT" --reviewed-by Simon 2>&1)" && fail "landed on a planning pick: $out"
  [[ "$out" == *"the newest on this worktree, $token is a planning card, not a review of a staged tree; ask them"*"nothing was committed" ]] \
    || fail "planning: $out"
  # An LGTM the person took back with a later Not yet on the same tree, on a card asked before it.
  token="$(asked review)"
  pick "$(asked review)" "LGTM, merge to master" >/dev/null
  pick "$token" "Not yet" >/dev/null
  out="$("$BERCAIL" land "$WT" --reviewed-by Simon 2>&1)" && fail "landed past a later Not yet: $out"
  [[ "$out" == *"$token, the newest answer on the staged tree ${tree:0:12}, is \"Not yet\", not one of \"LGTM\""* ]] || fail "Not yet: $out"
  # An LGTM of the tree before the desk staged more.
  token="$(picked review "LGTM, merge to master")"
  printf 'more\n' >>"$WT/file.txt"
  git -C "$WT" add file.txt
  described "$WT" "file: add two lines"
  out="$("$BERCAIL" land "$WT" --reviewed-by Simon 2>&1)" && fail "landed on an LGTM of another tree: $out"
  [[ "$out" == *"$token was answered on the staged tree ${tree:0:12}, not $(git -C "$WT" write-tree | cut -c1-12)"* ]] \
    || fail "another tree: $out"
  [[ "$(git -C "$WT" rev-parse HEAD)" == "$head" ]] || fail "committed"
  [[ ! -s "$STATE/starts" ]] || fail "a wait started: $(cat "$STATE/starts")"
}

@test "land --reviewed-by commits with the reviewer once the person picked LGTM on a review card of the staged tree" {
  picked review "LGTM, merge to master" >/dev/null
  "$BERCAIL" land "$WT" --reviewed-by Simon >/dev/null || fail "refused"
  git -C "$WT" log -1 --format=%B | grep -q '; reviewed by Simon$' || fail "no reviewer: $(git -C "$WT" log -1 --format=%B)"
  [[ -s "$STATE/starts" ]] || fail "no wait started"
}

@test "land --reviewed-by takes an LGTM that rebase_keeps_pick carried onto the moved trunk, the same patch, and only while its check reads so" {
  local token tree out
  keeps_pick
  token="$(picked review "LGTM, merge to master")"
  card "$token" | jq -e .rebaseKeepsPick >/dev/null || fail "not pinned: $(card "$token")"
  replayed
  tree="$(git -C "$WT" write-tree)"
  question check "$token" | jq -e --arg t "$tree" '.status == "fresh" and .rebased.tree == $t' >/dev/null \
    || fail "check: $(question check "$token")"
  # A changed hunk is another patch.
  printf 'more\n' >>"$WT/file.txt"
  git -C "$WT" add file.txt
  described "$WT" "file: add two lines"
  out="$("$BERCAIL" land "$WT" --reviewed-by Simon 2>&1)" && fail "landed a changed hunk: $out"
  [[ "$out" == *"$token was answered on the staged tree"*"nothing was committed" ]] || fail "changed hunk: $out"
  git -C "$WT" read-tree "$tree"
  git -C "$WT" checkout -- file.txt
  described "$WT" "file: add a line"
  # With the policy no longer trusted, the check is stale.
  "$BERCAIL" policy untrust "$MAIN" >/dev/null
  out="$("$BERCAIL" land "$WT" --reviewed-by Simon 2>&1)" && fail "landed with the policy off: $out"
  [[ "$out" == *"$token was answered on the staged tree"* ]] || fail "policy off: $out"
  "$BERCAIL" policy trust "$MAIN" >/dev/null
  out="$("$BERCAIL" land "$WT" --reviewed-by Simon 2>&1)" || fail "refused the replay: $out"
  [[ "$(git -C "$WT" rev-parse "HEAD^{tree}")" == "$tree" ]] || fail "committed another tree"
  git -C "$WT" log -1 --format=%B | grep -q '; reviewed by Simon$' || fail "no reviewer: $(git -C "$WT" log -1 --format=%B)"
}

@test "land --reviewed-by agrees with a check that reads rebased and behind: the LGTM stands, and only the moved trunk stops it" {
  local token tree out
  keeps_pick
  token="$(picked review "LGTM, merge to master")"
  replayed
  tree="$(git -C "$WT" write-tree)"
  # The trunk moves again, on another path, before the desk lands.
  printf 'trunk\n' >"$MAIN/more.txt"
  git -C "$MAIN" add more.txt
  git -C "$MAIN" commit -qm "more.txt: add"
  git -C "$MAIN" push -q origin master
  question check "$token" | jq -e --arg t "$tree" '.status == "fresh" and .rebased.tree == $t and .behind.commits == 1' >/dev/null \
    || fail "check: $(question check "$token")"
  out="$("$BERCAIL" land "$WT" --reviewed-by Simon 2>&1)" && fail "landed behind the trunk: $out"
  [[ "$out" == *"refusing to commit: "*"no commit was made"* && "$out" != *"refusing --reviewed-by"* ]] || fail "behind: $out"
  replayed again.txt
  "$BERCAIL" land "$WT" --reviewed-by Simon >/dev/null || fail "refused the second replay"
  git -C "$WT" log -1 --format=%B | grep -q '; reviewed by Simon$' || fail "no reviewer: $(git -C "$WT" log -1 --format=%B)"
}

@test "land --reviewed-by agrees with a check that reads stale: a trunk that then touched the patch's path drops the LGTM" {
  local token out
  keeps_pick
  token="$(picked review "LGTM, merge to master")"
  replayed
  printf 'the trunk has it too\n' >"$MAIN/file.txt"
  git -C "$MAIN" commit -qam "file.txt: another change"
  git -C "$MAIN" push -q origin master
  question check "$token" | jq -e '.status == "stale" and (has("rebased") or has("behind") | not)' >/dev/null \
    || fail "check: $(question check "$token")"
  out="$("$BERCAIL" land "$WT" --reviewed-by Simon 2>&1)" && fail "landed on a stale card: $out"
  [[ "$out" == *"refusing --reviewed-by Simon: "*"$token was answered on the staged tree"*"nothing was committed" ]] || fail "stale: $out"
}

@test "land --reviewed-by takes no LGTM from a land card through a replay: land ask's pick never follows a rebase" {
  local token out
  keeps_pick $'high_stakes = ["file.txt"]\n'
  token="$(ask)"
  pick "$token" "LGTM, ship it" >/dev/null
  replayed
  out="$("$BERCAIL" land "$WT" --reviewed-by Simon 2>&1)" && fail "landed on a land card's LGTM of the old tree: $out"
  [[ "$out" == *"$token was answered on the staged tree"*"nothing was committed" ]] || fail "land card: $out"
}

@test "land --reviewed-by keeps a later Not yet on the tree before a replay: a carried LGTM stays taken back" {
  local token out
  keeps_pick $'high_stakes = ["file.txt"]\n'
  picked review "LGTM, merge to master" >/dev/null
  token="$(ask)"
  pick "$token" "Not yet" >/dev/null
  replayed
  out="$("$BERCAIL" land "$WT" --reviewed-by Simon 2>&1)" && fail "landed past a Not yet: $out"
  [[ "$out" == *"$token, the newest answer on the staged tree"*", before the replay onto $(git -C "$WT" write-tree | cut -c1-12), is \"Not yet\""*"nothing was committed" ]] \
    || fail "Not yet: $out"
}

@test "land --reviewed-by keeps a Not yet between two replays: a carried LGTM stays taken back" {
  local token out
  keeps_pick $'high_stakes = ["file.txt"]\n'
  picked review "LGTM, merge to master" >/dev/null
  replayed
  token="$(ask)"
  pick "$token" "Not yet" >/dev/null
  replayed more.txt
  out="$("$BERCAIL" land "$WT" --reviewed-by Simon 2>&1)" && fail "landed past a Not yet between replays: $out"
  [[ "$out" == *"$token, the newest answer on the staged tree"*", before the replay onto $(git -C "$WT" write-tree | cut -c1-12), is \"Not yet\""*"nothing was committed" ]] \
    || fail "Not yet: $out"
}

@test "on a PR branch, a commit a hook changed under --reviewed-by is undone: the person reviewed another tree" {
  local head
  printf 'push = "main"\nintegrate = "pr"\n' >"$WT/.bercail/policy.toml"
  git -C "$WT" add -f .bercail/policy.toml
  described "$WT" "file: add a line"
  picked review "LGTM, merge to master" >/dev/null
  # pre-commit: a formatter that rewrites the staged file.
  printf '#!/bin/sh\nprintf formatted >file.txt && git add file.txt\n' >"$MAIN/.git/hooks/pre-commit"
  chmod +x "$MAIN/.git/hooks/pre-commit"
  head="$(git -C "$WT" rev-parse HEAD)"
  run "$BERCAIL" land "$WT" --reviewed-by Simon
  [ "$status" -ne 0 ] || fail "landed what the hook made: $output"
  [[ "$output" == *"a hook changed it"*"no CI wait was started"* ]] || fail "$output"
  [ "$(git -C "$WT" rev-parse HEAD)" = "$head" ] || fail "the commit stayed"
  [ "$(git -C "$WT" show :file.txt)" = formatted ] || fail "the hook's change is not staged"
  [[ ! -s "$STATE/starts" ]] || fail "a wait started: $(cat "$STATE/starts")"
}

@test "on a PR branch, a merge commit a hook refused or changed under --reviewed-by leaves the merge kept, and lands with both parents once reviewed" {
  local head tip
  git -C "$WT" commit -qm "login: the change"
  printf 'trunk\n' >"$MAIN/other.txt"
  git -C "$MAIN" add other.txt
  git -C "$MAIN" commit -qm "other: add"
  tip="$(git -C "$MAIN" rev-parse master)" head="$(git -C "$WT" rev-parse HEAD)"
  git -C "$WT" merge -q --no-commit --no-ff master
  printf 'push = "main"\nintegrate = "pr"\n' >"$WT/.bercail/policy.toml"
  git -C "$WT" add -f .bercail/policy.toml
  described "$WT" "login: merge master"
  picked review "LGTM, merge to master" >/dev/null
  # A hook that refuses the commit leaves the merge as it was.
  printf '#!/bin/sh\nexit 1\n' >"$MAIN/.git/hooks/pre-commit"
  chmod +x "$MAIN/.git/hooks/pre-commit"
  run "$BERCAIL" land "$WT" --reviewed-by Simon
  [ "$status" -ne 0 ] || fail "landed past a refusing hook: $output"
  [[ "$output" == *"git commit failed"*"nothing was committed"* && "$output" != *"could not put"* ]] || fail "refused: $output"
  [ "$(git -C "$WT" rev-parse HEAD)" = "$head" ] || fail "refused: HEAD moved"
  [ "$(git -C "$WT" rev-parse MERGE_HEAD)" = "$tip" ] || fail "refused: the merge is gone"
  printf '#!/bin/sh\nprintf formatted >file.txt && git add file.txt\n' >"$MAIN/.git/hooks/pre-commit"
  chmod +x "$MAIN/.git/hooks/pre-commit"
  run "$BERCAIL" land "$WT" --reviewed-by Simon
  [ "$status" -ne 0 ] || fail "landed what the hook made: $output"
  [[ "$output" == *"a hook changed it"* ]] || fail "$output"
  [ "$(git -C "$WT" rev-parse HEAD)" = "$head" ] || fail "the commit stayed"
  [ "$(git -C "$WT" rev-parse MERGE_HEAD)" = "$tip" ] || fail "the merge is gone"
  # The desk reviews what the hook made, and the person gives it an LGTM.
  rm "$MAIN/.git/hooks/pre-commit"
  described "$WT" "login: merge master"
  picked review "LGTM, merge to master" >/dev/null
  "$BERCAIL" land "$WT" --reviewed-by Simon >/dev/null || fail "refused once reviewed"
  [ "$(git -C "$WT" rev-parse HEAD^@ | tr '\n' ' ')" = "$head $tip " ] || fail "parents: $(git -C "$WT" rev-parse HEAD^@)"
}

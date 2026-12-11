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

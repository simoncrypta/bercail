#!/usr/bin/env bats
# bercail land: Shep commits a desk's described change and waits in the
# background for the branch's CI; the result reaches Shep's inbox as one land
# event (bercail-auev). Stand-ins for hc (runs the wait in the foreground) and
# gh (answers run list from $RUNS); a temp HOME.

setup() {
  load test_helper
  isolate
  need git jq
  # The fixtures stamp their descriptions with the compiled describe stamp.
  need_compiled
  set -o pipefail
  export GIT_CONFIG_GLOBAL="$BATS_TEST_TMPDIR/gitconfig" GIT_CONFIG_NOSYSTEM=1
  git config --global user.name test
  git config --global user.email test@example.com
  git config --global init.defaultBranch main
  unset BERCAIL_CONFIG
  export LOG="$BATS_TEST_TMPDIR/log" RUNS="$BATS_TEST_TMPDIR/runs.json"
  export PATH="$BATS_TEST_TMPDIR/bin:/usr/bin:/bin"
  export BERCAIL_ROLE=shep BERCAIL_LAND_POLL=0 BERCAIL_LAND_TIMEOUT=0
  : >"$LOG"
  # hc: logs its argv, then runs the command after -- where hc run would start it.
  cat >"$BATS_TEST_TMPDIR/bin/hc" <<'EOF'
#!/usr/bin/env bash
printf 'hc %s\n' "$*" >>"$LOG"
while [[ $# -gt 0 && "$1" != -- ]]; do shift; done
shift
"$@" >>"$LOG" 2>&1 || exit 1
printf '{"address":"t1","name":"land-x"}\n'
EOF
  # gh: run list prints the newest --limit runs in $RUNS that match its --branch,
  # --workflow and --event (a run with no branch matches any), with the commit and
  # branch asked for unless the run names its own, and logs what it was asked.
  # A list with no --branch holds every branch's runs. A list asked for a --commit
  # or --branch is GitHub's filtered search: it shows a run's .filtered fields
  # over its own, as a search that lags does, and with UNINDEXED set it is empty.
  # api lists the newest 100 runs in $RUNS as GitHub's REST API does, and the
  # first 100 of a commit's check suites: one for each run in $RUNS that names that commit, with
  # the run's status and conclusion, or its .suite fields, as a rerun the list
  # does not show yet. workflow list prints the workflows of $RUNS.
  cat >"$BATS_TEST_TMPDIR/bin/gh" <<'EOF'
#!/usr/bin/env bash
printf 'gh %s\n' "$*" >>"$LOG"
case "$1 $2" in
  "run list") ;;
  "workflow list") exec jq '[.[] | {id: .workflowDatabaseId, path: ".github/workflows/\(.workflow)"}] | unique' "$RUNS" ;;
  api\ *) [[ "$*" != *actions/runs* ]] || exec jq '{workflow_runs: (.[-100:] | reverse | map({id: .databaseId,
      run_attempt: .attempt, workflow_id: .workflowDatabaseId, name, html_url: .url, head_sha: .headSha,
      head_branch: .headBranch, event, status, conclusion, check_suite_id: (.databaseId + 5000)}))}' "$RUNS"
    [[ "$*" =~ commits/([0-9a-f]+)/check-suites ]] || exit 1
    exec jq --arg c "${BASH_REMATCH[1]}" '[.[] | select(.headSha == $c)] | {total_count: length, check_suites:
      (reverse | .[:100] | map({id: (.databaseId + 5000), app: {slug: "github-actions"}, head_branch: .headBranch, status, conclusion}
        + (.suite // {})))}' "$RUNS" ;;
  *) exit 1 ;;
esac
branch="" workflow="" commit="" event="" limit=1000
while (($#)); do
  case "$1" in
    --commit) commit="$2" ;;
    --branch) branch="$2" ;;
    --workflow) workflow="$2" ;;
    --event) event="$2" ;;
    --limit) limit="$2" ;;
  esac
  shift
done
[[ -z "${UNINDEXED:-}" || -z "$commit$branch" ]] || { printf '[]\n'; exit 0; }
jq --arg b "$branch" --arg w "$workflow" --arg c "$commit" --arg e "$event" --argjson l "$limit" \
  'if type == "array" then map(select(($b == "" or .branch == "" or .branch == $b) and ($w == "" or .workflow == $w) and ($e == "" or .event == $e))
    | .headBranch = (.headBranch // $b) | .headSha = (.headSha // $c)
    | if $c != "" or $b != "" then . + (.filtered // {}) else . end) | map(select(.hidden | not)) | .[-$l:] else . end' "$RUNS"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/"*
  INBOX="$XDG_STATE_HOME/bercail/shep/inbox"
  mkdir -p "$INBOX"
  REPO="$BATS_TEST_TMPDIR/repo"
  git_init "$REPO"
  git -C "$REPO" checkout -qb feature
  cd "$REPO" || return 1
}

land() { "$ROOT/bin/bercail" land "$@"; }

# A staged change with evidence and a stamped description titled $1.
described() {
  printf 'new\n' >>file.txt
  git add file.txt
  mkdir -p .bercail
  jq -n --arg t "$(git write-tree)" \
    '{tree: $t, checks: [{kind: "test", command: "bash tests/run.sh", exit_code: 0, evidence: "all passed"}]}' >.bercail/validate.json
  printf -- '---\ntitle: %s\n---\nAdds a line for readers of file.txt.\n\nValidation: bash tests/run.sh passed.\n' \
    "${1:-file: add a line}" >.bercail/description.md
  "$ROOT/bin/bercail" describe stamp >/dev/null || fail "stamp"
}

# CI runs for the commit, one per argument, each newer than the one before; runs
# of one name (or workflow file) are one workflow's:
# name:status:conclusion[:workflow file[:branch[:headBranch:headSha[:event]]]],
# a push run unless it names its event.
runs() {
  local spec id=0
  for spec in "$@"; do
    IFS=: read -r name status conclusion workflow branch head_branch head_sha event <<<"$spec"
    id=$((id + 1))
    jq -nc --arg n "$name" --arg s "$status" --arg c "$conclusion" --arg w "$workflow" --arg b "$branch" \
      --arg hb "$head_branch" --arg hs "$head_sha" --arg e "${event:-push}" --argjson id "$id" '
      {databaseId: $id, attempt: 1, workflowDatabaseId: (if $w == "" then $n else $w end), name: $n, status: $s,
       conclusion: $c, workflow: $w, branch: $b, event: $e, url: "https://github.com/o/r/actions/runs/\($id)"}
      + (if $hs == "" then {} else {headBranch: $hb, headSha: $hs} end)'
  done | jq -s . >"$RUNS"
}

# N green runs of another branch, before (older than) or after the runs in $RUNS.
others() {
  jq --argjson n "$1" --arg where "$2" '
    [range($n) | {databaseId: (1000 + .), attempt: 1, workflowDatabaseId: "Other", name: "Other", status: "completed",
      conclusion: "success", workflow: "", branch: "other", event: "push", headBranch: "other", headSha: "0", url: ""}] as $o
    | if $where == "before" then $o + . else . + $o end' "$RUNS" >"$RUNS.tmp" && mv "$RUNS.tmp" "$RUNS"
}

# Hide the runs at the jq PATH from GitHub's filtered search, as one that lags does.
unlisted() { jq "$1 |= map(.filtered = {hidden: true})" "$RUNS" >"$RUNS.tmp" && mv "$RUNS.tmp" "$RUNS"; }

# A committed policy that integrates straight to the trunk, where land refuses a moved base.
direct() {
  mkdir -p .bercail
  printf 'integrate = "direct"\n' >.bercail/policy.toml
  git add -f .bercail/policy.toml && git commit -qm policy
}

# bercail's own repo landing straight to its trunk: integrate direct, origin
# pushes to bercail's GitHub repo, and its ci.yml on the trunk.
gated() {
  mkdir -p .bercail .github/workflows
  printf 'integrate = "direct"\n' >.bercail/policy.toml
  printf 'name: CI\non: push\n' >.github/workflows/ci.yml
  git add -f .bercail/policy.toml .github/workflows/ci.yml && git commit -qm gated
  git branch -f main HEAD
  git remote add origin "${1:-https://github.com/simoncrypta/bercail.git}"
}

# The one event in Shep's inbox.
event() {
  local files=("$INBOX"/*.json)
  [[ ${#files[@]} -eq 1 && -f "${files[0]}" ]] || fail "want one event in $INBOX: $(ls -A "$INBOX")" || return
  cat "${files[0]}"
}

@test "a green branch is committed with its described text and reaches Shep as ready" {
  described "file: add a line"
  runs CI:completed:success
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "land: $output"
  [ "$(git log -1 --format=%s)" = "file: add a line" ] || fail "subject: $(git log -1 --format=%s)"
  git diff --cached --quiet || fail "the staged change was not committed"
  sha="$(git rev-parse HEAD)"
  grep -q "gh run list --commit $sha --branch feature --event push" "$LOG" || fail "gh not asked about the branch push: $(cat "$LOG")"
  grep -q -- "--label bercail.land_head=$sha" "$LOG" || fail "hc labels: $(cat "$LOG")"
  [[ "$output" == *"git -C $REPO push origin feature"* ]] || fail "no push step for Shep: $output"
  ev="$(event)" || return 1
  jq -e --arg sha "$sha" '.source == "bercail" and .kind == "land" and .land.status == "ready"
    and .land.head == $sha and .land.branch == "feature" and .space.checkout_path != null' <<<"$ev" >/dev/null \
    || fail "event: $ev"
  [[ "$(jq -r .text <<<"$ev")" == *"is ready to land: CI passed"*"git push origin $sha:main"* ]] || fail "text: $ev"
}

@test "in an Entire repo land commits and starts no CI wait: the trail's gates decide" {
  git -C "$REPO" remote add origin entire://aws-us-east-2.entire.io/et/acme/widgets
  described "file: add a line"
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "land: $output"
  [ "$(git log -1 --format=%s)" = "file: add a line" ] || fail "subject: $(git log -1 --format=%s)"
  ! grep -q '^hc \|^gh ' "$LOG" || fail "a wait was started or gh asked: $(cat "$LOG")"
  [[ -z "$(ls -A "$INBOX")" ]] || fail "an event: $(ls -A "$INBOX")"
  [[ "$output" == *"no CI wait"*"trail's gates decide"*"entire trail show"* ]] || fail "no word on the gates: $output"
  [[ "$output" == *"git -C $REPO push origin feature"* ]] || fail "no push step for Shep: $output"
}

@test "an interrupted backend probe commits nothing and starts no wait" {
  git -C "$REPO" remote add origin https://origin.cursor.com/git/acme/widgets
  printf '#!/bin/sh\nexit 130\n' >"$BATS_TEST_TMPDIR/bin/origin"
  chmod +x "$BATS_TEST_TMPDIR/bin/origin"
  described
  head="$(git rev-parse HEAD)"
  run land "$REPO"
  [ "$status" -eq 130 ] || fail "want 130: $status $output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "it committed"
  ! grep -q '^hc ' "$LOG" || fail "a wait was started: $(cat "$LOG")"
}

@test "on red CI no event says ready" {
  # Skipped or neutral alone is not a pass.
  for spec in "Lint:completed:success CI:completed:failure" "Lint:completed:success CI:completed:cancelled" \
    CI:completed:skipped CI:completed:neutral; do
    rm -f "$INBOX"/*.json
    # shellcheck disable=SC2086 # one run per word
    runs $spec
    run land --wait "$(git rev-parse HEAD)" "$REPO"
    [ "$status" -eq 0 ] || fail "wait: $output"
    ev="$(event)" || return 1
    jq -e '.land.status == "failed"' <<<"$ev" >/dev/null || fail "$spec: $ev"
    [[ "$(jq -r .text <<<"$ev")" != *ready* && "$(jq -r .text <<<"$ev")" == *"CI did not pass"*"Do not land it"* ]] \
      || fail "$spec text: $ev"
  done
}

@test "a green commit the branch has moved past is not ready" {
  runs CI:completed:success
  tested="$(git rev-parse HEAD)"
  git commit -q --allow-empty -m later
  run land --wait "$tested" "$REPO"
  [ "$status" -eq 0 ] || fail "wait: $output"
  ev="$(event)" || return 1
  jq -e '.land.status == "moved"' <<<"$ev" >/dev/null || fail "$ev"
  [[ "$(jq -r .text <<<"$ev")" != *"is ready"* && "$(jq -r .text <<<"$ev")" == *"Do not land it"* ]] || fail "text: $ev"
}

@test "a run that a newer run of its workflow on the commit superseded does not decide; a cancelled run with nothing newer fails" {
  sha="$(git rev-parse HEAD)"
  for spec in "ready CI:completed:cancelled CI:completed:success" \
    "timeout CI:completed:cancelled CI:in_progress:" \
    "failed CI:completed:cancelled Lint:completed:success" \
    "failed CI:completed:success CI:completed:failure"; do
    rm -f "$INBOX"/*.json
    # shellcheck disable=SC2086 # one run per word
    runs ${spec#* }
    run land --wait "$sha" "$REPO"
    [ "$status" -eq 0 ] || fail "$spec wait: $output"
    ev="$(event)" || return 1
    jq -e --arg want "${spec%% *}" '.land.status == $want' <<<"$ev" >/dev/null || fail "$spec: $ev"
  done
  # The event names the run that decided, not the one it superseded.
  rm -f "$INBOX"/*.json
  runs CI:completed:cancelled CI:completed:success
  run land --wait "$sha" "$REPO"
  jq -e '[.land.runs[].url] == ["https://github.com/o/r/actions/runs/2"]' <<<"$(event)" >/dev/null || fail "runs: $(event)"
}

@test "a CI branch name past ASCII letters, digits and ._/- gets the push in bash's own quoting, said so, in any locale" {
  local name sha lang=C.UTF-8
  # A range like a-z takes é in some locales.
  grep -qx 'en_US.utf8' <<<"$(locale -a 2>/dev/null)" && lang=en_US.utf8
  described
  for name in "it's-ci" "it’s-ci" "café-ci"; do
    runs "CI:completed:success::$name"
    LC_ALL="$lang" run land "$REPO" --ci-branch "$name"
    [ "$status" -eq 0 ] || fail "land $name: $output"
    sha="$(git rev-parse HEAD)"
    [[ "$output" == *"push origin $sha^{commit}:refs/heads/$(printf %q "$name"), so its CI runs on that exact commit (quoted for bash)"* ]] \
      || fail "push $name: $output"
  done
}

@test "a commit pushed for CI under another branch name lands with --ci-branch, and the desk's branch keeps its name" {
  described
  runs "CI:completed:success::feature-restacked"
  run land "$REPO" --ci-branch feature-restacked
  [ "$status" -eq 0 ] || fail "land: $output"
  sha="$(git rev-parse HEAD)"
  [ "$(git symbolic-ref --short HEAD)" = feature ] || fail "the desk's branch changed"
  [[ "$output" == *"git -C $REPO push origin '$sha^{commit}:refs/heads/feature-restacked'"* ]] || fail "no push to the named branch: $output"
  grep -q -- "land --wait $sha --branch feature --ci-branch feature-restacked $REPO" "$LOG" || fail "the wait is not pinned: $(cat "$LOG")"
  grep -q "gh run list --commit $sha --branch feature-restacked --event push" "$LOG" || fail "not read on the named branch: $(cat "$LOG")"
  ev="$(event)" || return 1
  jq -e --arg sha "$sha" '.land.status == "ready" and .land.head == $sha and .land.branch == "feature"' <<<"$ev" >/dev/null || fail "event: $ev"
  [[ "$ev" != *"--delete"* ]] || fail "a named CI branch is the person's to keep: $ev"
  # The moved check reads the desk's branch land named, not the named CI branch or HEAD.
  rm -f "$INBOX"/*.json
  git checkout -qb elsewhere
  git branch -f feature "$(git commit-tree -p "$sha" -m later "$sha^{tree}")"
  run land --wait "$sha" --branch feature --ci-branch feature-restacked "$REPO"
  jq -e '.land.status == "moved" and .land.branch == "feature"' <<<"$(event)" >/dev/null || fail "moved: $(event)"
}

@test "--ci-branch on the trunk or in an Entire repo is refused before any commit or wait" {
  described
  head="$(git rev-parse HEAD)"
  run land "$REPO" --ci-branch main
  [ "$status" -ne 0 ] && [[ "$output" == *"is the trunk"* ]] || fail "took the trunk: $output"
  run land --wait "$head" --ci-branch main "$REPO"
  [ "$status" -ne 0 ] || fail "waited on the trunk: $output"
  git checkout -q main && git checkout -q feature
  for name in -x '@{-1}' ''; do
    run land "$REPO" --ci-branch "$name"
    [ "$status" -ne 0 ] || fail "took $name: $output"
  done
  git remote add origin entire://aws-us-east-2.entire.io/et/acme/widgets
  run land "$REPO" --ci-branch elsewhere
  [ "$status" -ne 0 ] && [[ "$output" == *"Entire"* ]] || fail "took it in an Entire repo: $output"
  runs CI:completed:success
  run land --wait "$head" --ci-branch elsewhere "$REPO"
  [ "$status" -ne 0 ] && [[ "$output" == *"Entire"* ]] || fail "waited in an Entire repo: $output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "a commit was made"
  [[ -z "$(ls -A "$INBOX")" ]] || fail "an event: $(ls -A "$INBOX")"
  ! grep -q '^hc \|^gh ' "$LOG" || fail "a wait was started or gh asked: $(cat "$LOG")"
}

@test "in bercail's own direct repo, --ci-branch outside bercail-land/ is refused before any commit or wait" {
  gated
  described
  head="$(git rev-parse HEAD)"
  run land "$REPO" --ci-branch feature-restacked
  [ "$status" -ne 0 ] && [[ "$output" == *"not under bercail-land/"* ]] || fail "took a work branch for the full wait: $output"
  run land --wait "$head" --full feature --ci-branch feature-restacked "$REPO"
  [ "$status" -ne 0 ] || fail "waited on a work branch for the full wait: $output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "a commit was made"
  [[ -z "$(ls -A "$INBOX")" ]] || fail "an event: $(ls -A "$INBOX")"
  ! grep -q '^hc \|^gh ' "$LOG" || fail "a wait was started or gh asked: $(cat "$LOG")"
}

@test "in bercail's own direct repo, --ci-branch under bercail-land/ waits for ci.yml on the exact commit there" {
  gated
  described
  ref=bercail-land/feature
  runs "CI:completed:success:ci.yml:$ref"
  run land "$REPO" --ci-branch "$ref"
  [ "$status" -eq 0 ] || fail "land: $output"
  sha="$(git rev-parse HEAD)"
  [[ "$output" == *"git -C $REPO push origin '$sha^{commit}:refs/heads/$ref', so the full CI"* ]] || fail "no push to the named ref: $output"
  grep -q "gh run list --repo github.com/simoncrypta/bercail --workflow ci.yml --commit $sha --branch $ref --event push" "$LOG" \
    || fail "ci.yml not read on the named ref: $(cat "$LOG")"
  jq -e '.land.status == "ready" and .land.branch == "feature"' <<<"$(event)" >/dev/null || fail "event: $(event)"
}

@test "a run still going, none at all, or no list from gh when time is up times out, never ready" {
  for spec in running none empty; do
    rm -f "$INBOX"/*.json
    case "$spec" in
      running) runs CI:in_progress: ;;
      none) printf '[]\n' >"$RUNS" ;;
      empty) : >"$RUNS" ;;
    esac
    run land --wait "$(git rev-parse HEAD)" "$REPO"
    [ "$status" -eq 0 ] || fail "$spec wait: $output"
    ev="$(event)" || return 1
    jq -e '.land.status == "timeout"' <<<"$ev" >/dev/null || fail "$spec: $ev"
    [[ "$(jq -r .text <<<"$ev")" == "No CI result for"*"Do not land it yet." ]] || fail "$spec text: $ev"
    [[ "$spec" != none || "$(jq -r .text <<<"$ev")" == *"is the branch pushed to origin"* ]] || fail "no hint to push: $ev"
  done
}

@test "a desk running land is refused, and nothing is committed or waited on" {
  described
  head="$(git rev-parse HEAD)"
  for role in "" autopilot judge shep-bg; do
    BERCAIL_ROLE="$role" run land "$REPO"
    [ "$status" -ne 0 ] || fail "role '$role' landed"
    [[ "$output" == *"landing is Shep's"* ]] || fail "role '$role': $output"
    BERCAIL_ROLE="$role" run land --wait "$head" "$REPO"
    [ "$status" -ne 0 ] || fail "role '$role' started a wait"
  done
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "a commit was made"
  [ ! -s "$LOG" ] || fail "hc or gh ran: $(cat "$LOG")"
}

@test "a stale description is refused before any commit" {
  described
  printf 'more\n' >>file.txt
  git add file.txt
  head="$(git rev-parse HEAD)"
  run land "$REPO"
  [ "$status" -ne 0 ] || fail "landed a stale description"
  [[ "$output" == *"stale"* ]] || fail "$output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "a commit was made"
  [ ! -s "$LOG" ] || fail "hc or gh ran: $(cat "$LOG")"
}

@test "where the policy integrates direct, a trunk that moved past the change is refused before any commit, with /validate on the new base for the desk" {
  direct
  # The local trunk, then origin's as last fetched, one commit past the branch.
  base="$(git rev-parse HEAD)"
  for ref in refs/heads/main refs/remotes/origin/main; do
    described
    git update-ref "$ref" "$(git commit-tree -p "$base" -m later "$(git rev-parse "$base^{tree}")")"
    run land "$REPO"
    [ "$status" -ne 0 ] || fail "$ref: landed on a moved base: $output"
    [[ "$output" == *"the base moved: ${ref#refs/*/} has 1 commit(s)"*"rerun /validate"*"no commit was made"* ]] || fail "$ref: $output"
    [ "$(git rev-parse HEAD)" = "$base" ] || fail "$ref: a commit was made"
    ! git diff --cached --quiet || fail "$ref: the staged change is gone"
    [ ! -s "$LOG" ] || fail "$ref: hc or gh ran: $(cat "$LOG")"
    git update-ref "$ref" "$base"
    git reset -q --hard
  done
}

@test "where the policy integrates direct, a trunk that moves while land reads it is refused, not only warned of" {
  direct
  described
  head="$(git rev-parse HEAD)"
  # git: after the first count of the trunk's commits HEAD is not on, the trunk moves.
  cat >"$BATS_TEST_TMPDIR/bin/git" <<'GIT'
#!/usr/bin/env bash
/usr/bin/git "$@"
rc=$?
if [[ "$*" == *"rev-list --count HEAD..refs/heads/main" && ! -e "$BATS_TEST_TMPDIR/moved" ]]; then
  : >"$BATS_TEST_TMPDIR/moved"
  /usr/bin/git update-ref refs/heads/main "$(/usr/bin/git commit-tree -p main -m later "$(/usr/bin/git rev-parse 'main^{tree}')")"
fi
exit "$rc"
GIT
  chmod +x "$BATS_TEST_TMPDIR/bin/git"
  run land "$REPO"
  [ -e "$BATS_TEST_TMPDIR/moved" ] || fail "the trunk never moved: $output"
  [ "$status" -ne 0 ] || fail "landed on a trunk that moved: $output"
  [[ "$output" == *"refusing to commit: the base moved: main has 1 commit(s)"* ]] || fail "$output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "a commit was made"
  [ ! -s "$LOG" ] || fail "hc or gh ran: $(cat "$LOG")"
}

@test "where the policy integrates direct, a rerun after the commit is refused once the trunk moved past it, and starts no wait" {
  direct
  described
  runs CI:completed:success
  land "$REPO" >/dev/null || fail "first land"
  head="$(git rev-parse HEAD)"
  : >"$LOG"
  git update-ref refs/heads/main "$(git commit-tree -p main -m later "$(git rev-parse 'main^{tree}')")"
  run land "$REPO"
  [ "$status" -ne 0 ] || fail "rerun on a moved base: $output"
  [[ "$output" == *"the base moved: main has 1 commit(s)"* ]] || fail "$output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "a commit was made"
  [ ! -s "$LOG" ] || fail "hc or gh ran: $(cat "$LOG")"
}

# A direct repo where the desk's job bercail-c1 was dispatched stacked on task
# bercail-p1 (open): its branch, feature, is cut from the parent branch's
# stack-base commit $CUT, kept as the parent's head in bercail-c1's task record,
# with the child's own change staged on top. bd answers show from
# $BATS_TEST_TMPDIR/bd/<id>.json.
stacked() {
  direct
  git branch -f main HEAD
  git checkout -qb parent
  printf 'parent\n' >parent.txt
  git add parent.txt && git commit -qm "stack base: parent work, unreviewed"
  CUT="$(git rev-parse HEAD)"
  git branch -qD feature && GIT_COMMITTER_DATE=2026-01-01T00:00:00Z git checkout -qb feature
  mkdir -p "$XDG_STATE_HOME/bercail" "$BATS_TEST_TMPDIR/bd"
  jq -nc --arg p "$(git rev-parse --show-toplevel)" --arg at 2026-01-01T00:00:01Z \
    '{at: $at, path: $p, branch: "feature", issue: "bercail-c1", base: "parent"}' \
    >"$XDG_STATE_HOME/bercail/handoffs.jsonl"
  jq -n --arg h "$CUT" '[{id: "bercail-c1", status: "in_progress", metadata: {bercail_task: {stack: {reason: "asked",
    parents: [{task: "task:bercail-p1", path: "/elsewhere", branch: "parent", head: $h}]}}}}]' >"$BATS_TEST_TMPDIR/bd/bercail-c1.json"
  parent in_progress
  cat >"$BATS_TEST_TMPDIR/bin/bd" <<'EOF'
#!/usr/bin/env bash
[[ "$1" == show && -f "$BATS_TEST_TMPDIR/bd/$2.json" ]] || { printf '{"error":"no issues found matching %s"}\n' "$2"; exit 1; }
cat "$BATS_TEST_TMPDIR/bd/$2.json"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/bd"
  described "file: add a line"
}

# The parent issue's status $1, closed with the reason $2.
parent() { jq -n --arg s "$1" --arg r "${2:-}" '[{id: "bercail-p1", status: $s, close_reason: $r}]' >"$BATS_TEST_TMPDIR/bd/bercail-p1.json"; }

# The desk restacks: HEAD on the trunk's tip, its index as it was, and the description restamped.
restack() {
  git reset -q --soft main
  "$ROOT/bin/bercail" describe stamp >/dev/null || fail "stamp"
}

# The desk restacks early: HEAD on the trunk's tip with only its own change staged.
own_change() {
  git reset -q --soft main && git read-tree main && git add file.txt
  jq --arg t "$(git write-tree)" '.tree = $t' .bercail/validate.json >"$BATS_TEST_TMPDIR/v" && mv "$BATS_TEST_TMPDIR/v" .bercail/validate.json
  "$ROOT/bin/bercail" describe stamp >/dev/null || fail "stamp"
}

# Land is refused before any commit or wait, with the reason $1.
refused() {
  local head index
  head="$(git rev-parse HEAD)" index="$(git write-tree)"
  run land "$REPO"
  [ "$status" -ne 0 ] || fail "landed: $output" || return
  [[ "$output" == *"refusing to commit: bercail-c1 $1"*"no commit was made"* ]] || fail "$output" || return
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "a commit was made" || return
  [ "$(git write-tree)" = "$index" ] || fail "the index changed" || return
  [ ! -s "$LOG" ] || fail "hc or gh ran: $(cat "$LOG")"
}

@test "where the policy integrates direct, a desk stacked on a parent that has not landed is refused by name: as cut, past a moved trunk, restacked early, at the parent's own commit, or with the parent closed unlanded" {
  stacked
  refused "is stacked on bercail-p1, which cannot be shown landed: its head as cut, ${CUT:0:12}, does not merge into main without changing it, and bercail-p1 is not closed as landed there. Land bercail-p1 first" || return
  # The trunk moved on its own: the stack is still what is named.
  base="$(git rev-parse main)"
  git update-ref refs/heads/main "$(git commit-tree -p main -m later "$(git rev-parse 'main^{tree}')")"
  refused "is stacked on bercail-p1, which cannot be shown landed" || return
  git update-ref refs/heads/main "$base"
  # Restacked early: the parent's work is in the staged change. A close that is not a land on the trunk proves nothing.
  restack
  refused "is stacked on bercail-p1, which cannot be shown landed" || return
  parent closed "dropped"
  refused "is stacked on bercail-p1, which cannot be shown landed" || return
  parent closed "Landed on main as ${CUT:0:7}"
  refused "is stacked on bercail-p1, which cannot be shown landed" || return
  # A parent issue bd does not know.
  rm "$BATS_TEST_TMPDIR/bd/bercail-p1.json"
  refused "is stacked on bercail-p1, which cannot be shown landed" || return
  # Nothing of its own: the parent's commit itself, described as HEAD's tree.
  parent in_progress
  git reset -q --hard "$CUT"
  jq --arg t "$(git write-tree)" '.tree = $t' .bercail/validate.json >"$BATS_TEST_TMPDIR/v" && mv "$BATS_TEST_TMPDIR/v" .bercail/validate.json
  "$ROOT/bin/bercail" describe stamp >/dev/null || fail "stamp"
  refused "is stacked on bercail-p1, which cannot be shown landed"
}

# The desk's handoff line, updated by jq with the arguments given.
handoff() { jq -c "$@" "$XDG_STATE_HOME/bercail/handoffs.jsonl" >"$BATS_TEST_TMPDIR/h" && mv "$BATS_TEST_TMPDIR/h" "$XDG_STATE_HOME/bercail/handoffs.jsonl"; }

@test "where the policy integrates direct, a desk handoff-spawn cut from another local branch, with no dispatch record of a stack, is refused until the cut it recorded is on the trunk" {
  stacked
  # bd has bercail-c1 without dispatch's task record, then has no bercail-c1.
  jq -n '[{id: "bercail-c1", status: "in_progress"}]' >"$BATS_TEST_TMPDIR/bd/bercail-c1.json"
  handoff --arg c "$CUT" '. + {cut: $c, parent: "parent"}'
  refused "is stacked on parent, which cannot be shown landed: its head as cut, ${CUT:0:12}" || return
  rm "$BATS_TEST_TMPDIR/bd/bercail-c1.json"
  refused "is stacked on parent" || return
  jq -n '[{id: "bercail-c1", status: "in_progress"}]' >"$BATS_TEST_TMPDIR/bd/bercail-c1.json"
  # A line that names no local parent (a commit, tag or remote base), or dispatch's record without a stack, is no stack.
  runs CI:completed:success
  for update in 'del(.parent)' '. + {parent: "main"}' 'del(.cut, .parent) | .base = "main"'; do
    handoff "$update"
    run land "$REPO"
    [ "$status" -eq 0 ] || fail "$update: $output" || return
    git reset -q --soft HEAD^
    handoff --arg c "$CUT" '. + {base: "parent", cut: $c, parent: "parent"}'
  done
  jq -n '[{id: "bercail-c1", status: "in_progress", metadata: {bercail_task: {v: 2}}}]' >"$BATS_TEST_TMPDIR/bd/bercail-c1.json"
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "Not stacked record: $output"
  git reset -q --soft HEAD^
  jq -n '[{id: "bercail-c1", status: "in_progress"}]' >"$BATS_TEST_TMPDIR/bd/bercail-c1.json"
  : >"$LOG"
  # The parent lands: the recorded cut is on the trunk.
  git branch -f main "$CUT"
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "after the parent landed: $output"
}

@test "where the policy integrates direct, a desk on a handoff line from before the cut was recorded is checked at its branch's creation entry from before that line, whatever its bare base names today" {
  stacked
  jq -n '[{id: "bercail-c1", status: "in_progress"}]' >"$BATS_TEST_TMPDIR/bd/bercail-c1.json"
  refused "was cut from parent at ${CUT:0:12}, which does not merge into main without changing it, and its handoff line is too old to say whether parent was a branch" || return
  # The parent branch gone and a tag of its name on the trunk: still checked, by its cut.
  git branch -qD parent && git tag parent main
  refused "was cut from parent at ${CUT:0:12}" || return
  handoff '.base = "refs/heads/parent"'
  refused "was cut from parent at ${CUT:0:12}, which does not merge into main without changing it (an old handoff line)" || return
  # A literal tag or remote ref, or a commit, is no parent.
  runs CI:completed:success
  for base in refs/tags/parent refs/remotes/origin/parent "$CUT"; do
    handoff --arg b "$base" '.base = $b'
    run land "$REPO"
    [ "$status" -eq 0 ] || fail "$base: $output" || return
    git reset -q --soft HEAD^
  done
  handoff '.base = "parent"'
  # The parent's work lands on the trunk: only the child's change is committed.
  git branch -f main "$CUT"
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "the cut on the trunk: $output"
  [ "$(git diff --name-only main HEAD)" = file.txt ] || fail "the commit holds more than the child's change: $(git diff --name-only main HEAD)"
  git reset -q --soft HEAD^
  git branch -f main "$(git rev-parse "$CUT^")"
  # Restacked early, then the branch made again on the trunk, the parent's work still staged, in the second of
  # its handoff line or later: its creation entry is not the cut. Nor is any, on a line with no time.
  git reset -q --soft main
  git checkout -q --detach && git branch -qD feature && GIT_COMMITTER_DATE=2026-01-01T00:00:01Z git checkout -qb feature
  "$ROOT/bin/bercail" describe stamp >/dev/null || fail "stamp"
  : >"$LOG"
  for update in . '.at = "2000-01-01T00:00:00Z"' 'del(.at)'; do
    handoff "$update"
    refused "was cut from parent, as its handoff records, and neither a task record, the handoff line nor a creation entry of feature from before that line says at what commit" || return
  done
  # Created long ago and restacked early: the creation entry expires, and the reset left is no cut.
  handoff '.at = "2026-01-01T00:00:01Z"'
  git checkout -q --detach && git branch -qD feature
  GIT_COMMITTER_DATE="2000-01-01T00:00:00Z" git checkout -qb feature "$CUT"
  git reset -q --soft main
  git reflog expire --expire=2001-01-01 --expire-unreachable=2001-01-01 refs/heads/feature
  [[ "$(git reflog show --format=%gs refs/heads/feature)" == "reset: moving to main" ]] || fail "reflog: $(git reflog show --format=%gs refs/heads/feature)"
  "$ROOT/bin/bercail" describe stamp >/dev/null || fail "stamp"
  : >"$LOG"
  refused "was cut from parent, as its handoff records, and neither a task record, the handoff line nor a creation entry"
}

@test "where the policy integrates direct, a stacked desk lands, restacked, once its parent closed as landed on a commit the trunk has, changed after the cut" {
  stacked
  # The parent landed changed (a review fix), as a commit of its own.
  printf 'parent, reviewed\n' >"$BATS_TEST_TMPDIR/blob"
  landed="$(git commit-tree -p main -m "parent: its own commit" "$(git ls-tree main | { cat; printf '100644 blob %s\tparent.txt\n' "$(git hash-object -w "$BATS_TEST_TMPDIR/blob")"; } | git mktree)")"
  git update-ref refs/heads/main "$landed"
  parent closed "Landed on main as ${landed:0:7} (Simon's LGTM)"
  git reset -q --soft main
  git reset -q -- parent.txt
  jq --arg t "$(git write-tree)" '.tree = $t' .bercail/validate.json >"$BATS_TEST_TMPDIR/v" && mv "$BATS_TEST_TMPDIR/v" .bercail/validate.json
  "$ROOT/bin/bercail" describe stamp >/dev/null || fail "stamp"
  runs CI:completed:success
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "land after the parent landed: $output"
  [ "$(git rev-parse HEAD^)" = "$landed" ] || fail "not committed on the trunk"
  [ "$(git diff --name-only HEAD^ HEAD)" = file.txt ] || fail "the commit holds more than the child's change: $(git diff --name-only HEAD^ HEAD)"
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "rerun: $output"
  [[ "$output" == *"no new commit"* ]] || fail "$output"
}

# A trunk commit on main with FILE (relative) set to the text $2, on the parent $3 (main).
on_trunk() {
  local blob
  blob="$(printf '%s' "$2" | git hash-object -w --stdin)"
  git update-ref refs/heads/main "$(git commit-tree -p "${3:-main}" -m "trunk: $1" \
    "$(git ls-tree "${3:-main}" | grep -v "	$1\$" | { cat; printf '100644 blob %s\t%s\n' "$blob" "$1"; } | git mktree)")"
}

# The task record pins $1 as the parent's head.
pinned() { jq --arg h "$1" '.[0].metadata.bercail_task.stack.parents[0].head = $h' "$BATS_TEST_TMPDIR/bd/bercail-c1.json" >"$BATS_TEST_TMPDIR/r" && mv "$BATS_TEST_TMPDIR/r" "$BATS_TEST_TMPDIR/bd/bercail-c1.json"; }

@test "where the policy integrates direct, a parent whose work the trunk does not hold exactly is not shown landed: a near patch, or a merge with its own resolution" {
  stacked
  base="$(git rev-parse main)"
  # Patch ids ignore whitespace, even in a string.
  pinned "$(git commit-tree -p "$base" -m parent "$(git ls-tree "$base" | { cat; printf '100644 blob %s\tp.py\n' "$(printf 'print("hello world")\n' | git hash-object -w --stdin)"; } | git mktree)")"
  on_trunk p.py 'print("helloworld")
'
  own_change
  refused "is stacked on bercail-p1" || return
  # The trunk merged both sides of the parent's merge, not its resolution.
  git update-ref refs/heads/main "$base"
  on_trunk a.txt 'a
' "$base" && a="$(git rev-parse main)"
  on_trunk b.txt 'b
' "$base" && b="$(git rev-parse main)"
  git update-ref refs/heads/main "$(git commit-tree -p "$a" -p "$b" -m merge "$(git ls-tree "$a" | { cat; git ls-tree "$b" | grep '	b.txt$'; } | git mktree)")"
  pinned "$(git commit-tree -p "$a" -p "$b" -m "parent: resolved" "$(git ls-tree main | { cat; printf '100644 blob %s\tresolution.txt\n' "$(printf 'r\n' | git hash-object -w --stdin)"; } | git mktree)")"
  own_change
  refused "is stacked on bercail-p1"
}

@test "where the policy integrates direct, a stacked desk lands once its parent's work merges into a moved trunk without changing it, as a cherry-pick puts it there" {
  stacked
  printf '1\n2\n3\n4\n5\n6\n' >lines.txt && git add lines.txt
  base="$(git rev-parse main)"
  git update-ref refs/heads/main "$(git commit-tree -p "$base" -m lines "$(git ls-tree "$base" | { cat; printf '100644 blob %s\tlines.txt\n' "$(git hash-object -w lines.txt)"; } | git mktree)")"
  printf '1\n2\n3\n4\n5\nsix\n' >lines.txt && git add lines.txt
  pinned "$(git commit-tree -p main -m "parent: line 6" "$(git ls-tree main | grep -v '	lines.txt$' | { cat; printf '100644 blob %s\tlines.txt\n' "$(git hash-object -w lines.txt)"; } | git mktree)")"
  on_trunk lines.txt '1
2
3
four
5
6
'
  # The parent cherry-picked onto the moved trunk.
  on_trunk lines.txt '1
2
3
four
5
six
'
  git reset -q --soft main
  git checkout -q main -- lines.txt
  jq --arg t "$(git write-tree)" '.tree = $t' .bercail/validate.json >"$BATS_TEST_TMPDIR/v" && mv "$BATS_TEST_TMPDIR/v" .bercail/validate.json
  "$ROOT/bin/bercail" describe stamp >/dev/null || fail "stamp"
  runs CI:completed:success
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "land: $output"
}

@test "where the policy integrates direct, a stacked desk lands while its parent's issue is open once the parent's head as cut is on the trunk, as it is or as the same patch" {
  stacked
  runs CI:completed:success
  base="$(git rev-parse main)"
  git branch -f main "$CUT"
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "land on the parent's head: $output"
  [ "$(git rev-parse HEAD^)" = "$CUT" ] || fail "not committed on the parent's head"
  # The same patch in another commit, and the desk restacked on it.
  git reset -q --soft "$CUT"
  git update-ref refs/heads/main "$(git commit-tree -p "$base" -m "parent: its own commit" "$(git rev-parse "$CUT^{tree}")")"
  restack
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "land on the parent's patch: $output"
  [ "$(git rev-parse HEAD^)" = "$(git rev-parse main)" ] || fail "not committed on the trunk"
  [ "$(git diff --name-only HEAD^ HEAD)" = file.txt ] || fail "the commit holds more than the child's change"
}

@test "a PR branch whose trunk moved is committed with a warning and waited on: the PR's merge checks it" {
  base="$(git rev-parse HEAD)"
  # No policy (the default), then integrate = "pr".
  for policy in "" 'integrate = "pr"'; do
    mkdir -p .bercail
    printf '%s\n' "$policy" >.bercail/policy.toml
    described
    runs CI:completed:success
    git update-ref refs/heads/main "$(git commit-tree -p "$base" -m later "$(git rev-parse "$base^{tree}")")"
    run land "$REPO"
    [ "$status" -eq 0 ] || fail "${policy:-default}: refused: $output"
    [[ "$output" == *"warn: the base moved: main has 1 commit(s)"* ]] || fail "${policy:-default}: no warning: $output"
    [ "$(git rev-parse HEAD^)" = "$base" ] || fail "${policy:-default}: no commit was made"
    grep -q '^hc run' "$LOG" || fail "${policy:-default}: no wait started: $(cat "$LOG")"
    git reset -q --hard "$base"
    git update-ref refs/heads/main "$base"
    : >"$LOG"
  done
}

# The trunk gets a commit of its own, and the desk merges it into feature, uncommitted.
merged() {
  git branch -f main HEAD
  git checkout -q main
  printf 'trunk\n' >trunk.txt && git add trunk.txt && git commit -qm trunk
  git checkout -q feature
  git merge -q --no-commit --no-ff main
}

@test "where the policy integrates direct, a staged merge of the trunk's tip lands as one commit on that tip, with the merge's exact tree" {
  direct
  merged
  described
  tree="$(git write-tree)"
  runs CI:completed:success
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "refused: $output"
  [[ "$output" != *"base moved"* ]] || fail "called the base moved: $output"
  [ "$(git log -1 --format=%P)" = "$(git rev-parse main)" ] || fail "not one commit on the trunk's tip: $(git log --format='%H %P' -1)"
  [ "$(git rev-parse 'HEAD^{tree}')" = "$tree" ] || fail "not the merge's tree"
  [[ "$output" == *"lands as one commit on its tip"* ]] || fail "no word of the flattening: $output"
  [ "$(git log -1 --format=%s)" = "file: add a line" ] || fail "subject: $(git log -1 --format=%s)"
  [ -z "$(git rev-list --merges main..HEAD)" ] || fail "a merge commit is on the branch"
  [ ! -e .git/MERGE_HEAD ] || fail "the merge is still under way"
  # A rerun, as after a wait that could not start, makes no second commit.
  sha="$(git rev-parse HEAD)"
  rm -f "$INBOX"/*.json
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "rerun: $output"
  [[ "$output" == *"no new commit"* ]] || fail "rerun: $output"
  [ "$(git rev-parse HEAD)" = "$sha" ] || fail "the rerun made a commit"
}

@test "where the policy integrates direct, a merge of the trunk's tip that land committed before is flattened onto that tip on a rerun" {
  direct
  merged
  described
  tree="$(git write-tree)"
  git commit -q -F - <<<"file: add a line"
  [ -n "$(git rev-list --merges main..HEAD)" ] || fail "setup: no merge commit"
  runs CI:completed:success
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "refused: $output"
  [[ "$output" != *"no new commit"* ]] || fail "waited on the merge commit: $output"
  [ "$(git log -1 --format=%P)" = "$(git rev-parse main)" ] || fail "not one commit on the trunk's tip: $(git log --format='%H %P' -1)"
  [ "$(git rev-parse 'HEAD^{tree}')" = "$tree" ] || fail "not the merge's tree"
  jq -e --arg sha "$(git rev-parse HEAD)" '.land.head == $sha' <<<"$(event)" >/dev/null || fail "the wait is not on the flat commit"
}

@test "where the policy integrates direct, a committed merge with more staged on top and described from that merge is refused: the flat commit would carry what was not described" {
  direct
  merged
  described
  git commit -q -F - <<<"file: add a line"
  head="$(git rev-parse HEAD)"
  described "file: one more line"
  [ "$(sed -n 's/^base: //p' .bercail/description.md)" = "$head" ] || fail "setup: not described from the merge"
  run land "$REPO"
  [ "$status" -ne 0 ] || fail "squashed an undescribed merge into the new commit: $output"
  [[ "$output" == *"measured from ${head:0:12}, not main's tip"*"git reset --soft $(git rev-parse --short=12 main)"*"nothing was committed"* ]] || fail "$output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "HEAD moved"
  ! git diff --cached --quiet || fail "the staged change is gone"
  [ ! -s "$LOG" ] || fail "hc or gh ran: $(cat "$LOG")"
}

@test "where the policy integrates direct, a committed merge of another branch is refused before any commit, never flattened" {
  direct
  git branch -f main HEAD
  git checkout -qb side
  printf 'side\n' >side.txt && git add side.txt && git commit -qm side
  git checkout -q feature
  git merge -q --no-ff -m 'merge side' side
  head="$(git rev-parse HEAD)"
  described
  run land "$REPO"
  [ "$status" -ne 0 ] || fail "landed a branch with a merge of another branch: $output"
  [[ "$output" == *"a merge commit other than HEAD's merge of main's tip"*"nothing was committed"* ]] || fail "$output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "HEAD moved"
  ! git diff --cached --quiet || fail "the staged change is gone"
  [ ! -s "$LOG" ] || fail "hc or gh ran: $(cat "$LOG")"
}

@test "where the policy integrates direct, a commit a hook changed is undone, with or without a merge, and starts no wait" {
  direct
  # pre-commit: a formatter that rewrites the staged file.
  printf '#!/bin/sh\nprintf formatted >file.txt && git add file.txt\n' >.git/hooks/pre-commit && chmod +x .git/hooks/pre-commit
  head="$(git rev-parse HEAD)"
  described
  run land "$REPO"
  [ "$status" -ne 0 ] || fail "plain: landed what the hook made: $output"
  [[ "$output" == *"a hook changed it"*"no CI wait was started"* ]] || fail "plain: $output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "plain: the commit stayed"
  [ "$(git show :file.txt)" = formatted ] || fail "plain: the hook's change is not staged"
  [ ! -s "$LOG" ] || fail "plain: hc or gh ran: $(cat "$LOG")"
  git reset -q --hard
  merged
  head="$(git rev-parse HEAD)"
  described
  run land "$REPO"
  [ "$status" -ne 0 ] || fail "merge: landed what the hook made: $output"
  [[ "$output" == *"a hook changed it"*"no CI wait was started"* ]] || fail "merge: $output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "merge: HEAD is not the desk's"
  [ "$(cat .git/MERGE_HEAD)" = "$(git rev-parse main)" ] || fail "merge: the merge is gone"
  [ ! -s "$LOG" ] || fail "merge: hc or gh ran: $(cat "$LOG")"
}

@test "where the policy integrates direct, a merge of anything but the trunk's tip is refused before any commit, and the merge is left as it was" {
  direct
  git branch -f main HEAD
  git checkout -qb side
  printf 'side\n' >side.txt && git add side.txt && git commit -qm side
  git checkout -q feature
  head="$(git rev-parse HEAD)"
  git merge -q --no-commit --no-ff side
  described
  run land "$REPO"
  [ "$status" -ne 0 ] || fail "landed a merge of another branch: $output"
  [[ "$output" == *"merging something other than main's tip"*"nothing was committed"* ]] || fail "$output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "HEAD moved"
  [ "$(cat .git/MERGE_HEAD)" = "$(git rev-parse side)" ] || fail "the merge is gone"
  [ ! -s "$LOG" ] || fail "hc or gh ran: $(cat "$LOG")"
}

@test "where the policy integrates direct, a commit that fails after the flattening puts the desk's merge back as it was" {
  direct
  merged
  described
  head="$(git rev-parse HEAD)" tree="$(git write-tree)" desc="$(cat .bercail/description.md)"
  # As rerere leaves a resolved conflict; ending the merge removes it.
  printf 'rr\n' >.git/MERGE_RR
  printf '#!/bin/sh\nexit 1\n' >.git/hooks/pre-commit && chmod +x .git/hooks/pre-commit
  run land "$REPO"
  [ "$status" -ne 0 ] || fail "landed past a refusing hook: $output"
  [[ "$output" == *"git commit failed"* ]] || fail "$output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "HEAD is not the desk's: $(git rev-parse HEAD)"
  [ "$(cat .git/MERGE_HEAD)" = "$(git rev-parse main)" ] || fail "the merge is gone"
  [ "$(git write-tree)" = "$tree" ] || fail "the staged tree changed"
  [ "$(cat .bercail/description.md)" = "$desc" ] || fail "the description changed"
  [ "$(cat .git/MERGE_RR)" = rr ] || fail "the rerere record is gone"
  [ ! -s "$LOG" ] || fail "hc or gh ran: $(cat "$LOG")"
}

@test "where the policy integrates direct, a staged merge whose tree is the trunk's own tip is refused: nothing to land" {
  direct
  git branch -f main HEAD
  # Both sides make the same edit, so the merge's tree is the trunk tip's.
  printf 'same\n' >>file.txt && git commit -qam same
  head="$(git rev-parse HEAD)"
  git checkout -q main
  printf 'same\n' >>file.txt && git commit -qam 'same on the trunk'
  git checkout -q feature
  git merge -q --no-commit --no-ff main
  [ "$(git write-tree)" = "$(git rev-parse 'main^{tree}')" ] || fail "setup: the merge is not the trunk's tree"
  jq -n --arg t "$(git write-tree)" \
    '{tree: $t, checks: [{kind: "test", command: "bash tests/run.sh", exit_code: 0, evidence: "all passed"}]}' >.bercail/validate.json
  printf -- '---\ntitle: merge the trunk\n---\nBrings the branch onto the trunk.\n\nValidation: bash tests/run.sh passed.\n' >.bercail/description.md
  "$ROOT/bin/bercail" describe stamp >/dev/null || fail "stamp"
  run land "$REPO"
  [ "$status" -ne 0 ] || fail "landed nothing: $output"
  [[ "$output" == *"main already has this change"*"nothing was committed"* ]] || fail "$output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "HEAD moved"
  [ -e .git/MERGE_HEAD ] || fail "the merge is gone"
  [ ! -s "$LOG" ] || fail "hc or gh ran: $(cat "$LOG")"
}

@test "on a PR branch, a staged merge of the trunk whose tree is HEAD's is still committed as the merge, never taken as already landed" {
  git branch -f main HEAD
  # Both sides make the same edit, so the merge's tree is HEAD's.
  printf 'same\n' >>file.txt && git commit -qam same
  base="$(git rev-parse HEAD)"
  git checkout -q main
  printf 'same\n' >>file.txt && git commit -qam 'same on the trunk'
  git checkout -q feature
  git merge -q --no-commit --no-ff main
  [ "$(git write-tree)" = "$(git rev-parse 'HEAD^{tree}')" ] || fail "the merge changed the tree"
  mkdir -p .bercail
  jq -n --arg t "$(git write-tree)" \
    '{tree: $t, checks: [{kind: "test", command: "bash tests/run.sh", exit_code: 0, evidence: "all passed"}]}' >.bercail/validate.json
  printf -- '---\ntitle: merge the trunk\n---\nBrings the branch onto the trunk.\n\nValidation: bash tests/run.sh passed.\n' >.bercail/description.md
  "$ROOT/bin/bercail" describe stamp >/dev/null || fail "stamp"
  runs CI:completed:success
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "refused: $output"
  [[ "$output" != *"no new commit"* ]] || fail "took the merge as landed: $output"
  [ "$(git rev-parse HEAD^1) $(git rev-parse HEAD^2)" = "$base $(git rev-parse main)" ] || fail "not the merge: $(git log --format='%H %P' -1)"
}

@test "a described change on the trunk itself is refused: it has no branch CI to wait for" {
  git checkout -q main
  described
  head="$(git rev-parse HEAD)"
  run land "$REPO"
  [ "$status" -ne 0 ] || fail "landed on main"
  [[ "$output" == *"is on main itself"* ]] || fail "$output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "a commit was made"
  [ ! -s "$LOG" ] || fail "hc or gh ran: $(cat "$LOG")"
}

@test "a rerun after the commit waits on HEAD without a second commit" {
  described
  runs CI:completed:success
  land "$REPO" >/dev/null || fail "first land"
  head="$(git rev-parse HEAD)"
  rm -f "$INBOX"/*.json
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "rerun: $output"
  [[ "$output" == *"no new commit"* ]] || fail "$output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "a second commit was made"
  jq -e '.land.status == "ready"' <<<"$(event)" >/dev/null || fail "no ready event on the rerun"
}

@test "in bercail's own direct repo, land prints a push of the exact commit to its own land ref and waits for ci.yml there" {
  gated
  described
  runs CI:completed:success:ci.yml
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "land: $output"
  sha="$(git rev-parse HEAD)"
  ref="bercail-land/feature/$sha"
  [[ "$output" == *"git -C $REPO push origin '$sha^{commit}:refs/heads/$ref'"* ]] || fail "no land ref push: $output"
  [[ "$output" != *"push origin feature"* ]] || fail "told to push the work branch: $output"
  grep -q -- "land --wait $sha --full feature $REPO" "$LOG" || fail "the wait is not pinned: $(cat "$LOG")"
  grep -q "gh run list --repo github.com/simoncrypta/bercail --commit $sha --branch $ref --event push" "$LOG" || fail "all runs not read on the land ref: $(cat "$LOG")"
  grep -q "gh run list --repo github.com/simoncrypta/bercail --workflow ci.yml --commit $sha --branch $ref --event push" "$LOG" || fail "ci.yml not read on the land ref: $(cat "$LOG")"
  ! grep -q -- "--branch feature" "$LOG" || fail "read the work branch's runs: $(cat "$LOG")"
  ev="$(event)" || return 1
  jq -e --arg sha "$sha" '.land.status == "ready" and .land.head == $sha and .land.branch == "feature"' <<<"$ev" >/dev/null || fail "event: $ev"
  [[ "$(jq -r .text <<<"$ev")" == *"git push origin $sha:main), then delete its CI ref." ]] || fail "text: $ev"
  # The line Shep receives writes the delete whole, and the guard reads it as its leased delete of that ref.
  need node
  line="$(node --input-type=module -e '
    const { eventLine } = await import(process.argv[1]);
    console.log(eventLine(JSON.parse(process.argv[2])));' "$ROOT/shep/pi/inbox.ts" "$ev")"
  cmd="${line#*alone in its message, which goes to a guard card: }"
  cmd="${cmd%% \[event *}"
  [[ "$cmd" == "git -C $REPO push --force-with-lease=refs/heads/$ref:$sha origin :refs/heads/$ref" ]] || fail "line: $line"
  node --input-type=module -e '
    const g = await import(process.argv[1]);
    const op = g.guardOperation(process.argv[2], "/", process.env.HOME);
    const want = { kind: "push", dir: process.argv[3], remote: "origin", refspecs: [], deletes: [{ ref: process.argv[4], old: process.argv[5] }] };
    if (JSON.stringify(op) !== JSON.stringify(want)) throw new Error(JSON.stringify(op));' \
    "$ROOT/bstack/pi/extensions/guard.ts" "$cmd" "$REPO" "refs/heads/$ref" "$sha" || fail "the guard does not read it as its delete: $cmd"
}

@test "in bercail's own direct repo, only ci.yml passing on the land ref is ready: not the work branch's subset, another workflow, a run of another commit or branch, or ci.yml absent, queued or red" {
  gated
  git commit -q --allow-empty -m change
  sha="$(git rev-parse HEAD)"
  ref="bercail-land/feature/$sha"
  for spec in "timeout CI:completed:success:ci.yml:feature" \
    "timeout Deps:completed:success:deps.yml:$ref" \
    "timeout CI:completed:success:other.yml:$ref" \
    "timeout Deps:completed:success:deps.yml:$ref CI:queued::ci.yml:$ref" \
    "timeout CI:completed:success:ci.yml:$ref:$ref:$(git rev-parse HEAD^)" \
    "timeout CI:completed:success:ci.yml:$ref:feature:$sha" \
    "failed Deps:completed:success:deps.yml:$ref CI:completed:failure:ci.yml:$ref"; do
    rm -f "$INBOX"/*.json
    want="${spec%% *}"
    # shellcheck disable=SC2086 # one run per word
    runs ${spec#* }
    run land --wait "$sha" --full feature "$REPO"
    [ "$status" -eq 0 ] || fail "$spec wait: $output"
    ev="$(event)" || return 1
    jq -e --arg want "$want" '.land.status == $want' <<<"$ev" >/dev/null || fail "$spec: $ev"
  done
  # A branch that moved past the green commit is moved, as on the branch wait.
  rm -f "$INBOX"/*.json
  runs "CI:completed:success:ci.yml:$ref"
  git commit -q --allow-empty -m later
  run land --wait "$sha" --full feature "$REPO"
  jq -e '.land.status == "moved"' <<<"$(event)" >/dev/null || fail "moved: $(event)"
}

@test "a run GitHub's filtered search misses is read from the latest runs, on the exact commit, ref and workflow only" {
  export UNINDEXED=1
  old="$(git rev-parse HEAD)"
  git commit -q --allow-empty -m change
  sha="$(git rev-parse HEAD)"
  for spec in "ready CI:completed:success::feature:feature:$sha" \
    "failed CI:completed:success::feature:feature:$sha CI:completed:failure::feature:feature:$sha" \
    "timeout CI:completed:success::other:other:$sha" \
    "timeout CI:completed:success::feature:feature:$old"; do
    rm -f "$INBOX"/*.json
    # shellcheck disable=SC2086 # one run per word
    runs ${spec#* }
    run land --wait "$sha" "$REPO"
    [ "$status" -eq 0 ] || fail "$spec wait: $output"
    jq -e --arg want "${spec%% *}" '.land.status == $want' <<<"$(event)" >/dev/null || fail "$spec: $(event)"
  done
  # bercail's own full wait: ci.yml on the land ref.
  gated
  sha="$(git rev-parse HEAD)"
  ref="bercail-land/feature/$sha"
  for spec in "ready CI:completed:success:ci.yml:$ref:$ref:$sha" \
    "failed CI:completed:success:ci.yml:$ref:$ref:$sha CI:completed:failure:ci.yml:$ref:$ref:$sha" \
    "timeout CI:completed:success:other.yml:$ref:$ref:$sha" \
    "timeout CI:completed:success:ci.yml:$ref:$ref:$old" \
    "timeout CI:completed:success:ci.yml:feature:feature:$sha"; do
    rm -f "$INBOX"/*.json
    # shellcheck disable=SC2086 # one run per word
    runs ${spec#* }
    run land --wait "$sha" --full feature "$REPO"
    [ "$status" -eq 0 ] || fail "$spec wait: $output"
    jq -e --arg want "${spec%% *}" '.land.status == $want' <<<"$(event)" >/dev/null || fail "$spec: $(event)"
  done
}

@test "the latest runs decide only when they hold every run of the commit, each as its check suite shows it" {
  export UNINDEXED=1
  git commit -q --allow-empty -m change
  sha="$(git rev-parse HEAD)"
  wait_for() {
    rm -f "$INBOX"/*.json
    run land --wait "$sha" "$@" "$REPO"
    [ "$status" -eq 0 ] || fail "$want wait: $output"
    jq -e --arg want "$want" '.land.status == $want' <<<"$(event)" >/dev/null || fail "want $want: $(event)"
  }
  # A red run, a green one of another workflow, then 99 of another branch: the latest 100 hold the green one only.
  runs "A:completed:failure::feature:feature:$sha" "B:completed:success::feature:feature:$sha"
  others 99 after
  want="timeout" wait_for
  # Behind 98 older runs, the latest 100 hold both.
  runs "A:completed:failure::feature:feature:$sha" "B:completed:success::feature:feature:$sha"
  others 98 before
  want=failed wait_for
  runs "A:completed:success::feature:feature:$sha" "B:completed:success::feature:feature:$sha"
  others 98 before
  want=ready wait_for
  # The filtered search still shows attempt 1 green; the latest runs show its attempt 2 red.
  unset UNINDEXED
  runs "A:completed:failure::feature:feature:$sha"
  jq '.[0] += {attempt: 2, filtered: {attempt: 1, conclusion: "success"}}' "$RUNS" >"$RUNS.tmp" && mv "$RUNS.tmp" "$RUNS"
  want=failed wait_for
  # The latest runs still show attempt 1 green, and its suite, read after them, is red or running again:
  # the filtered search decides alone, and with nothing there, it is never ready.
  runs "A:completed:success::feature:feature:$sha"
  jq '.[0] += {suite: {conclusion: "failure"}, filtered: {attempt: 2, conclusion: "failure"}}' "$RUNS" >"$RUNS.tmp" && mv "$RUNS.tmp" "$RUNS"
  want=failed wait_for
  export UNINDEXED=1
  want="timeout" wait_for
  jq '.[0] += {suite: {status: "in_progress", conclusion: null}}' "$RUNS" >"$RUNS.tmp" && mv "$RUNS.tmp" "$RUNS"
  want="timeout" wait_for
  # A red run whose suite says green is not made green.
  runs "A:completed:failure::feature:feature:$sha"
  jq '.[0] += {suite: {conclusion: "success"}}' "$RUNS" >"$RUNS.tmp" && mv "$RUNS.tmp" "$RUNS"
  want="timeout" wait_for
  # A red run on the branch, 99 on other branches, then a green one: the commit has more suites than one page shows.
  local -a many=("A:completed:failure::feature:feature:$sha")
  for i in $(seq 99); do many+=("O$i:completed:success::b$i:b$i:$sha"); done
  runs "${many[@]}" "B:completed:success::feature:feature:$sha"
  want="timeout" wait_for
  # bercail's full wait: the filtered search shows only a green A, and the latest 100 a newer red A and a
  # green ci.yml, without the first A. Neither has them all, and ci.yml read alone does not make it ready.
  gated
  sha="$(git rev-parse HEAD)"
  ref="bercail-land/feature/$sha"
  runs "A:completed:success:a.yml:$ref:$ref:$sha" "A:completed:failure:a.yml:$ref:$ref:$sha" "CI:completed:success:ci.yml:$ref:$ref:$sha"
  unlisted '.[1:]'
  others 98 after
  want="timeout" wait_for --full feature
}

@test "in bercail's own direct repo, a candidate that deletes ci.yml or says integrate = pr still waits for ci.yml on its land ref" {
  gated
  # The desk's own copy of the policy, in a worktree of its own.
  git checkout -q main
  git worktree add -q "$BATS_TEST_TMPDIR/desk" feature
  cd "$BATS_TEST_TMPDIR/desk" || return 1
  git rm -q .github/workflows/ci.yml
  printf 'integrate = "pr"\n' >.bercail/policy.toml
  git add -f .bercail/policy.toml
  described
  runs Deps:completed:success:deps.yml
  run land "$BATS_TEST_TMPDIR/desk"
  [ "$status" -eq 0 ] || fail "land: $output"
  [[ "$output" == *"push origin '$(git rev-parse HEAD)^{commit}:refs/heads/bercail-land/feature/"* ]] || fail "no land ref push: $output"
  jq -e '.land.status == "timeout"' <<<"$(event)" >/dev/null || fail "not gated on ci.yml: $(event)"
}

@test "in bercail's own direct repo, a wait without --full is refused, never an ordinary green; --full anywhere else is refused" {
  gated
  git commit -q --allow-empty -m change
  sha="$(git rev-parse HEAD)"
  runs CI:completed:success
  run land --wait "$sha" "$REPO"
  [ "$status" -ne 0 ] || fail "waited on the work branch: $output"
  [[ "$output" == *"--full"* ]] || fail "$output"
  for args in "--full ../x" "--full -x" "--full"; do
    # shellcheck disable=SC2086 # the options as words
    run land --wait "$sha" $args "$REPO"
    [ "$status" -ne 0 ] || fail "took $args: $output"
  done
  run land --full feature "$REPO"
  [ "$status" -ne 0 ] || fail "took --full without --wait: $output"
  git remote set-url origin https://github.com/acme/widgets.git
  run land --wait "$sha" --full feature "$REPO"
  [ "$status" -ne 0 ] || fail "took --full in another repo: $output"
  [[ -z "$(ls -A "$INBOX")" ]] || fail "an event: $(ls -A "$INBOX")"
  ! grep -q '^gh ' "$LOG" || fail "gh was asked: $(cat "$LOG")"
}

@test "another direct repo, or bercail fetched from but pushed elsewhere, waits on a land ref of the commit, never the desk's branch" {
  for remote in https://github.com/acme/widgets.git fork; do
    git reset -q --hard "$(git rev-list --max-parents=0 HEAD)"
    git remote remove origin 2>/dev/null || true
    rm -f "$INBOX"/*.json
    : >"$LOG"
    if [[ "$remote" == fork ]]; then
      gated
      git remote set-url --push origin git@github.com:someone/bercail.git
    else
      gated "$remote"
    fi
    described
    runs CI:completed:success
    run land "$REPO"
    [ "$status" -eq 0 ] || fail "$remote land: $output"
    sha="$(git rev-parse HEAD)"
    ref="bercail-land/feature/$sha"
    [[ "$output" == *"git -C $REPO push origin '$sha^{commit}:refs/heads/$ref', so its CI runs on that exact commit"* ]] || fail "$remote: $output"
    [[ "$output" != *"push origin feature"* ]] || fail "$remote: told to push the desk's branch: $output"
    grep -q -- "land --wait $sha --branch feature --ci-branch $ref $REPO" "$LOG" || fail "$remote: the wait: $(cat "$LOG")"
    grep -q "gh run list --commit $sha --branch $ref --event push" "$LOG" || fail "$remote: not read on the land ref: $(cat "$LOG")"
    ! grep -q -- "--workflow\|--repo" "$LOG" || fail "$remote gated: $(cat "$LOG")"
    ev="$(event)" || return 1
    jq -e '.land.status == "ready" and .land.branch == "feature"' <<<"$ev" >/dev/null || fail "$remote: $ev"
    [[ "$(jq -r .text <<<"$ev")" == *"git push origin $sha:main), then delete its CI ref." ]] \
      && jq -e --arg dir "$REPO" --arg ref "refs/heads/$ref" --arg sha "$sha" '.land.delete == {dir: $dir, ref: $ref, old: $sha}' <<<"$ev" >/dev/null \
      || fail "$remote: the ready event does not delete the land ref: $ev"
  done
}

@test "a direct repo whose workflows run on pushes to named branches only is refused before any commit, naming the filter to widen" {
  gated https://github.com/acme/widgets.git
  printf 'name: CI\non:\n  push:\n    branches:\n      - main\n      - "ci/**"\n  pull_request:\n' >.github/workflows/ci.yml
  printf 'name: Lint\non: pull_request\n' >.github/workflows/lint.yml
  git add .github/workflows
  described
  head="$(git rev-parse HEAD)"
  run land "$REPO"
  [ "$status" -ne 0 ] || fail "took a land ref no workflow runs on: $output"
  [[ "$output" == *"no workflow in .github/workflows runs on a push to bercail-land/feature/<sha>"* ]] || fail "why: $output"
  [[ "$output" == *"ci.yml runs on pushes to main, ci/**; lint.yml has no push trigger for branches"* ]] || fail "filters: $output"
  [[ "$output" == *"Add 'bercail-land/**' to a push branches filter, in this change or on main first, or land with a --ci-branch one of them takes other than main; nothing was committed" ]] || fail "fix: $output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "a commit was made"
  [[ -z "$(ls -A "$INBOX")" ]] || fail "an event: $(ls -A "$INBOX")"
  ! grep -q '^hc \|^gh ' "$LOG" || fail "a wait was started or gh asked: $(cat "$LOG")"
  # A --ci-branch the filter takes lands, and the wait reads CI there.
  runs "CI:completed:success::ci/feature"
  run land "$REPO" --ci-branch ci/feature
  [ "$status" -eq 0 ] || fail "land --ci-branch: $output"
  sha="$(git rev-parse HEAD)"
  grep -q "gh run list --commit $sha --branch ci/feature --event push" "$LOG" || fail "not read on ci/feature: $(cat "$LOG")"
  jq -e '.land.status == "ready"' <<<"$(event)" >/dev/null || fail "event: $(event)"
}

@test "a direct repo is refused only when its push filters read as skipping the land ref: a filter or shape land cannot rule out starts the wait" {
  gated https://github.com/acme/widgets.git
  base="$(git rev-parse HEAD)"
  # Each workflow's on:, as printf %b writes it. A yes is a filter that runs on
  # the land ref or one land cannot prove does not; a no, one GitHub skips it on.
  local -A takes=(
    ["\n  push:\n    branches: [main]"]=no
    ["\n  push:\n    tags: [v*]\n  pull_request:"]=no
    ["\n  push:\n    branches: ['release/**', '!bercail-land/**']"]=no
    [" [pull_request, workflow_dispatch]"]=no
    ["\r\n  push:\r\n    branches:\r\n    - main\r"]=no
    ["\n  push:\n    branches: [main, \"bercail-land/**\"]"]=yes
    ["\n  push:\n    branches: ['bercail-land/*/[0-9a-f]+']"]=yes
    ["\n  push:\n    branches: ['bercail-land/**/feature/*']"]=yes
    [" [\"pull_request\", \"push\"]"]=yes
    ["\n- pull_request\n- push"]=yes
    ["\n  push:\n    branches: [main,\n      'bercail-land/**']"]=yes
    ["\n  push:\n    branches-ignore: ['bercail-land/**']"]=yes
    ["\n  push:\n    branches: &b [main]"]=yes
    ["\n  push :"]=yes
    ["\n  push:\n    branches:\n      - '[a-z]ercail-land/**'"]=yes
    ["\n  push:\n    branches: ['it''s-main']"]=yes
    [" ! push"]=yes
    ["\n  push:\n    tags: [v*]\xc2\x85    branches: [bercail-land/**]"]=yes
    [" push\nname: \"demo\non:\n  push:\n    branches: [main]\ndemo\""]=yes
    ["\n  push:\n    branches:\n      - main\n      - ! bercail-land/**"]=yes
    [" push\rjobs:\r  a:\r    runs-on: x\r"]=yes
  )
  for filter in "${!takes[@]}"; do
    git reset -q --hard "$base"
    rm -f "$INBOX"/*.json
    : >"$LOG"
    printf 'on:%b\n' "$filter" >.github/workflows/ci.yml
    git add .github/workflows
    described
    runs CI:completed:success
    run land "$REPO"
    if [[ "${takes[$filter]}" == yes ]]; then
      [ "$status" -eq 0 ] || fail "$filter: refused: $output"
      grep -q "gh run list --commit $(git rev-parse HEAD) --branch bercail-land/feature/" "$LOG" || fail "$filter: no wait: $(cat "$LOG")"
    else
      [ "$status" -ne 0 ] && [[ "$output" == *"no workflow in .github/workflows runs on a push"* ]] || fail "$filter: taken: $output"
      [ "$(git rev-parse HEAD)" = "$base" ] || fail "$filter: a commit was made"
    fi
  done
  # An indented root hides the real on: from the column-0 one inside a quoted name.
  git reset -q --hard "$base"
  printf "  on: push\n  name: 'demo''\non:\n  push:\n    branches: [main]\nlast: demo'\n" >.github/workflows/ci.yml
  git add .github/workflows
  described
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "refused an indented root: $output"
  # A workflow that does run on the land ref is enough, beside one that does not,
  # whatever its file is called.
  git reset -q --hard "$base"
  git mv .github/workflows/ci.yml .github/workflows/café.yml
  printf 'on:\n  push:\n    branches: [main]\n' >.github/workflows/main.yml
  git add .github/workflows
  described
  run land "$REPO"
  [ "$status" -eq 0 ] || fail "refused beside café.yml's on: push: $output"
}

@test "a PR repo, with no policy or integrate = pr, still pushes the desk's branch and waits on it: its PR needs the branch" {
  git remote add origin https://github.com/acme/widgets.git
  for policy in "" 'integrate = "pr"'; do
    git reset -q --hard "$(git rev-list --max-parents=0 HEAD)"
    rm -f "$INBOX"/*.json
    : >"$LOG"
    mkdir -p .bercail
    printf '%s\n' "$policy" >.bercail/policy.toml
    described
    runs CI:completed:success
    run land "$REPO"
    [ "$status" -eq 0 ] || fail "${policy:-default}: land: $output"
    sha="$(git rev-parse HEAD)"
    [[ "$output" == *"git -C $REPO push origin feature, so its CI runs"* && "$output" != *bercail-land* ]] || fail "${policy:-default}: $output"
    grep -q -- "land --wait $sha --branch feature $REPO" "$LOG" || fail "${policy:-default}: the wait: $(cat "$LOG")"
    grep -q "gh run list --commit $sha --branch feature --event push" "$LOG" || fail "${policy:-default}: not read on the branch: $(cat "$LOG")"
    ev="$(event)" || return 1
    jq -e '.land.status == "ready"' <<<"$ev" >/dev/null || fail "${policy:-default}: $ev"
    [[ "$ev" != *"--delete"* ]] || fail "${policy:-default}: the PR's branch is not land's to delete: $ev"
  done
}

@test "a PR repo's CI that runs on pull_request only is seen, while push and pull_request runs both decide and other events do not" {
  sha="$(git rev-parse HEAD)"
  pr=":::::pull_request"
  for spec in "ready CI:completed:success$pr" \
    "failed CI:completed:failure$pr CI:completed:success" \
    "ready CI:completed:failure$pr CI:completed:success$pr" \
    "timeout CI:completed:success:::::workflow_dispatch"; do
    rm -f "$INBOX"/*.json
    # shellcheck disable=SC2086 # one run per word
    runs ${spec#* }
    run land --wait "$sha" "$REPO"
    [ "$status" -eq 0 ] || fail "$spec wait: $output"
    ev="$(event)" || return 1
    jq -e --arg want "${spec%% *}" '.land.status == $want' <<<"$ev" >/dev/null || fail "$spec: $ev"
  done
  [[ "$(jq -r .text <<<"$ev")" == *"is the branch pushed to origin, with its PR open?"* ]] || fail "timeout text: $ev"
  # Newer runs of other events do not push a failed PR run out of the list.
  rm -f "$INBOX"/*.json
  # shellcheck disable=SC2046 # one run per word
  runs "CI:completed:failure$pr" CI:completed:success $(printf 'Dispatch:completed:success:::::workflow_dispatch %.0s' {1..49})
  run land --wait "$sha" "$REPO"
  jq -e '.land.status == "failed"' <<<"$(event)" >/dev/null || fail "a failed PR run was cut off: $(event)"
}

@test "a direct repo's wait counts push runs only, never a pull_request run" {
  direct
  runs "CI:completed:success:::::pull_request"
  run land --wait "$(git rev-parse HEAD)" "$REPO"
  [ "$status" -eq 0 ] || fail "wait: $output"
  grep -q -- "--event push" "$LOG" || fail "not asked for push runs: $(cat "$LOG")"
  jq -e '.land.status == "timeout"' <<<"$(event)" >/dev/null || fail "$(event)"
}

@test "an origin that pushes to bercail and to another URL is refused before any commit, never a branch wait" {
  gated git@github.com:simoncrypta/bercail
  git remote set-url --add --push origin git@github.com:simoncrypta/bercail
  git remote set-url --add --push origin https://example.com/mirror.git
  described
  head="$(git rev-parse HEAD)"
  run land "$REPO"
  [ "$status" -ne 0 ] || fail "landed: $output"
  [[ "$output" == *"origin pushes to 2 URLs"*"nothing was committed"* ]] || fail "$output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "a commit was made"
  [ ! -s "$LOG" ] || fail "hc or gh ran: $(cat "$LOG")"
}

@test "where git cannot read origin's push URL, land refuses before any commit, never a branch wait" {
  gated
  described
  head="$(git rev-parse HEAD)"
  cat >"$BATS_TEST_TMPDIR/bin/git" <<'GIT'
#!/usr/bin/env bash
[[ "$*" != *"remote get-url --push"* ]] || { echo "fatal: bad config line 9" >&2; exit 128; }
exec /usr/bin/git "$@"
GIT
  chmod +x "$BATS_TEST_TMPDIR/bin/git"
  run land "$REPO"
  [ "$status" -ne 0 ] || fail "landed: $output"
  [[ "$output" == *"could not read origin's push URL"*"bad config line 9"*"nothing was committed"* ]] || fail "$output"
  [ "$(git rev-parse HEAD)" = "$head" ] || fail "a commit was made"
  [ ! -s "$LOG" ] || fail "hc or gh ran: $(cat "$LOG")"
  run land --wait "$head" --full feature "$REPO"
  [ "$status" -ne 0 ] || fail "waited: $output"
  [[ -z "$(ls -A "$INBOX")" ]] || fail "an event: $(ls -A "$INBOX")"
}

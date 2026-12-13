#!/usr/bin/env bats
# bercail land --wait, still bash's: the background wait for a landed commit's
# CI, whose result reaches Shep's inbox as one land event (bercail-auev), and
# one smoke of bercail land <worktree> through bin/bercail, which runs it
# compiled. land <worktree>'s own cases are in tests/land.test.ts. Stand-ins for
# hc (runs the wait in the foreground) and gh (answers run list from $RUNS); a
# temp HOME.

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

@test "a wait with --branch and --ci-branch reads CI on the named branch, and the moved check on the desk's branch" {
  git commit -q --allow-empty -m change
  sha="$(git rev-parse HEAD)"
  runs "CI:completed:success::feature-restacked"
  run land --wait "$sha" --branch feature --ci-branch feature-restacked "$REPO"
  [ "$status" -eq 0 ] || fail "wait: $output"
  grep -q "gh run list --commit $sha --branch feature-restacked --event push" "$LOG" || fail "not read on the named branch: $(cat "$LOG")"
  jq -e --arg sha "$sha" '.land.status == "ready" and .land.head == $sha and .land.branch == "feature" and (.land | has("delete") | not)' <<<"$(event)" >/dev/null \
    || fail "ready: $(event)"
  # The moved check reads the desk's branch land named, not the named CI branch or HEAD.
  rm -f "$INBOX"/*.json
  git checkout -qb elsewhere
  git branch -f feature "$(git commit-tree -p "$sha" -m later "$sha^{tree}")"
  run land --wait "$sha" --branch feature --ci-branch feature-restacked "$REPO"
  jq -e '.land.status == "moved" and .land.branch == "feature"' <<<"$(event)" >/dev/null || fail "moved: $(event)"
}

@test "a wait with --ci-branch on the trunk, in an Entire repo, or outside bercail-land/ on bercail's full wait is refused before gh is asked" {
  git commit -q --allow-empty -m change
  head="$(git rev-parse HEAD)"
  runs CI:completed:success
  run land --wait "$head" --ci-branch main "$REPO"
  [ "$status" -ne 0 ] && [[ "$output" == *"is the trunk"* ]] || fail "waited on the trunk: $output"
  git remote add origin entire://aws-us-east-2.entire.io/et/acme/widgets
  run land --wait "$head" --ci-branch elsewhere "$REPO"
  [ "$status" -ne 0 ] && [[ "$output" == *"Entire"* ]] || fail "waited in an Entire repo: $output"
  git remote remove origin
  gated
  head="$(git rev-parse HEAD)"
  run land --wait "$head" --full feature --ci-branch feature-restacked "$REPO"
  [ "$status" -ne 0 ] && [[ "$output" == *"not under bercail-land/"* ]] || fail "waited on a work branch for the full wait: $output"
  [[ -z "$(ls -A "$INBOX")" ]] || fail "an event: $(ls -A "$INBOX")"
  ! grep -q '^hc \|^gh ' "$LOG" || fail "a wait was started or gh asked: $(cat "$LOG")"
}

@test "a desk running land --wait is refused, and nothing is waited on" {
  head="$(git rev-parse HEAD)"
  for role in "" autopilot judge shep-bg; do
    BERCAIL_ROLE="$role" run land --wait "$head" "$REPO"
    [ "$status" -ne 0 ] && [[ "$output" == *"landing is Shep's"* ]] || fail "role '$role' started a wait: $output"
  done
  [ ! -s "$LOG" ] || fail "hc or gh ran: $(cat "$LOG")"
}

@test "where git cannot read origin's push URL, the wait is refused, never a branch wait" {
  gated
  head="$(git rev-parse HEAD)"
  cat >"$BATS_TEST_TMPDIR/bin/git" <<'GIT'
#!/usr/bin/env bash
[[ "$*" != *"remote get-url --push"* ]] || { echo "fatal: bad config line 9" >&2; exit 128; }
exec /usr/bin/git "$@"
GIT
  chmod +x "$BATS_TEST_TMPDIR/bin/git"
  run land --wait "$head" --full feature "$REPO"
  [ "$status" -ne 0 ] && [[ "$output" == *"could not read origin's push URL"*"no wait started"* ]] || fail "waited: $output"
  [[ -z "$(ls -A "$INBOX")" ]] || fail "an event: $(ls -A "$INBOX")"
  [ ! -s "$LOG" ] || fail "hc or gh ran: $(cat "$LOG")"
}

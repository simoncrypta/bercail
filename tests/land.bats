#!/usr/bin/env bats
# One smoke of bercail land through bin/bercail, which runs land <worktree> and
# the wait it starts (land --wait) compiled: the commit, the wait's gh calls, the
# land event in Shep's inbox and the line Shep receives. Their own cases are in
# the test files that import tests/land_fixture.ts. Stand-ins for hc (runs the
# wait in the foreground) and gh (answers run list from $RUNS); a temp HOME.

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
  cmd="${line#*alone in its message, which the guard runs or puts on a guard card: }"
  cmd="${cmd%% \[event *}"
  [[ "$cmd" == "git -C $REPO push --force-with-lease=refs/heads/$ref:$sha origin :refs/heads/$ref" ]] || fail "line: $line"
  node --input-type=module -e '
    const g = await import(process.argv[1]);
    const op = g.guardOperation(process.argv[2], "/", process.env.HOME);
    const want = { kind: "push", dir: process.argv[3], remote: "origin", refspecs: [], deletes: [{ ref: process.argv[4], old: process.argv[5] }] };
    if (JSON.stringify(op) !== JSON.stringify(want)) throw new Error(JSON.stringify(op));' \
    "$ROOT/bstack/pi/extensions/guard.ts" "$cmd" "$REPO" "refs/heads/$ref" "$sha" || fail "the guard does not read it as its delete: $cmd"
}

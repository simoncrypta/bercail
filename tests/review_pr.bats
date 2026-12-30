#!/usr/bin/env bats
# bercail review-pr against fake gh, pi, tuicr, herdr-app, and hc.
# No network: the PR heads come from a local bare repo.

assert_eq() { [[ "$1" == "$2" ]] || fail "$3: expected '$1' got '$2'"; }
# A substring match: grep -F would take a two-line needle as two patterns.
assert_has() { [[ "$1" == *"$2"* ]] || fail "$3: no '$2' in:"$'\n'"$1"; }

pr_json() { # n sha title body closing
  jq -n --argjson n "$1" --arg sha "$2" --arg title "$3" --arg body "$4" --argjson closing "$5" '{
    number: $n, title: $title, body: $body, url: "https://github.com/acme/widgets/pull/\($n)",
    author: {login: "dana"}, isDraft: false, baseRefName: "main", headRefName: "retry", headRefOid: $sha,
    closingIssuesReferences: $closing,
    files: [{path: "lib/retry.sh", additions: 1, deletions: 0, changeType: "ADDED"},
            {path: "package-lock.json", additions: 40, deletions: 2, changeType: "MODIFIED"}],
    statusCheckRollup: [{__typename: "CheckRun", name: "lint", workflowName: "CI", conclusion: "FAILURE", status: "COMPLETED", detailsUrl: "https://ci/lint"}]}'
}

# Every wait below ends by WAIT_S: generous under load, short of the CI limit.
WAIT_S=30

# True once PATH exists (a lock is a link to a pid, so -L too).
appears() {
  local i
  for ((i = 0; i < WAIT_S * 10; i++)); do [[ -e "$1" || -L "$1" ]] && return 0; sleep 0.1; done
  return 1
}

# True once PATH is gone.
vanishes() {
  local i
  for ((i = 0; i < WAIT_S * 10; i++)); do [[ -e "$1" || -L "$1" ]] || return 0; sleep 0.1; done
  return 1
}

wait_for() { appears "$1" || fail "timed out waiting for $1"; }

# A background job's exit status. One still running at WAIT_S fails the test.
wait_exit() {
  local i
  for ((i = 0; i < WAIT_S * 10; i++)); do
    kill -0 "$1" 2>/dev/null || { wait "$1"; return; }
    sleep 0.1
  done
  kill "$1" 2>/dev/null
  fail "$2 did not exit within ${WAIT_S}s"
}

# Wait for every pass and summary the CLI detached, and any they detached.
settle() {
  local i pid live
  for ((i = 0; i < WAIT_S * 10; i++)); do
    live=""
    while read -r pid; do
      kill -0 "$pid" 2>/dev/null && live+=" $pid"
    done < <(cat "$LOG/spawned" 2>/dev/null)
    if [[ -z "$live" ]]; then
      : >"$LOG/spawned"
      return 0
    fi
    sleep 0.1
  done
  fail "detached work still running after ${WAIT_S}s:$(for pid in $live; do printf '\n  %s' "$(tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null)"; done)"
}

# --- arrange: each @test builds the state it needs -------------------------------

# The Herdr app up, with one space on the source checkout.
herdr_up() {
  export FAKE_HERDR_UP=1
  jq -n --arg f "$WORK" '{spaces: [{id: "s0", name: "Main_Widgets", folder: $f, tabs: []}]}' >"$HERDR_STATE"
}

# PR #7 gathered into its Review-7_Widgets space and desk; no pass yet.
space_7() {
  herdr_up
  (cd / && "$BERCAIL" review-pr https://github.com/acme/widgets/pull/7 --no-run) >/dev/null
}

# A passing test leaves no detached work running. Then every desk and pass the
# CLI started is stopped, so none outlives the test or holds bats' pipe.
teardown() {
  [[ -n "${LOG:-}" ]] || return 0
  local pid rc=0
  [[ -z "${BATS_TEST_COMPLETED:-}" ]] || settle || rc=$?
  while read -r pid; do
    [[ -n "$pid" ]] && kill "$pid" 2>/dev/null || true
  done < <(cat "$LOG/desk.pids" "$LOG/spawned" 2>/dev/null)
  return "$rc"
}

setup() {
  load test_helper
  isolate
  need git jq node

  # A mise shim reads $HOME, which the test replaces: take the real node now.
  NODE="$(type -ap node | grep -v '/mise/shims/' | head -1)"
  [[ -n "$NODE" ]] || unavailable "node (not a mise shim) not found"
  export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
  FIX="$BATS_TEST_TMPDIR/fix"
  LOG="$BATS_TEST_TMPDIR/log"
  FAKE_BIN="$BATS_TEST_TMPDIR/bin"
  mkdir -p "$FIX" "$LOG" "$FAKE_BIN"
  export FIX LOG
  # bstack's reviewer argv, as bercail update writes it.
  PI_PROFILE="$HOME/.local/share/bercail/pi"
  mkdir -p "$PI_PROFILE/extensions"
  : >"$PI_PROFILE/extensions/review.ts"
  jq -n --arg d "$PI_PROFILE" '["pi", "--model", "fake/model", "-e", "\($d)/extensions/review.ts", "--tools", "read,grep,find,ls"]' \
    >"$PI_PROFILE/review.json"
  export BERCAIL_DESK_AGENT="$ROOT/bin/bercail-desk-agent"
  BERCAIL="$ROOT/bin/bercail"
  REVIEWS="$XDG_STATE_HOME/bercail/reviews/github.com/acme/widgets"

  # --- a repo with one PR head: refs/pull/7/head --------------------------------
  REMOTE="$BATS_TEST_TMPDIR/remotes/acme/widgets.git"
  git init -q --bare -b main "$REMOTE"
  git init -q -b main "$BATS_TEST_TMPDIR/seed"
  (
    cd "$BATS_TEST_TMPDIR/seed" || exit
    echo base >README && git add README && git commit -qm base
    git push -q "$REMOTE" main
    git switch -qc retry && mkdir lib && echo 'retry() { :; }' >lib/retry.sh
    ln -s /etc/hostname lib/host-link && git add lib && git commit -qm retry -m 'Use a retry helper to isolate upload retries.'
    git push -q "$REMOTE" HEAD:refs/pull/7/head
  )
  SHA7="$(git -C "$BATS_TEST_TMPDIR/seed" rev-parse retry)"
  export REMOTE
  git clone -q "$REMOTE" "$BATS_TEST_TMPDIR/work/widgets"
  WORK="$BATS_TEST_TMPDIR/work/widgets"
  export WORK
  # Project config in the reviewed repo. The pass runs in the stack dir, so Pi never reads it.
  mkdir -p "$WORK/.pi" && printf '%s\n' '{"defaultProvider":"author"}' >"$WORK/.pi/settings.json"

  # --- fixtures -------------------------------------------------------------------
  pr_json 7 "$SHA7" "Retry flaky uploads" $'Adds a retry helper so uploads stop failing.\n\nCloses #12.' \
    '[{"number": 12, "url": "https://github.com/acme/widgets/issues/12"}]' >"$FIX/pr-7.json"
  printf 'diff --git a/lib/retry.sh b/lib/retry.sh\n+retry() { :; }\n' >"$FIX/pr-7.diff"
  cat >"$FIX/checks.json" <<'EOF'
[{"name":"test","bucket":"pass","state":"SUCCESS","workflow":"CI","link":"https://ci/test"},
 {"name":"e2e","bucket":"pending","state":"IN_PROGRESS","workflow":"CI","link":"https://ci/e2e"},
 {"name":"lint","bucket":"fail","state":"FAILURE","workflow":"CI","link":"https://ci/lint"}]
EOF
  jq -n '{number: 12, title: "Uploads fail on flaky networks", body: "Retry with backoff, and log each retry.", url: "https://github.com/acme/widgets/issues/12"}' >"$FIX/issue-12.json"
  sed 's/[$]SHA7/'"$SHA7"'/g' "$ROOT/tests/review_pr_reply.json" >"$FIX/reply.json"

  # --- fakes ----------------------------------------------------------------------
  cat >"$FAKE_BIN/gh" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$LOG/gh"
case "$1 $2" in
  "pr view") [[ " $* " == *" --web "* ]] && exit 0; cat "$FIX/pr-$3.json" ;;
  "pr diff") cat "$FIX/pr-$3.diff" ;;
  # Pending and failing checks: gh prints the JSON and exits 8.
  "pr checks") cat "$FIX/checks.json"; exit 8 ;;
  "issue view") cat "$FIX/issue-12.json" ;;
  "repo clone")
    if [[ " $* " == *" --bare "* ]]; then git clone -q --bare "$REMOTE" "$4"
    else git clone -q "$REMOTE" "$4"; fi ;;
  "repo view") echo '{"defaultBranchRef":{"name":"main"}}' ;;
  "api --hostname") echo '[]' ;;
  "pr list")
    base="" head=""
    shift 2
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --base) base="$2"; shift 2 ;;
        --head) head="$2"; shift 2 ;;
        --json|--state|--limit|-R) shift 2 ;;
        *) shift ;;
      esac
    done
    if [[ -n "$head" && -f "$FIX/list-head-$head.json" ]]; then cat "$FIX/list-head-$head.json"
    elif [[ -n "$base" && -f "$FIX/list-base-$base.json" ]]; then cat "$FIX/list-base-$base.json"
    else echo '[]'; fi ;;
  *) echo "fake gh: $*" >&2; exit 2 ;;
esac
SH
  cat >"$FAKE_BIN/pi" <<'SH'
#!/usr/bin/env bash
# Headless (-p --mode json): one turn on stdout. Otherwise the review desk: it
# stands in for review.ts, taking desk/inbox/ requests one at a time and
# writing each turn to its out file. A desk turn reads FAKE_* from the
# waiting CLI's environment, as if the CLI had picked the reply.
sid="" prompt="" print=0 prev="" model="local/default"
for arg in "$@"; do
  [[ "$prev" == --session-id ]] && sid="$arg"
  [[ "$prev" == --model ]] && model="${arg%%:*}"
  [[ "$arg" == -p ]] && print=1
  prev="$arg"
done
prompt="${*: -1}"
ev() { jq -cn --arg text "$1" '{type: "message_end", message: {role: "assistant", content: [{type: "text", text: $text}], stopReason: "stop"}}'; }
turn() { # mode hold prompt
  local mode="$1" hold="$2" prompt="$3"
  jq -cn --arg id "$sid" '{type: "session", id: $id}'
  if [[ -n "$hold" ]]; then
    trap 'exit 143' TERM
    echo "${BASHPID}" >"$LOG/pi.child"
    while [[ -d "$LOG" && ! -f "$LOG/pi.release" && ! -f "$OUT.cancel" ]]; do sleep 0.05; done
  fi
  case "$mode" in
    ok) if [[ "$prompt" == *"Stack summary mode"* ]]; then
          reply="$(jq -c '{overview:"The stack improves uploads.",order:[.prs[] | "#\(.number) \(.review.why)"],risks:["No backoff"],start_here:["Read retry.sh"]}' summary-input.json)"
          ev "$(printf '```json\n%s\n```' "$reply")"
          return 0
        fi
        ev "Read intent.md and diff.patch."
        ev "$(printf 'Three decisions.\n\n```json\n%s\n```' "$(cat "$FIX/reply.json")")" ;;
    noblock) ev "I looked at it and it seems fine." ;;
  esac
}
if [[ "$print" -eq 1 ]]; then
  printf '%s\n' "$PWD" >"$LOG/pi.pwd"
  printf '%s\n' "$@" >"$LOG/pi.argv"
  printf '%s\n' "$prompt" >>"$LOG/pi.runs"
  sid=ses_fake OUT=/dev/null
  turn "${FAKE_PI:-ok}" "${FAKE_HOLD:-}" "$prompt"
  exit
fi
printf '%s\n' "$PWD" >"$LOG/desk.pwd"
printf '%s\n' "$@" >"$LOG/desk.argv"
mkdir -p desk/inbox
# As fallback.ts: only a GPT-only judge seat pins the reviewer.
seat="${BERCAIL_GPT_SEAT:-}"
grep -qx gpt_only=true "$HOME/.local/share/bercail/pi/models" 2>/dev/null || seat=""
jq -n --argjson pid "$$" --arg s "$sid" --arg model "$model" --arg seat "$seat" \
  '{pid: $pid, session: $s, model: $model, pin: (if $seat == "judge" then $model else null end)}' >desk/pi.json
# Until the test's temp dir goes, so a desk the test missed still ends.
while [[ -d "$LOG" ]]; do
  for req in desk/inbox/*.json; do
    [[ -f "$req" ]] || continue
    mv "$req" "$req.taken" || continue
    jq -c .reviewer "$req.taken" >>"$LOG/reviewers"
    caller="$(jq -r .pid "$req.taken")" OUT="$(jq -r .out "$req.taken")" prompt="$(jq -r .prompt "$req.taken")"
    rm -f "$req.taken"
    kill -0 "$caller" 2>/dev/null || continue
    printf '%s\n' "$caller" >"$LOG/pi.caller"
    env="$(tr '\0' '\n' <"/proc/$caller/environ")"
    mode="$(sed -n 's/^FAKE_PI=//p' <<<"$env")" hold="$(sed -n 's/^FAKE_HOLD=//p' <<<"$env")"
    printf '%s\n' "$prompt" >>"$LOG/pi.runs"
    turn "${mode:-ok}" "$hold" "$prompt" >>"$OUT" 2>/dev/null || true
    printf '%s\n' '{"type":"agent_settled","aborted":false}' >>"$OUT"
  done
  sleep 0.05
done
SH
  cat >"$FAKE_BIN/tuicr" <<'SH'
#!/usr/bin/env bash
case "$1 $2" in
  "review list")
    # The session shows up on the second look, as when tuicr is still starting.
    n="$(cat "$LOG/tuicr.lists" 2>/dev/null || echo 0)"; echo $((n + 1)) >"$LOG/tuicr.lists"
    if [[ "$n" -ge 1 && -f "$LOG/tuicr.active" ]]; then
      jq -n --arg n "$(cat "$LOG/tuicr.active")" '[{slug:("gh:acme/widgets/pr/" + $n),kind:"pr",active:true}]'
    else
      echo '[{"slug":"gh:acme/widgets/pr/7","kind":"pr","active":false}]'
    fi ;;
  "review add")
    [[ "$*" == *"--session gh:acme/widgets/pr/$(cat "$LOG/tuicr.active") --input -"* ]] || { echo "bad args: $*" >&2; exit 2; }
    payload="$(cat)"
    # A line outside the PR diff: tuicr can't anchor it.
    [[ "$(jq -r '.file // ""' <<<"$payload")" == outside.txt ]] && { echo "not in diff" >&2; exit 1; }
    printf '%s\n' "$payload" >>"$LOG/tuicr.add"
    if [[ -n "${FAKE_TUICR_HOLD:-}" ]]; then
      touch "$LOG/tuicr.held"
      while [[ -d "$LOG" && ! -f "$LOG/tuicr.release" ]]; do sleep 0.05; done
    fi
    jq -c --arg id "c$(wc -l <"$LOG/tuicr.add" | tr -d ' ')" '{id: $id} + .' <<<"$payload" ;;
  *) echo "fake tuicr: $*" >&2; exit 2 ;;
esac
SH
  # herdr-app: down unless FAKE_HERDR_UP; state in $HERDR_STATE.
  cat >"$FAKE_BIN/herdr-app" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$LOG/herdr"
[[ -n "${FAKE_HERDR_UP:-}" ]] || exit 1
st="$HERDR_STATE"
case "$1" in
  status) echo '{"space":"s0"}' ;;
  ls) cat "$st" ;;
  do)
    cmd="$2"; shift 2
    declare -A a=()
    if [[ $# -eq 1 && "$1" == "{"* ]]; then
      while IFS=$'\t' read -r k v; do a["$k"]="$v"; done \
        < <(jq -r 'to_entries[] | [.key, (.value | if type == "string" then . else tojson end)] | @tsv' <<<"$1")
    fi
    while [[ $# -gt 1 ]]; do a["${1#--}"]="$2"; shift 2; done
    case "$cmd" in
      space.new)
        jq --arg n "${a[name]}" --arg f "${a[folder]}" \
          '.spaces += [{id: "s1", name: $n, folder: $f, tabs: [{name: "Shell", terminals: [{terminal: "t-sh"}]}]}]' \
          "$st" >"$st.tmp" && mv "$st.tmp" "$st"
        echo '{"space":"s1"}' ;;
      tab.new)
        # A mod tab has no terminals.
        id="tb$(jq '[.spaces[].tabs[]?] | length' "$st")"
        jq --arg s "${a[space]}" --arg n "${a[name]}" --arg id "$id" --arg argv "${a[argv]:-}" \
          '(.spaces[] | select(.id == $s) | .tabs) += [{id: $id, name: $n,
             terminals: (if $argv == "" then [] else [{terminal: "t-\($id)"}] end)}]' \
          "$st" >"$st.tmp" && mv "$st.tmp" "$st"
        if [[ -n "${a[mod]:-}" ]]; then
          printf '%s %s\n' "${a[mod]}" "${a[props]}" >>"$LOG/stack.mod"
        else
          printf '%s\n' "${a[argv]}" >"$LOG/stack.argv"
          if [[ "$(jq -r '.[0:2] | join(" ")' <<<"${a[argv]}" 2>/dev/null)" == "tuicr pr" ]]; then
            jq -r '.[2]' <<<"${a[argv]}" >"$LOG/tuicr.active"
          fi
        fi
        printf '{"space":"%s","tab":"%s"}\n' "${a[space]}" "$id" ;;
      tab.close)
        if jq -e --arg id "${a[id]}" 'any(.spaces[].tabs[]; .id == $id and (.name | startswith("Review")))' "$st" >/dev/null; then
          rm -f "$LOG/tuicr.active"
        fi
        jq --arg id "${a[id]}" '.spaces[].tabs |= map(select(.id != $id))' "$st" >"$st.tmp" && mv "$st.tmp" "$st" ;;
    esac ;;
esac
SH
  cat >"$FAKE_BIN/hc" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$LOG/hc"
case "$1" in
  ls) if [[ -f "$LOG/desk.json" ]]; then jq '{terminals:[{address:.address,state:"live"}]}' "$LOG/desk.json"; else echo '{"terminals":[]}'; fi ;;
  get) cat "$LOG/desk.json" ;;
  run)
    space="" session="" cwd=""
    shift
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --parent|--name) shift 2 ;;
        --cwd) cwd="$2"; shift 2 ;;
        --label)
          [[ "$2" == bercail.space=* ]] && space="${2#*=}"
          [[ "$2" == bercail.review.session=* ]] && session="${2#*=}"
          shift 2 ;;
        --*) shift ;;
        *) break ;;
      esac
    done
    jq -n --arg space "$space" --arg session "$session" '{address:"t-desk",state:"live",status:{state:"idle"},labels:{"bercail.role":"agent","bercail.space":$space,"bercail.review.session":$session}}' >"$LOG/desk.json"
    # A new desk replaces the last one. Close every fd but 0-2 so a survivor cannot hold bats' pipe.
    [[ ! -f "$LOG/desk.pid" ]] || kill "$(cat "$LOG/desk.pid")" 2>/dev/null || true
    ( cd "$cwd" || exit 1; eval exec {3..255}\>\&-; exec "$@" ) </dev/null >/dev/null 2>&1 &
    echo "$!" >"$LOG/desk.pid"
    echo "$!" >>"$LOG/desk.pids" ;;
  kill|rm)
    [[ ! -f "$LOG/desk.pid" ]] || kill "$(cat "$LOG/desk.pid")" 2>/dev/null || true
    rm -f "$LOG/desk.json" "$LOG/desk.pid" ;;
esac
SH
  cat >"$FAKE_BIN/gt" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$LOG/gt"
echo "unexpected gt: $*" >&2
exit 2
SH
  # setsid -f: the passes and summaries the CLI detaches. Logged, so the test
  # can wait for them (settle) and none races the next step.
  cat >"$FAKE_BIN/setsid" <<'SH'
#!/usr/bin/env bash
[[ "$1" == -f ]] && shift
"$@" &
printf '%s\n' "$!" >>"$LOG/spawned"
SH
  chmod +x "$FAKE_BIN"/*
  export PATH="$FAKE_BIN:$PATH"
  export HERDR_APP_BIN="$FAKE_BIN/herdr-app" HC_BIN="$FAKE_BIN/hc"
  export BERCAIL_HERDR_LAYOUT="$ROOT/config/worktrunk/herdr-layout.sh"
  export HERDR_STATE="$BATS_TEST_TMPDIR/herdr.json"
  export HERDR_APP_CONFIG_DIR="$HOME/.config/herdr-app"
  MOD="$HERDR_APP_CONFIG_DIR/mods/bercail-review"
  mkdir -p "$MOD" && : >"$MOD/main.js"
}

# --- open: tuicr pr N directly, seeded with [AI Agent] questions ------------------
@test "open: a broken review leaves seeding open for a retry, even with a draft larger than an argument" {
  local dir="$REVIEWS/stack-7/pr-7/$SHA7"
  space_7
  printf '{' >"$dir/review.json"
  run "$BERCAIL" review-pr open --stack "$REVIEWS/stack-7"
  assert_eq 1 "$status" "cannot read the review"
  assert_has "$output" "$dir/review.json" "open names the broken file"
  [[ ! -e "$dir/seeded.json" && ! -e "$LOG/tuicr.add" ]] || fail "a broken card must not seed"

  jq -n '{questions: ["retry?" * 30000]}' >"$dir/review.json"
  "$BERCAIL" review-pr open --stack "$REVIEWS/stack-7" >/dev/null
  jq -e '.comments[0].content == ("[AI Agent] " + ("retry?" * 30000))' "$dir/seeded.json" >/dev/null
}

@test "open: a Review #N tab on tuicr pr N (no desk mod), waits for tuicr, seeds [AI Agent] notes once, made fresh, one tuicr per space" {
  local out dir="$REVIEWS/stack-7/pr-7/$SHA7"
  space_7
  FAKE_PI=ok "$BERCAIL" review-pr run --stack "$REVIEWS/stack-7" >/dev/null
  : >"$LOG/herdr"
  (cd "$BATS_TEST_TMPDIR/work/widgets.review-7" && FAKE_TUICR_HOLD=1 HC_TERMINAL_ID=t-elsewhere BERCAIL_REVIEW_OPEN_WAIT=5 "$BERCAIL" review-pr open) >"$LOG/open-result" &
  local opener=$!
  wait_for "$LOG/tuicr.held"
  assert_has "$("$BERCAIL" review-pr open --stack "$REVIEWS/stack-7" 2>&1 || true)" "already being opened" "a second open cannot duplicate drafts"
  touch "$LOG/tuicr.release"
  wait_exit "$opener" "the held open"
  out="$(cat "$LOG/open-result")"
  assert_eq '{"space":"s1","name":"Review #7","folder":"'"$BATS_TEST_TMPDIR/work/widgets.review-7"'","argv":["tuicr","pr","7","--no-update-check"]}' \
    "$(sed -n 's/^do tab.new //p' "$LOG/herdr" | grep '"Review #7"')" "a Review #7 tab on tuicr pr 7, in the review space"
  grep -q "bercail-desk" "$LOG/herdr" && fail "open needs no desk mod"
  [[ "$(cat "$LOG/tuicr.lists")" -ge 2 ]] || fail "open waits for the active session"
  assert_eq gh:acme/widgets/pr/7 "$(jq -r .session <<<"$out")" "session slug"
  assert_eq 3 "$(jq '.comments | length' "$dir/seeded.json")" "three questions seeded"
  assert_eq 'c1 c2 c3' "$(jq -r '[.comments[].id] | join(" ")' "$dir/seeded.json")" "tuicr ids saved"
  assert_eq 'c1 lib/upload.sh 12' "$(jq -r '.comments[0] | "\(.id) \(.file) \(.line)"' "$dir/seeded.json")" "saved anchor"
  assert_eq '{"content":"[AI Agent] (outside.txt:40) Was dropping the timeout intended?","type":"note","username":"bstack"}' \
    "$(sed -n 2p "$LOG/tuicr.add")" "a line tuicr can't anchor becomes a review comment"
  # Again: the Review tab is made fresh (its tuicr may be gone), and nothing is seeded twice.
  : >"$LOG/herdr"
  (cd "$BATS_TEST_TMPDIR/work/widgets.review-7" && BERCAIL_REVIEW_OPEN_WAIT=5 "$BERCAIL" review-pr open) >/dev/null 2>&1
  assert_eq 1 "$(jq '[.spaces[] | select(.id == "s1") | .tabs[] | select(.name | startswith("Review"))] | length' "$HERDR_STATE")" \
    "one Review tab"
  assert_has "$(<"$LOG/herdr")" "do tab.close" "the old Review #7 tab goes"
  assert_eq 3 "$(wc -l <"$LOG/tuicr.add" | tr -d ' ')" "opening again does not seed twice"
  # Another PR's Review tab goes first: one tuicr per space.
  jq '(.spaces[] | select(.id == "s1") | .tabs[] | select(.name == "Review #7") | .name) = "Review #9"' "$HERDR_STATE" >"$HERDR_STATE.tmp" \
    && mv "$HERDR_STATE.tmp" "$HERDR_STATE"
  : >"$LOG/herdr"
  (cd "$BATS_TEST_TMPDIR/work/widgets.review-7" && BERCAIL_REVIEW_OPEN_WAIT=5 "$BERCAIL" review-pr open) >/dev/null 2>&1
  assert_has "$(<"$LOG/herdr")" "do tab.close" "another PR's Review tab is closed"
  assert_has "$(<"$LOG/herdr")" '"name":"Review #7"' "and #7's is made"
}

# --- stacks ----------------------------------------------------------------------

pr_stack() { # n sha title body base head base_sha
  jq -n --argjson n "$1" --arg sha "$2" --arg title "$3" --arg body "$4" --arg base "$5" --arg head "$6" --arg bsha "$7" '{
    number: $n, title: $title, body: $body, url: "https://github.com/acme/widgets/pull/\($n)",
    author: {login: "dana"}, isDraft: false, baseRefName: $base, headRefName: $head,
    headRefOid: $sha, baseRefOid: $bsha, closingIssuesReferences: [],
    files: [{path: "lib/\($head).sh", additions: 1, deletions: 0, changeType: "ADDED"}],
    statusCheckRollup: []}' >"$FIX/pr-$1.json"
}

# The Herdr app up, another worktree of the source, and the source's state, for
# assert_source_untouched: nothing review-pr does to a stack may move them.
stack_source() {
  herdr_up
  seed="$BATS_TEST_TMPDIR/seed"
  wreviews="$XDG_STATE_HOME/bercail/reviews/github.com/acme/widgets"
  linked='[{"number":12,"url":"https://github.com/acme/widgets/issues/12"}]'
  main_sha="$(git -C "$seed" rev-parse main)"
  src_head="$(git -C "$WORK" rev-parse HEAD)"
  src_branch="$(git -C "$WORK" branch --show-current)"
  src_status="$(git -C "$WORK" status --porcelain)"
  src_cfg="$(git -C "$WORK" config --local --list | sort)"
  printf 'sentinel\n' >"$WORK/.git/FETCH_HEAD"
  other="$BATS_TEST_TMPDIR/work/widgets.other"
  git -C "$WORK" worktree add --detach -q "$other" HEAD
  other_sha="$(git -C "$other" rev-parse HEAD)"
}

assert_source_untouched() {
  assert_eq "$src_head" "$(git -C "$WORK" rev-parse HEAD)" "source HEAD unchanged"
  assert_eq "$src_branch" "$(git -C "$WORK" branch --show-current)" "source branch unchanged"
  assert_eq "$src_status" "$(git -C "$WORK" status --porcelain)" "source status unchanged"
  assert_eq "$src_cfg" "$(git -C "$WORK" config --local --list | sort)" "source config unchanged"
  assert_eq "$other_sha" "$(git -C "$other" rev-parse HEAD)" "another worktree is untouched"
  assert_eq sentinel "$(cat "$WORK/.git/FETCH_HEAD")" "FETCH_HEAD is not rewritten"
}

# Three dependent PRs pushed as pull heads, #21 <- #22 <- #23. #22 is thin.
three_prs() {
  git -C "$seed" switch -q main
  git -C "$seed" switch -qc s1
  mkdir -p "$seed/lib"
  printf 'S1ONLY\n' >"$seed/lib/s1.sh"
  git -C "$seed" add lib/s1.sh && git -C "$seed" commit -qm s1
  sha21="$(git -C "$seed" rev-parse HEAD)"
  git -C "$seed" push -q "$REMOTE" HEAD:refs/pull/21/head
  git -C "$seed" switch -qc s2
  printf 'S2ONLY\n' >"$seed/lib/s2.sh"
  ln -s /etc/hostname "$seed/lib/s2-link"
  git -C "$seed" add lib/s2.sh lib/s2-link && git -C "$seed" commit -qm s2
  sha22="$(git -C "$seed" rev-parse HEAD)"
  git -C "$seed" push -q "$REMOTE" HEAD:refs/pull/22/head
  git -C "$seed" switch -qc s3
  printf 'S3ONLY\n' >"$seed/lib/s3.sh"
  printf '{}\n' >"$seed/package-lock.json"
  git -C "$seed" add lib/s3.sh package-lock.json && git -C "$seed" commit -qm s3
  sha23="$(git -C "$seed" rev-parse HEAD)"
  git -C "$seed" push -q "$REMOTE" HEAD:refs/pull/23/head

  pr_stack 21 "$sha21" "Stack one" "Adds the first slice." main s1 "$main_sha"
  pr_stack 22 "$sha22" "Stack two" "" s1 s2 "$sha21"
  pr_stack 23 "$sha23" "Stack three" "Adds the third slice for ENG-23." s2 s3 "$sha22"
  jq --argjson c "$linked" '.closingIssuesReferences = $c' "$FIX/pr-21.json" >"$FIX/pr-21.json.new"
  mv "$FIX/pr-21.json.new" "$FIX/pr-21.json"
  jq -n --argjson n 21 --arg base main --arg head s1 '[{number:$n, baseRefName:$base, headRefName:$head, url:"https://github.com/acme/widgets/pull/21"}]' >"$FIX/list-head-s1.json"
  jq -n --argjson n 22 --arg base s1 --arg head s2 '[{number:$n, baseRefName:$base, headRefName:$head, url:"https://github.com/acme/widgets/pull/22"}]' >"$FIX/list-head-s2.json"
  jq -n --argjson n 22 --arg base s1 --arg head s2 '[{number:$n, baseRefName:$base, headRefName:$head, url:"https://github.com/acme/widgets/pull/22"}]' >"$FIX/list-base-s1.json"
  jq -n --argjson n 23 --arg base s2 --arg head s3 '[{number:$n, baseRefName:$base, headRefName:$head, url:"https://github.com/acme/widgets/pull/23"}]' >"$FIX/list-base-s2.json"
  stack="$wreviews/stack-21" sib="$BATS_TEST_TMPDIR/work/widgets.review-21"
}

# three_prs gathered from the middle PR, no passes.
three_prs_gathered() {
  three_prs
  (cd "$WORK" && "$BERCAIL" review-pr https://github.com/acme/widgets/pull/22 --no-run) >/dev/null
}

@test "a stack: non-thin PRs pass in parallel, a thin PR only when named, all on the desk session; a middle PR re-reviewed alone and opened in tuicr directly" {
  local launcher desk_session n wt current head out
  stack_source
  three_prs_gathered
  rm -f "$LOG/pi.child" "$LOG/pi.release"
  FAKE_HOLD=1 "$BERCAIL" review-pr run --stack "$stack" >"$LOG/multi-run" 2>"$LOG/multi-err" &
  launcher=$!
  appears "$stack/pr-21/$sha21/pass.lock" || {
    echo "MULTI out=$(cat "$LOG/multi-run" 2>/dev/null) err=$(cat "$LOG/multi-err" 2>/dev/null)" >&2
    find "$stack" -name 'pass.lock' -o -name 'pass.err' -o -name 'run.json' >&2
    fail "parallel run did not lock PR 21"
  }
  appears "$stack/pr-23/$sha23/pass.lock" || {
    echo "23 missing sha=$sha23" >&2
    find "$stack/pr-23" -maxdepth 2 -type d -o -name 'pass.*' -o -name 'run.json' >&2
    echo "err23=$(cat "$stack"/pr-23/*/pass.err 2>/dev/null)" >&2
    fail "parallel run did not lock PR 23"
  }
  [[ ! -L "$stack/pr-22/$sha22/pass.lock" ]] || fail "a thin PR is not started by run without N"
  # A pass drops the stack lock once it holds its own, and still runs.
  vanishes "$stack/context.lock" || fail "passes must not hold the stack lock"
  [[ -L "$stack/pr-21/$sha21/pass.lock" && -L "$stack/pr-23/$sha23/pass.lock" ]] || fail "the passes still run"
  touch "$LOG/pi.release"
  wait_exit "$launcher" "the parallel run"
  assert_eq ready "$(jq -r .status "$stack/pr-21/$sha21/run.json")" "parallel pass 21"
  assert_eq ready "$(jq -r .status "$stack/pr-23/$sha23/run.json")" "parallel pass 23"
  [[ ! -e "$stack/pr-22/$sha22/run.json" ]] || fail "thin PR still waiting"
  "$BERCAIL" review-pr run 22 --stack "$stack" >/dev/null
  assert_eq ready "$(jq -r .status "$stack/pr-22/$sha22/run.json")" "explicit run of a thin PR"
  desk_session="$(jq -r .session_id "$stack/desk.json")"
  for n in 21 22 23; do
    assert_eq "$desk_session" "$(jq -r .session_id "$stack/pr-$n/$(jq -r --argjson n "$n" '.prs[] | select(.number == $n) | .head_sha' "$stack/stack.json")/run.json")" \
      "all stack passes share the visible desk session"
  done

  "$BERCAIL" review-pr state --stack "$stack" | jq -e '.header | test("Stack one")' >/dev/null || fail "multi header from stack.md"

  # Re-reviewing a middle PR refreshes the whole stack and reruns only that PR.
  cp "$stack/pr-21/$sha21/run.json" "$LOG/sibling-before-rereview.json"
  jq '.finished_at = "old"' "$stack/pr-22/$sha22/run.json" >"$LOG/middle-old.json"
  cp "$LOG/middle-old.json" "$stack/pr-22/$sha22/run.json"
  : >"$LOG/gh"
  "$BERCAIL" review-pr rereview 22 --stack "$stack" >/dev/null 2>"$LOG/middle-rereview.err" \
    || fail "middle re-review: $(cat "$LOG/middle-rereview.err")"
  for n in 21 22 23; do assert_has "$(<"$LOG/gh")" "pr view $n" "re-review refreshes #$n"; done
  assert_eq ready "$(jq -r 'select(.finished_at != "old") | .status' "$stack/pr-22/$sha22/run.json")" "middle pass reran"
  cmp -s "$LOG/sibling-before-rereview.json" "$stack/pr-21/$sha21/run.json" || fail "re-review reran another PR's pass"
  assert_eq "22 $sha22" "$(jq -r .current "$stack/stack.json") $(git -C "$sib" rev-parse HEAD)" "re-review restores the middle PR"

  # A direct tuicr launch opens the middle PR without a desk callback or a checkout.
  settle
  wt="$sib"
  current="$(jq -r .current "$stack/stack.json")"
  "$BERCAIL" review-pr select 21 --stack "$stack"
  head="$(git -C "$wt" rev-parse HEAD)"
  cp "$HERDR_STATE" "$LOG/middle-open-spaces.json"
  jq -n --arg wt "$wt" '{spaces:[{id:"s-middle",folder:$wt,tabs:[
    {id:"middle-shell",name:"Shell",terminals:[{terminal:"t-middle"}]},
    {id:"old-review",name:"Review #7",terminals:[{terminal:"t-old-review"}]}]}]}' >"$HERDR_STATE"
  echo 7 >"$LOG/tuicr.active"

  # An app that takes the new tab but starts no tuicr in it. Another active PR must
  # not make the requested middle PR look ready.
  printf '#!/bin/sh\n[ "$1" = "do" ] || exec "%s" "$@"\n' "$HERDR_APP_BIN" >"$FAKE_BIN/idle-app"
  chmod +x "$FAKE_BIN/idle-app"
  HERDR_APP_BIN="$FAKE_BIN/idle-app" BERCAIL_REVIEW_OPEN_WAIT=1 "$BERCAIL" review-pr open 22 --stack "$stack" \
    >"$LOG/idle-open" 2>&1 && fail "opened PR #22 with no tuicr on it"
  assert_has "$(<"$LOG/idle-open")" "did not open PR #22 within 1s" "says tuicr did not come up"
  assert_eq 7 "$(cat "$LOG/tuicr.active")" "the unrelated active PR was not accepted"

  : >"$LOG/herdr"
  out="$(BERCAIL_REVIEW_OPEN_WAIT=2 "$BERCAIL" review-pr open 22 --stack "$stack")"
  assert_eq gh:acme/widgets/pr/22 "$(jq -r .session <<<"$out")" "opens the middle PR, not the worktree's PR"
  assert_has "$(<"$LOG/herdr")" '"name":"Review #22"' "creates the requested Review tab"
  assert_eq '["tuicr","pr","22","--no-update-check"]' "$(jq -c . "$LOG/stack.argv")" "direct tuicr launch needs no desk callback"
  grep -q 'bercail-desk' "$LOG/herdr" && fail "direct open still dispatched to the desk mod"
  assert_eq "21 $head" "$(jq -r .current "$stack/stack.json") $(git -C "$wt" rev-parse HEAD)" "open does not switch the worktree"
  cp "$LOG/middle-open-spaces.json" "$HERDR_STATE"
  "$BERCAIL" review-pr select "$current" --stack "$stack"
  assert_source_untouched
}

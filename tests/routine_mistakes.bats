#!/usr/bin/env bats
# The mistakes routine (src/routineMistakes.ts): which groups it finds from a
# stand-in mistakes ledger, run as bercail routine run runs it. Stand-ins for
# hc, bd and entire; real git and the real runner. Each @test is its own HOME.

assert_eq() { [[ "$1" == "$2" ]] || fail "$3: expected '$1' got '$2'"; }

setup() {
  load test_helper
  isolate
  need git jq flock sha256sum node
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH" TZ=UTC
  export HC_BIN="$BATS_TEST_TMPDIR/bin/hc" ENTIRE_DATA="$BATS_TEST_TMPDIR/entire"
  unset HC_TERMINAL_ID
  STATE="$XDG_STATE_HOME/bercail/shep"
  mkdir -p "$STATE/inbox" "$XDG_CONFIG_HOME/bercail" "$ENTIRE_DATA"
  printf '[routine.mistakes]\nrun = "mistakes"\nat = "Mon 08:00"\n' >"$XDG_CONFIG_HOME/bercail/config.toml"
  printf '#!/usr/bin/env bash\nprintf %s\n' "'{\"terminals\":[]}'" >"$HC_BIN"
  # bd lists every issue of the repo it runs in from .beads/fake/list.json; a
  # .beads/fake/list.hook runs first, and one that fails is bd's status.
  cat >"$BATS_TEST_TMPDIR/bin/bd" <<'SH'
#!/usr/bin/env bash
dir="$(git rev-parse --show-toplevel)/.beads/fake"
[[ "$1" == list ]] || exit 2
[[ ! -f "$dir/list.hook" ]] || bash "$dir/list.hook" || exit
cat "$dir/list.json"
SH
  # entire knows one repo, r-kvm, and the trails in $ENTIRE_DATA/<n>.json.
  cat >"$BATS_TEST_TMPDIR/bin/entire" <<'SH'
#!/usr/bin/env bash
case "$1 $2" in
  "repo view") echo '{"id":"r-kvm"}' ;;
  "trail show") cat "$ENTIRE_DATA/$3.json" 2>/dev/null || exit 1 ;;
  *) exit 2 ;;
esac
SH
  chmod +x "$HC_BIN" "$BATS_TEST_TMPDIR/bin/bd" "$BATS_TEST_TMPDIR/bin/entire"

  # app: a repo with beads, known to Shep. kvm: an Entire repo, with trails.
  git_init "$HOME/Work/app"
  git_init "$HOME/Work/kvm"
  git -C "$HOME/Work/kvm" remote add origin entire://aws-us-east-2.entire.io/et/lab/kvm
  APP="$(cd "$HOME/Work/app" && pwd -P)"
  mkdir -p "$APP/.beads/fake"
  printf '.beads/\n' >>"$APP/.git/info/exclude"
  echo '[]' >"$APP/.beads/fake/list.json"
  printf '%s\n' "$APP" >"$STATE/repos"
}

# group ID: a group of the ledger, counted against a tool, with its one key k-ID.
group() {
  local file="$STATE/mistake-groups.json"
  [[ -f "$file" ]] || echo '{"groups":{},"keys":{}}' >"$file"
  jq --arg g "$1" '.groups[$g] = {name: "Group \($g)", against: "tool"} | .keys["k-\($g)"] = $g' "$file" >"$file.tmp"
  mv "$file.tmp" "$file"
}

# seen ID AT [ISSUE] [REPO]: group ID's key happened at AT, naming ISSUE in REPO.
seen() {
  jq -nc --arg k "k-$1" --arg at "$2" --arg i "${3:-}" --arg r "${4:-}" \
    '{at: $at, key: $k, what: "seen \($at)"} + (if $r == "" then {} else {repo: $r} end) + (if $i == "" then {} else {issue: $i} end)' \
    >>"$STATE/mistakes.jsonl"
}

# issue ID STATUS [LABEL] [CLOSED_AT]: an issue of app.
issue() {
  local file="$APP/.beads/fake/list.json"
  jq --arg id "$1" --arg s "$2" --arg l "${3:-}" --arg c "${4:-}" \
    'map(select(.id != $id)) + [{id: $id, title: "Issue \($id)", status: $s,
       labels: (if $l == "" then [] else [$l] end), closed_at: (if $c == "" then null else $c end)}]' "$file" >"$file.tmp"
  mv "$file.tmp" "$file"
}

# trail N STATUS PHASE: a trail of kvm.
trail() {
  jq -n --argjson n "$1" --arg s "$2" --arg p "$3" '{number: $n, title: "Trail \($n)", status: $s, phase: $p, repoIds: ["r-kvm"]}' \
    >"$ENTIRE_DATA/$1.json"
}

# What the query prints, run as the runner runs it: from HOME, nothing on stdin.
query() { (cd "$HOME" && BERCAIL_ROOT="$ROOT" node "$ROOT/src/main.ts" routine query mistakes mistakes </dev/null); }

@test "the mistakes routine does not count a mistake seen in the second its fix closed" {
  group G1
  seen G1 2026-11-01T00:00:00Z
  seen G1 2026-11-10T12:00:00Z
  issue a-1 closed mistake:G1 2026-11-10T12:00:00.9Z
  assert_eq "" "$(query)" "the same second"
  issue a-1 closed mistake:G1 2026-11-10T11:59:59.9Z
  # The first query kept its count, and the runner never kept that run.
  assert_eq "mistake:G1 a-1" "$(query | jq -r '"\(.key) \(.issue)"')" "the second after"
}

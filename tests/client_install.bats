#!/usr/bin/env bats
# bats file_tags=smoke
# install.sh --client MACHINE puts only the Herdr app half of bercail on a laptop
# whose bercail runs on MACHINE: the CLI, the layout, the mods, the keys and
# [herdr] backend. Later updates stay that way, and doctor checks the backend.

# This checkout's files, committed and tagged as this version's release: the
# upstream each test clones. Built once; tests clone it, never change it.
setup_file() {
  load test_helper
  local seed="$BATS_FILE_TMPDIR/seed" version
  version="$(sed -n 's/^BERCAIL_VERSION="\(.*\)"$/\1/p' "$ROOT/lib/common.sh")"
  mkdir -p "$seed"
  (cd "$ROOT" && git ls-files -co --exclude-standard \
    | while IFS= read -r f; do [[ -e "$f" ]] && printf '%s\0' "$f"; done \
    | tar --null -T - -cf -) | tar -x -C "$seed"
  git -C "$seed" init -q -b master
  git -C "$seed" add -A
  git -C "$seed" -c user.email=test@example.com -c user.name=test commit -qm "release: v$version"
  git -C "$seed" tag "v$version"
  git clone -q --bare "$seed" "$BATS_FILE_TMPDIR/seed.git"
}

setup() {
  load test_helper
  isolate
  B="$BATS_TEST_TMPDIR/bin"
  LOG="$BATS_TEST_TMPDIR/calls.log"
  : >"$LOG"
  # herdr-app: check passes. hc exec --on box: what $BATS_TEST_TMPDIR/backend says,
  # the first line of `bercail help` there, or hc's error for an unknown machine.
  cat >"$B/herdr-app" <<'EOF'
#!/bin/sh
exit 0
EOF
  cat >"$B/hc" <<EOF
#!/bin/sh
printf 'hc %s\n' "\$*" >>"$LOG"
[ "\$1 \$2" = "exec --on" ] || exit 0
if [ "\$3" != box ]; then
  printf '{"error":{"code":"machine_unknown","message":"no machine named %s"}}\n' "\$3" >&2
  exit 1
fi
cat "$BATS_TEST_TMPDIR/backend" 2>/dev/null || exit 127
EOF
  # Nothing a full install would reach for: no network, no package manager.
  for cmd in mise curl sudo pi tuicr; do
    printf '#!/bin/sh\nprintf "%s %%s\\n" "$*" >>"%s"\nexit 1\n' "$cmd" "$LOG" >"$B/$cmd"
  done
  chmod +x "$B"/*
  export PATH="$B:/usr/bin:/bin"
  unset INSTALL_SRC BERCAIL_PACKAGED BERCAIL_LIB
  CONFIG="$HOME/.config/bercail/config.toml"
  APP="$HOME/.config/herdr-app"
  printf 'bercail v%s\n\nInstall ...\n' "$(sed -n 's/^BERCAIL_VERSION="\(.*\)"$/\1/p' "$ROOT/lib/common.sh")" >"$BATS_TEST_TMPDIR/backend"
}

client_install() {
  out="$(bash "$ROOT/install.sh" --yes --client box 2>&1)" || fail "install --client: $out"
}

# The tree at $1 has a compiled bercail.
compiled_in() {
  [[ -f "$1/libexec/bercail.mjs" ]] || fail "no compiled bercail in $1: $out"
}

# A client installed from a clone at $CLONE (~/Work/bercail), on the tag github.com names
# as the latest release. $UP answers for github.com/simoncrypta/bercail, so the
# clone's origin and the upstream update checks are the same repo until a test
# says otherwise.
clone_install() {
  UP="$BATS_TEST_TMPDIR/upstream.git" CLONE="${CLONE:-$HOME/Work/bercail}"
  VERSION="$(sed -n 's/^BERCAIL_VERSION="\(.*\)"$/\1/p' "$ROOT/lib/common.sh")"
  git clone -q --bare "$BATS_FILE_TMPDIR/seed.git" "$UP"
  export GIT_CONFIG_GLOBAL="$HOME/.gitconfig"
  git config --global url."$UP".insteadOf https://github.com/simoncrypta/bercail
  git config --global user.email test@example.com
  git config --global user.name test
  git clone -q https://github.com/simoncrypta/bercail "$CLONE"
  git -C "$CLONE" switch -q --detach "v$VERSION"
  # npm ci, as in a clone that builds the compiled bercail: links to this checkout's packages.
  mkdir "$CLONE/node_modules"
  ln -s "$ROOT"/node_modules/* "$ROOT/node_modules/.bin" "$ROOT/node_modules/.package-lock.json" "$CLONE/node_modules/"
  printf 'v%s\n' "$VERSION" >"$BATS_TEST_TMPDIR/latest"
  # github.com's /releases/latest redirect, to the tag in $BATS_TEST_TMPDIR/latest.
  cat >"$B/curl" <<EOF
#!/bin/sh
case "\$*" in
  *simoncrypta/bercail/releases/latest*)
    [ -f "$BATS_TEST_TMPDIR/latest" ] || exit 22
    printf 'https://github.com/simoncrypta/bercail/releases/tag/%s' "\$(cat "$BATS_TEST_TMPDIR/latest")" ;;
  *) printf 'curl %s\n' "\$*" >>"$LOG"; exit 1 ;;
esac
EOF
  chmod +x "$B/curl"
  out="$(bash "$CLONE/install.sh" --yes --client box 2>&1)" || fail "install --client: $out"
  # A line no deploy writes: still here after an update means nothing was redeployed.
  printf '# not redeployed\n' >>"$HOME/.local/share/bercail/lib/common.sh"
}

# Upstream cuts release $1, a commit past the one the clone sits on; with $2,
# that commit adds the file $2.
upstream_release() {
  local work="$BATS_TEST_TMPDIR/up-work"
  git clone -q "$UP" "$work"
  [[ -z "${2:-}" ]] || { printf 'release\n' >"$work/$2" && git -C "$work" add "$2"; }
  git -C "$work" commit -q --allow-empty -m "release: $1"
  git -C "$work" tag "$1"
  git -C "$work" push -q origin HEAD:master "$1"
  printf '%s\n' "$1" >"$BATS_TEST_TMPDIR/latest"
}

# Run CMD... with no controlling terminal, as the post-update hook or CI does:
# update's question reads /dev/tty, so from a desk's pane it would wait there.
no_tty() {
  need setsid
  setsid -w "$@" </dev/null
}

# bercail update from a terminal where the person types $1 at any question.
# Sets $out and $status.
update_typing() {
  need script
  status=0
  out="$(printf '%s\n' "$1" | SHELL=/bin/bash timeout 60 script -qec "$(printf '%q ' "$HOME/.local/bin/bercail" update)" /dev/null 2>&1)" || status=$?
  out="${out//$'\r'/}"
}

redeployed() {
  ! grep -q '^# not redeployed$' "$HOME/.local/share/bercail/lib/common.sh"
}

# The two lines `bercail help` starts with, from the bercail at $1.
help_head() {
  "$1" help 2>&1 | sed -n 1,2p
}

# A backend whose `bercail help` names this version and build $1.
backend_build() {
  printf 'bercail v%s\nBuild: %s\n\nInstall ...\n' "$VERSION" "$1" >"$BATS_TEST_TMPDIR/backend"
}

# Only the Herdr app half and the CLI are here.
expect_client_only() {
  local what
  for what in layouts/bercail.json mods/bercail-desk/main.js mods/bercail-shep/main.js \
    mods/bercail-spaces/main.js mods/bercail-agents/main.js mods/bercail-review/main.js; do
    [[ -f "$APP/$what" ]] || fail "$1: no $what"
  done
  jq -e '.["layout:bercail"]["ctrl-shift-a"] == "bercail-desk.agent"' "$APP/keys.json" >/dev/null \
    || fail "$1: no layout:bercail keys"
  jq -e '.terminal["ctrl-shift-c"] == "terminal.copy" and .terminal["ctrl-shift-v"] == "terminal.paste"
      and ([.global[]] | index("tab.new") and index("layout.switch"))' \
    "$APP/keys.json" >/dev/null || fail "$1: no Herdr default keys: $(cat "$APP/keys.json")"
  [[ -x "$HOME/.local/bin/bercail" ]] || fail "$1: no bercail CLI"
  for what in .agents .pi .config/worktrunk .config/bercail/shell .config/herdr-core \
    .local/bin/bercail-desk-agent .local/share/bercail/pi .local/share/bercail/pi-extensions .bashrc .zshrc; do
    [[ ! -e "$HOME/$what" ]] || fail "$1 deployed ~/$what"
  done
  ! grep -qE '^(mise|curl|sudo|pi|tuicr) ' "$LOG" || fail "$1 reached for: $(cat "$LOG")"
}

@test "install --client deploys the CLI, layout, mods, keys and backend only" {
  client_install
  expect_client_only "install --client"
  [[ "$(cat "$CONFIG")" == $'[herdr]\nbackend = "box"' ]] || fail "config.toml: $(cat "$CONFIG")"
  [[ "$(cat "$HOME/.local/share/bercail/install-mode")" == client ]] || fail "mode not recorded"
}

@test "bercail update on a client stays client-only and keeps its backend" {
  clone_install
  out="$("$HOME/.local/bin/bercail" update 2>&1)" || fail "update: $out"
  grep -q "bercail client updated (v$VERSION)" <<<"$out" || fail "not the client update: $out"
  redeployed || fail "did not redeploy: $out"
  expect_client_only "update"
  grep -qx 'backend = "box"' "$CONFIG" || fail "backend lost: $(cat "$CONFIG")"
}

@test "bercail update gives a client's keys.json from an earlier bercail Herdr's default keys" {
  clone_install
  jq 'del(.terminal, .global)' "$APP/keys.json" >"$BATS_TEST_TMPDIR/k" && mv "$BATS_TEST_TMPDIR/k" "$APP/keys.json"
  jq 'del(.terminal)' "$ROOT/bercail/keys.json" >"$HOME/.local/share/bercail/herdr-app/keys.json"
  out="$("$HOME/.local/bin/bercail" update 2>&1)" || fail "update: $out"
  expect_client_only "update"
}

@test "update on a client refuses a clone behind the latest release, and names the checkout" {
  clone_install
  upstream_release v99.0.0
  run no_tty "$HOME/.local/bin/bercail" update
  [[ "$status" -eq 1 ]] || fail "updated a stale clone: $output"
  ! redeployed || fail "redeployed the stale clone: $output"
  ! grep -qE '\[y/N\]|/dev/tty' <<<"$output" || fail "reached for a terminal it has not got: $output"
  grep -q "$CLONE is at v$VERSION, not bercail v99.0.0" <<<"$output" || fail "no reason: $output"
  grep -qF "git -C $CLONE fetch --no-tags https://github.com/simoncrypta/bercail refs/tags/v99.0.0 && git -C $CLONE switch --detach FETCH_HEAD" <<<"$output" \
    || fail "no checkout command: $output"
}

@test "update on a client deploys once the checkout it printed has run, from a path with a space" {
  CLONE="$HOME/Work/my bercail"
  clone_install
  upstream_release v99.0.0
  run no_tty "$HOME/.local/bin/bercail" update
  [[ "$status" -eq 1 ]] || fail "updated a stale clone: $output"
  checkout="$(sed -n 's/^  \(git -C .*\)$/\1/p' <<<"$output")"
  [[ -n "$checkout" ]] || fail "no checkout command: $output"
  eval "$checkout" || fail "the printed command failed: $checkout"
  out="$("$HOME/.local/bin/bercail" update 2>&1)" || fail "update: $out"
  redeployed || fail "did not redeploy: $out"
  [[ "$out" != *"dev build"* ]] || fail "called the release a dev build: $out"
  [[ "$out" == *"source: $CLONE (detached @ "*", v99.0.0)"* ]] || fail "no release in the source: $out"
}

@test "update on a client checks the clone against upstream's tag, not a local one" {
  clone_install
  upstream_release v99.0.0
  git -C "$CLONE" commit -q --allow-empty -m "not the release"
  git -C "$CLONE" tag v99.0.0
  run no_tty "$HOME/.local/bin/bercail" update
  [[ "$status" -eq 1 ]] || fail "took the local tag: $output"
  ! redeployed || fail "redeployed: $output"
}

@test "update on a client, asked on a terminal, checks out the latest release in a clean clone and deploys it" {
  clone_install
  upstream_release v99.0.0
  # Git omits the SSH username and trailing .git/ from FETCH_HEAD.
  git config --global --unset url."$UP".insteadOf
  git config --global url."git@fixture:$UP/".insteadOf https://github.com/simoncrypta/bercail
  printf '#!/bin/sh\nexec git-upload-pack "$UP"\n' >"$B/ssh"
  chmod +x "$B/ssh"
  export UP GIT_SSH="$B/ssh" GIT_SSH_VARIANT=ssh
  update_typing y
  [[ "$status" -eq 0 ]] || fail "update: $out"
  grep -qF "$CLONE is at v$VERSION, not bercail v99.0.0. Check out v99.0.0 there (detached HEAD) and update? [y/N]" <<<"$out" \
    || fail "no question: $out"
  [[ "$(git -C "$CLONE" rev-parse HEAD)" == "$(git -C "$UP" rev-parse 'v99.0.0^{commit}')" ]] \
    || fail "clone not on v99.0.0: $(git -C "$CLONE" log --oneline -1)"
  ! git -C "$CLONE" symbolic-ref -q HEAD >/dev/null || fail "moved a branch: $(git -C "$CLONE" symbolic-ref HEAD)"
  redeployed || fail "did not redeploy: $out"
  [[ "$out" != *"dev build"* ]] || fail "called the release a dev build: $out"
}

@test "update on a client, answered no on a terminal, leaves a stale clone where it is and deploys nothing" {
  clone_install
  upstream_release v99.0.0
  before="$(git -C "$CLONE" rev-parse HEAD)"
  update_typing n
  [[ "$status" -eq 1 ]] || fail "updated after no: $out"
  grep -qF '[y/N]' <<<"$out" || fail "never asked: $out"
  grep -qF "git -C $CLONE fetch --no-tags https://github.com/simoncrypta/bercail refs/tags/v99.0.0" <<<"$out" \
    || fail "no checkout command: $out"
  [[ "$(git -C "$CLONE" rev-parse HEAD)" == "$before" ]] || fail "moved the clone after no"
  ! redeployed || fail "redeployed: $out"
}

@test "update on a client does not ask, even on a terminal, under BERCAIL_NO_PROMPT or with changes in the clone" {
  clone_install
  upstream_release v99.0.0
  before="$(git -C "$CLONE" rev-parse HEAD)"
  BERCAIL_NO_PROMPT=1 update_typing y
  [[ "$status" -eq 1 ]] || fail "updated under BERCAIL_NO_PROMPT: $out"
  ! grep -qF '[y/N]' <<<"$out" || fail "asked under BERCAIL_NO_PROMPT: $out"
  printf 'local\n' >"$CLONE/untracked.txt"
  update_typing y
  [[ "$status" -eq 1 ]] || fail "updated a changed clone: $out"
  ! grep -qF '[y/N]' <<<"$out" || fail "asked about a changed clone: $out"
  [[ "$(git -C "$CLONE" rev-parse HEAD)" == "$before" ]] || fail "moved the clone"
  ! redeployed || fail "redeployed: $out"
}

@test "update on a client, answered yes, checks out its own clone, not the repo GIT_DIR names" {
  clone_install
  git clone -q "$UP" "$HOME/other"
  other="$(git -C "$HOME/other" rev-parse HEAD)"
  upstream_release v99.0.0
  GIT_DIR="$HOME/other/.git" GIT_WORK_TREE="$HOME/other" update_typing y
  [[ "$status" -eq 0 ]] || fail "update: $out"
  [[ "$(git -C "$HOME/other" rev-parse HEAD)" == "$other" ]] || fail "checked out the other repo"
  git -C "$HOME/other" symbolic-ref -q HEAD >/dev/null || fail "detached the other repo"
  [[ "$(git -C "$CLONE" rev-parse HEAD)" == "$(git -C "$UP" rev-parse 'v99.0.0^{commit}')" ]] \
    || fail "clone not on v99.0.0: $(git -C "$CLONE" log --oneline -1)"
  redeployed || fail "did not redeploy: $out"
}

@test "update on a client, answered yes, keeps an ignored file the release would overwrite, and deploys nothing" {
  clone_install
  upstream_release v99.0.0 local.conf
  printf 'local.conf\n' >>"$CLONE/.git/info/exclude"
  printf 'mine\n' >"$CLONE/local.conf"
  before="$(git -C "$CLONE" rev-parse HEAD)"
  update_typing y
  [[ "$status" -eq 1 ]] || fail "went on: $out"
  [[ "$(cat "$CLONE/local.conf")" == mine ]] || fail "overwrote the ignored file: $(cat "$CLONE/local.conf")"
  [[ "$(git -C "$CLONE" rev-parse HEAD)" == "$before" ]] || fail "moved the clone"
  grep -qF "could not check out v99.0.0 in $CLONE; nothing was updated" <<<"$out" || fail "no reason: $out"
  ! grep -qF 'switch --detach FETCH_HEAD' <<<"$out" || fail "offered a checkout that overwrites it: $out"
  ! redeployed || fail "redeployed: $out"
}

@test "update on a client, answered yes, refuses a clone that has changes once it is checked out" {
  clone_install
  upstream_release v99.0.0
  # Stands in for an edit made while the question waited: one the switch carries along.
  printf '#!/bin/sh\nprintf "late\\n" >late.txt\n' >"$CLONE/.git/hooks/post-checkout"
  chmod +x "$CLONE/.git/hooks/post-checkout"
  update_typing y
  [[ "$status" -eq 1 ]] || fail "deployed a changed clone: $out"
  grep -qF "$CLONE is on v99.0.0 but has changes" <<<"$out" || fail "no reason: $out"
  ! redeployed || fail "redeployed: $out"
}

@test "update on a client refuses a clone on the release with changes in it" {
  clone_install
  git -C "$CLONE" config status.showUntrackedFiles no
  printf 'local\n' >"$CLONE/untracked.txt"
  run "$HOME/.local/bin/bercail" update
  [[ "$status" -ne 0 ]] || fail "updated a changed clone: $output"
  ! redeployed || fail "redeployed: $output"
  grep -q "$CLONE is on v$VERSION but has changes" <<<"$output" || fail "no reason: $output"
}

@test "update on a client that cannot find the latest release says so, and deploys nothing" {
  clone_install
  rm "$BATS_TEST_TMPDIR/latest"
  run "$HOME/.local/bin/bercail" update
  [[ "$status" -ne 0 ]] || fail "updated unchecked: $output"
  ! redeployed || fail "redeployed: $output"
  grep -q 'cannot find the latest bercail release on github.com' <<<"$output" || fail "no reason: $output"
  grep -q 'BERCAIL_REF=HEAD' <<<"$output" || fail "no way through: $output"
}

@test "update on a client refuses a BERCAIL_REF that is no tag upstream, even a branch the clone sits on" {
  clone_install
  run env BERCAIL_REF=master "$HOME/.local/bin/bercail" update
  [[ "$status" -ne 0 ]] || fail "updated: $output"
  ! redeployed || fail "redeployed: $output"
  grep -q 'cannot fetch the tag master from https://github.com/simoncrypta/bercail' <<<"$output" || fail "no reason: $output"
}

@test "BERCAIL_REF pins a client's clone to a release other than the latest" {
  clone_install
  upstream_release v99.0.0
  git -C "$CLONE" tag -d "v$VERSION"
  git -C "$CLONE" tag local-only
  out="$(BERCAIL_REF="v$VERSION" "$HOME/.local/bin/bercail" update 2>&1)" || fail "update: $out"
  redeployed || fail "did not redeploy: $out"
  [[ "$out" == *"source: $CLONE (detached @ "*", v$VERSION)"* ]] || fail "not the pinned release: $out"
}

@test "BERCAIL_REF=HEAD deploys a client's clone as it sits, as a dev build" {
  clone_install
  upstream_release v99.0.0
  printf 'local\n' >"$CLONE/untracked.txt"
  out="$(BERCAIL_REF=HEAD "$HOME/.local/bin/bercail" update 2>&1)" || fail "update: $out"
  redeployed || fail "did not redeploy: $out"
  grep -q "deploying $CLONE as it sits (v$VERSION, with changes): a dev build" <<<"$out" || fail "no warning: $out"
}

@test "bercail help names the commit a clean clone deployed, on the line after its version" {
  need_compiled
  clone_install
  sha="$(git -C "$CLONE" rev-parse HEAD)"
  [[ "$(help_head "$HOME/.local/bin/bercail")" == "bercail v$VERSION"$'\n'"Build: $sha" ]] \
    || fail "help: $(help_head "$HOME/.local/bin/bercail")"
}

@test "the installed build stays the deployed one when the clone moves on, wherever bercail runs from" {
  need_compiled
  clone_install
  sha="$(git -C "$CLONE" rev-parse HEAD)"
  git -C "$CLONE" commit -q --allow-empty -m "after the deploy"
  printf 'local\n' >"$CLONE/untracked.txt"
  [[ "$(cd "$CLONE" && help_head "$HOME/.local/bin/bercail" | sed -n 2p)" == "Build: $sha" ]] \
    || fail "read the clone, not the snapshot: $(cd "$CLONE" && help_head "$HOME/.local/bin/bercail")"
}

@test "a clone's own bercail names its current commit, and dirty with an untracked file" {
  need_compiled
  clone_install
  git -C "$CLONE" commit -q --allow-empty -m "after the deploy"
  [[ "$(help_head "$CLONE/bin/bercail" | sed -n 2p)" == "Build: $(git -C "$CLONE" rev-parse HEAD)" ]] \
    || fail "clone: $(help_head "$CLONE/bin/bercail")"
  git -C "$CLONE" config status.showUntrackedFiles no
  printf 'local\n' >"$CLONE/untracked.txt"
  [[ "$(help_head "$CLONE/bin/bercail" | sed -n 2p)" == "Build: dirty" ]] \
    || fail "untracked file: $(help_head "$CLONE/bin/bercail")"
}

@test "each deploy replaces the recorded build: dirty, then the clean commit" {
  need_compiled
  clone_install
  printf 'local\n' >"$CLONE/untracked.txt"
  out="$(BERCAIL_REF=HEAD "$HOME/.local/bin/bercail" update 2>&1)" || fail "update: $out"
  [[ "$(help_head "$HOME/.local/bin/bercail" | sed -n 2p)" == "Build: dirty" ]] \
    || fail "dirty deploy: $(help_head "$HOME/.local/bin/bercail")"
  rm "$CLONE/untracked.txt"
  out="$("$HOME/.local/bin/bercail" update 2>&1)" || fail "update: $out"
  [[ "$(help_head "$HOME/.local/bin/bercail" | sed -n 2p)" == "Build: $(git -C "$CLONE" rev-parse HEAD)" ]] \
    || fail "clean deploy kept the old build: $(help_head "$HOME/.local/bin/bercail")"
}

@test "a tree with no git and no archived commit deploys as build unknown, even under a repo" {
  local tree="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$tree"
  # A dotfiles repo at HOME holds the installed lib/: not the build's.
  git -C "$HOME" init -q
  git -C "$HOME" -c user.email=t@t -c user.name=t commit -q --allow-empty -m dotfiles
  git -C "$BATS_FILE_TMPDIR/seed.git" archive HEAD | tar -x -C "$tree"
  need_compiled
  package_compiled "$tree"
  printf '$Format:%%H$\n' >"$tree/build-id"
  out="$(bash "$tree/install.sh" --yes --client box 2>&1)" || fail "install --client: $out"
  [[ "$(help_head "$HOME/.local/bin/bercail" | sed -n 2p)" == "Build: unknown" ]] \
    || fail "help: $(help_head "$HOME/.local/bin/bercail")"
}

@test "a plain install over a client stays client-only" {
  client_install
  out="$(bash "$ROOT/install.sh" --yes 2>&1)" || fail "install: $out"
  expect_client_only "a plain install"
}

@test "dry-run on a client plans the client half only" {
  client_install
  out="$("$HOME/.local/bin/bercail" dry-run 2>&1)" || fail "dry-run: $out"
  grep -q 'would record a client install' <<<"$out" || fail "no client plan: $out"
  # The source lines name this checkout and its branch, which can say worktrunk.
  local plan="${out//"$ROOT"/SRC}" branch
  branch="$(git -C "$ROOT" symbolic-ref --quiet --short HEAD || true)"
  if [[ -n "$branch" ]]; then
    plan="${plan//"($branch @"/(BRANCH @}"
    plan="${plan//"'$branch'"/BRANCH}"
  fi
  ! grep -qE '\.agents/skills|worktrunk|bercail-desk-agent' <<<"$plan" || fail "dry-run plans the full install: $out"
}

@test "install --client sets the backend in an existing config and keeps the rest" {
  mkdir -p "${CONFIG%/*}"
  printf '[layout]\nreview = "tuicr"\n\n[herdr]\n# where bercail runs\nbackend = "old"\nother = 1\n' >"$CONFIG"
  client_install
  [[ "$(cat "$CONFIG")" == $'[layout]\nreview = "tuicr"\n\n[herdr]\nbackend = "box"\n# where bercail runs\nother = 1' ]] \
    || fail "config.toml: $(cat "$CONFIG")"
}

@test "install --client stops when the linked config is read-only" {
  mkdir -p "${CONFIG%/*}"
  printf '[herdr]\nbackend = "old"\n' >"$HOME/dotfiles.toml"
  chmod 444 "$HOME/dotfiles.toml"
  ln -s "$HOME/dotfiles.toml" "$CONFIG"
  run bash "$ROOT/install.sh" --yes --client box
  [[ "$status" -ne 0 ]] || fail "went on: $output"
  [[ "$output" == *"$CONFIG"*"backend did not change"* ]] || fail "no reason: $output"
  [[ "$output" != *'set [herdr] backend = "box"'* ]] || fail "claimed success: $output"
  [[ -L "$CONFIG" && "$(cat "$CONFIG")" == $'[herdr]\nbackend = "old"' ]] || fail "changed the link or its target"
  [[ ! -e "$HOME/.local/share/bercail/install-mode" ]] || fail "recorded a client"
}

@test "install --client keeps the linked config intact after a short write" {
  mkdir -p "${CONFIG%/*}"
  printf '[herdr]\nbackend = "old"\n\n[layout]\nreview = "tuicr"\n' >"$HOME/dotfiles.toml"
  ln -s "$HOME/dotfiles.toml" "$CONFIG"
  cp "$CONFIG" "$BATS_TEST_TMPDIR/before"
  sed 's/"old"/"box"/' "$CONFIG" >"$BATS_TEST_TMPDIR/after"
  # Fail only the write of the new config, after the backend but before [layout].
  cat >"$B/cp" <<'EOF'
#!/bin/sh
cmd=${0##*/}
if [ -f "$1" ] && cmp -s "$1" "$BATS_TEST_TMPDIR/after"; then
  if [ "$cmd" = cp ]; then exec >"$2"; fi
  head -n 2 "$1"
  echo "short write from $cmd" >&2
  exit 1
fi
exec "/bin/$cmd" "$@"
EOF
  chmod +x "$B/cp"
  ln -s cp "$B/cat"
  run bash "$ROOT/install.sh" --yes --client box
  [[ "$status" -ne 0 && "$output" == *"short write from "* ]] || fail "missed the write: $output"
  [[ "$output" == *"$CONFIG"*"backend did not change"* ]] || fail "no reason: $output"
  [[ "$output" != *"install: $HOME/dotfiles.toml"* ]] || fail "claimed an install: $output"
  [[ "$(readlink "$CONFIG")" == "$HOME/dotfiles.toml" ]] || fail "changed the link"
  cmp -s "$CONFIG" "$BATS_TEST_TMPDIR/before" || fail "config.toml changed: $(cat "$CONFIG")"
}

@test "a cleanup error after replacing config does not undo the backend change" {
  mkdir -p "${CONFIG%/*}"
  printf '[herdr]\nbackend = "old"\n' >"$HOME/dotfiles.toml"
  ln -s "$HOME/dotfiles.toml" "$CONFIG"
  cat >"$B/rm" <<'EOF'
#!/bin/sh
case "$2" in "$HOME"/.bc-*) echo 'cleanup failed' >&2; exit 1 ;; esac
exec /bin/rm "$@"
EOF
  chmod +x "$B/rm"
  run bash "$ROOT/install.sh" --yes --client box
  [[ "$output" == *'cleanup failed'* && "$(cat "$CONFIG")" == $'[herdr]\nbackend = "box"' ]] || fail "$output"
  [[ "$status" -eq 0 && "$output" != *'backend did not change'* ]] || fail "$output"
}

@test "install --client leaves a config it cannot follow as it is, and stops" {
  mkdir -p "${CONFIG%/*}"
  printf '[policy."~/r"]\nrules = """\n[herdr]\n"""\n' >"$CONFIG"
  cp "$CONFIG" "$BATS_TEST_TMPDIR/before"
  run bash "$ROOT/install.sh" --yes --client box
  [[ "$status" -ne 0 ]] || fail "went on: $output"
  grep -q 'set backend = "box" under \[herdr\] by hand' <<<"$output" || fail "no way out: $output"
  cmp -s "$CONFIG" "$BATS_TEST_TMPDIR/before" || fail "config.toml changed: $(cat "$CONFIG")"
  [[ ! -e "$HOME/.local/share/bercail/install-mode" ]] || fail "recorded a client"
}

@test "install --client refuses a name that is no machine name, and writes nothing" {
  run bash "$ROOT/install.sh" --yes --client 'box"; rm -rf ~'
  [[ "$status" -ne 0 ]] || fail "accepted: $output"
  grep -q 'not a machine name' <<<"$output" || fail "no reason: $output"
  [[ ! -e "$HOME/.config" && ! -e "$HOME/.local" ]] || fail "wrote files: $(find "$HOME" -mindepth 1)"
}

@test "doctor on a client checks the Herdr app half and the backend, and nothing else" {
  need_compiled
  client_install
  compiled_in "$HOME/.local/share/bercail"
  out="$("$HOME/.local/bin/bercail" doctor 2>&1)" || fail "doctor: $out"
  grep -q 'ok  backend box runs bercail v' <<<"$out" || fail "no backend check: $out"
  grep -q 'ok  Herdr layout bercail' <<<"$out" || fail "no layout check: $out"
  [[ "$(grep -E '^[A-Z][a-z ]+:$' <<<"$out")" == $'Dependencies:\nHerdr app:\nBackend:' ]] \
    || fail "checks more than the client half: $out"
  ! grep -qE '^  [a-z]+  (pi|wt|bd|fzf|git|tuicr) ' <<<"$out" || fail "checks the backend's tools: $out"
}

@test "doctor on a client names no older side for a version it cannot order" {
  need_compiled
  client_install
  compiled_in "$HOME/.local/share/bercail"
  printf 'bercail v%s-rc.1\n' "$(sed -n 's/^BERCAIL_VERSION="\(.*\)"$/\1/p' "$ROOT/lib/common.sh")" >"$BATS_TEST_TMPDIR/backend"
  run "$HOME/.local/bin/bercail" doctor
  [[ "$status" -ne 0 ]] || fail "passed: $output"
  grep -q '(run bercail update on the older one)' <<<"$output" || fail "guessed a side: $output"
}

@test "doctor on a client behind its backend says to update here, and what update checks a clone against" {
  need_compiled
  clone_install
  compiled_in "$HOME/.local/share/bercail"
  printf 'bercail v99.0.0\n' >"$BATS_TEST_TMPDIR/backend"
  run "$HOME/.local/bin/bercail" doctor
  [[ "$status" -ne 0 ]] || fail "passed: $output"
  grep -qF "(run bercail update here: it checks $CLONE against the latest release and names the checkout)" <<<"$output" \
    || fail "no advice: $output"
}

@test "doctor on a client fails on a backend with the same version at another commit, and names both" {
  need_compiled
  clone_install
  compiled_in "$HOME/.local/share/bercail"
  sha="$(git -C "$CLONE" rev-parse HEAD)"
  other="$(printf '%040d' 7)"
  backend_build "$other"
  run "$HOME/.local/bin/bercail" doctor
  [[ "$status" -ne 0 ]] || fail "passed: $output"
  grep -qF "bercail on box is v$VERSION at $other, this client was deployed from $sha" <<<"$output" \
    || fail "no mismatch: $output"
  ! grep -qE 'update (here|on box)' <<<"$output" || fail "picked a side: $output"
}

@test "doctor on a client passes a backend at the same commit, or one that names no commit" {
  need_compiled
  clone_install
  compiled_in "$HOME/.local/share/bercail"
  for build in "$(git -C "$CLONE" rev-parse HEAD)" dirty unknown; do
    backend_build "$build"
    out="$("$HOME/.local/bin/bercail" doctor 2>&1)" || fail "build $build: $out"
  done
  # A Build line that is not the one after the version is not the backend's build.
  printf 'bercail v%s\n\nBuild: %040d\n' "$VERSION" 7 >"$BATS_TEST_TMPDIR/backend"
  out="$("$HOME/.local/bin/bercail" doctor 2>&1)" || fail "took a later Build line: $out"
}

@test "doctor on a client names hc's error for a backend it cannot reach" {
  need_compiled
  client_install
  compiled_in "$HOME/.local/share/bercail"
  sed -i 's/^backend = .*/backend = "gone"/' "$CONFIG"
  run "$HOME/.local/bin/bercail" doctor
  [[ "$status" -ne 0 ]] || fail "passed: $output"
  grep -q 'unreachable  backend gone: no machine named gone' <<<"$output" || fail "no reason: $output"
}

@test "doctor on a client says when the backend has no bercail" {
  need_compiled
  client_install
  compiled_in "$HOME/.local/share/bercail"
  rm "$BATS_TEST_TMPDIR/backend"
  run "$HOME/.local/bin/bercail" doctor
  [[ "$status" -ne 0 ]] || fail "passed: $output"
  grep -q 'missing  bercail on box (exit 127' <<<"$output" || fail "no reason: $output"
}

@test "reconfigure on a client refuses and names the backend's" {
  client_install
  run "$HOME/.local/bin/bercail" reconfigure
  [[ "$status" -ne 0 ]] || fail "reconfigured: $output"
  grep -q 'run bercail reconfigure there' <<<"$output" || fail "no reason: $output"
  [[ ! -e "$HOME/.agents" ]] || fail "deployed skills"
}

@test "bercail install --client from a mise/packslip release keeps that tool's bercail link" {
  local stage="$BATS_TEST_TMPDIR/stage"
  mkdir -p "$stage" "$HOME/.local/bin"
  (cd "$ROOT" && git ls-files -co --exclude-standard \
    | while IFS= read -r f; do [[ -e "$f" ]] && printf '%s\0' "$f"; done \
    | tar --null -T - -cf -) | tar -x -C "$stage"
  : >"$stage/.bercail-package"
  ln -s "$stage/bin/bercail" "$HOME/.local/bin/bercail"
  out="$("$HOME/.local/bin/bercail" install --yes --client box 2>&1)" || fail "install --client: $out"
  [[ "$(readlink "$HOME/.local/bin/bercail")" == "$stage/bin/bercail" ]] || fail "replaced the link: $out"
  grep -q 'keeping bercail from mise/packslip' <<<"$out" || fail "did not say so: $out"
  [[ "$(cat "$HOME/.local/share/bercail/install-mode")" == client ]] || fail "mode not recorded"
}

# Unpack and activate a package as mise/packslip would, without deploying its mods.
activate_package() {
  local repo="$1" stage="$2"
  mkdir -p "$stage" "$HOME/.local/bin"
  git -C "$repo" archive HEAD | tar -x -C "$stage"
  : >"$stage/.bercail-package"
  ln -sfn "$stage/bin/bercail" "$HOME/.local/bin/bercail"
}

# A release's compiled bercail in the package at $1, bundled as packaging/build.sh bundles it.
package_compiled() {
  local out="$BATS_TEST_TMPDIR/pack"
  (cd "$ROOT" && node_modules/.bin/vp pack src/main.ts --no-config -f esm --platform node -d "$out") >/dev/null 2>&1 \
    || fail "vp pack" || return
  mkdir -p "$1/libexec"
  cp "$out/main.mjs" "$1/libexec/bercail.mjs"
}

@test "a mise/packslip release names the commit git archive wrote into it" {
  need_compiled
  activate_package "$BATS_FILE_TMPDIR/seed.git" "$BATS_TEST_TMPDIR/stage"
  package_compiled "$BATS_TEST_TMPDIR/stage"
  out="$("$HOME/.local/bin/bercail" install --yes --client box 2>&1)" || fail "install --client: $out"
  [[ "$(help_head "$HOME/.local/bin/bercail" | sed -n 2p)" == "Build: $(git -C "$BATS_FILE_TMPDIR/seed.git" rev-parse HEAD)" ]] \
    || fail "help: $(help_head "$HOME/.local/bin/bercail")"
}

@test "doctor checks the deployed client build even after a same-version package is activated" {
  local repo="$BATS_TEST_TMPDIR/next" deployed next
  need_compiled
  deployed="$(git -C "$BATS_FILE_TMPDIR/seed.git" rev-parse HEAD)"
  activate_package "$BATS_FILE_TMPDIR/seed.git" "$BATS_TEST_TMPDIR/release"
  package_compiled "$BATS_TEST_TMPDIR/release"
  out="$("$HOME/.local/bin/bercail" install --yes --client box 2>&1)" || fail "install --client: $out"
  git clone -q "$BATS_FILE_TMPDIR/seed.git" "$repo"
  git -C "$repo" -c user.email=t@t -c user.name=t commit -q --allow-empty -m 'unreleased trunk'
  next="$(git -C "$repo" rev-parse HEAD)"
  activate_package "$repo" "$BATS_TEST_TMPDIR/trunk"
  package_compiled "$BATS_TEST_TMPDIR/trunk"
  "$HOME/.local/bin/bercail" help >"$BATS_TEST_TMPDIR/backend"

  run "$HOME/.local/bin/bercail" doctor
  [[ "$status" -eq 1 ]] || fail "checked the active package, not the deployed client: $output"
  grep -Fq "$next" <<<"$output" && grep -Fq "$deployed" <<<"$output" || fail "no mismatch: $output"
}

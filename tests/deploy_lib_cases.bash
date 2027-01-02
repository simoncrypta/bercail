# shellcheck shell=bash
# The installed lib/ folder (deploy_lib_folder), case by case, for
# deploy_copy.test.ts: each case_N runs in the HOME isolate() gives it, with T
# a folder of its own, and prints why when it fails. Sourced by the case.

# The launcher's capture function sets both after each command.
declare status output
BIN="$HOME/.local/bin"
mkdir -p "$BIN" "$T"

# Reject the probe like an older CLI, or delegate to this checkout's installer.
if [[ "$OSTYPE" == linux* ]]; then
  export REAL_NODE
  REAL_NODE="$(command -v node)"
  : >"$T/calls"
  cat >"$T/node" <<'EOF'
#!/usr/bin/env bash
case "$2 $3 $4" in
  'install compiled lib-probe'|'install compiled lib-copy') ;;
  *) exit 127 ;; # Keep the other steps on their original Bash path.
esac
lock="$HOME/.local/share/bercail/lib.lock"
if [[ /proc/self/fd/9 -ef "$lock" ]] || flock -n "$lock" true; then echo "bad lock" >>"$T/calls"; fi
echo "$4" >>"$T/calls"
[[ "$ENGINE" != Bash ]] || exit 1
# A dead owner also closed the pipe for the reply. Record the writer's exit
# even when that last write fails.
rc=0
"$REAL_NODE" "$@" || rc=$?
if [[ "$4" == lib-copy ]]; then
  echo "$9" >"$T/${6##*/}.work"
  : >"$T/${6##*/}.done"
  [[ "$FAULT" != writer ]] || exit 21
fi
exit "$rc"
EOF
  chmod +x "$T/node"
  export PATH="$T:$PATH"
fi

fail() {
  printf '%s\n' "$*"
  exit 1
}

# SCRIPT run on this checkout's libs.
libs() {
  bash -c 'set -euo pipefail; source "$ROOT/lib/common.sh"; for n in "${BERCAIL_LIBS[@]}"; do source "$ROOT/lib/$n.sh"; done; '"$1"
}
# A release tree at $T/NAME (a, b or c): its build-id is NAME 40
# times, its compiled bercail logs "compiled NAME", and each lib logs its name
# and NAME as bash sources it, all to $LOADLOG. Its shep.sh, the last lib a
# command loads, waits at $HOLD/held for $HOLD/go when HOLD is set, then logs
# the build-id and runs the compiled bercail.
release_tree() {
  local dir="$T/$1" f
  mkdir -p "$dir/skills/handoff" "$dir/libexec"
  cp -R "$ROOT/lib" "$dir/lib"
  cp -R "$ROOT/skills/handoff/scripts" "$dir/skills/handoff/scripts"
  for f in "$dir"/lib/*.sh "$dir"/skills/handoff/scripts/*.sh; do
    [[ -L "$f" ]] || sed -i "1a printf '%s $1\\\\n' \"\${BASH_SOURCE[0]##*/}\" >>\"\${LOADLOG:-/dev/null}\"" "$f"
  done
  printf '%.0s'"$1" {1..40} >"$dir/build-id"
  printf '#!/bin/sh\nprintf "compiled %s\\n" >>"${LOADLOG:-/dev/null}"\n' "$1" >"$dir/libexec/bercail"
  chmod +x "$dir/libexec/bercail"
  cat >>"$dir/lib/shep.sh" <<'EOF'
if [[ -n "${HOLD:-}" ]]; then
  : >"$HOLD/held"
  for ((i = 0; i < 200; i++)); do [[ -e "$HOLD/go" ]] && break; sleep 0.05; done
  [[ -e "$HOLD/go" ]] || exit 70
fi
id="$(bercail_build_id)"
printf 'build-id %s\n' "${id:0:1}" >>"${LOADLOG:-/dev/null}"
run_compiled version
EOF
}

# A bercail as a worker runs it, logging to $T/run/NAME: policy
# show loads the libs, then policy.sh and the libs that sources.
worker() {
  (cd "$T/repo" && LOADLOG="$T/run/$1" "$BIN/bercail" policy show >/dev/null 2>&1)
}

# Whether log NAME is all release REL: its libs, a lib loaded late, the build-id
# and the compiled bercail.
loaded_one() {
  local log="$T/run/$1"
  grep -qx "policy.sh $2" "$log" && grep -qx "build-id $2" "$log" && grep -qx "compiled $2" "$log" \
    && ! grep -qv " $2\$" "$log"
}

# Waits up to five seconds for FILE.
await() {
  local i
  for ((i = 0; i < 100; i++)); do [[ -e "$1" ]] && return 0; sleep 0.05; done
  return 1
}

# deploy_lib from tree NAME. With PAUSE set, the deploy waits at $PAUSE/paused
# for $PAUSE/go at the cp or ln whose last word matches PAUSE_AT: by default as
# it is about to point lib/ at the new folder.
deploy_from() {
  INSTALL_SRC="$T/$1" PATH="$T/pause-bin:$PATH" libs deploy_lib
}

setup_workers() {
  mkdir -p "$T/run" "$T/hold" "$T/pause-bin"
  git init -q "$T/repo"
  cp "$ROOT/bin/bercail" "$BIN/bercail"
  # cp, ln and mv, which stop at $PAUSE/paused until $PAUSE/go: before they run
  # when their last word matches PAUSE_AT, after when their words match
  # PAUSE_AFTER.
  cat >"$T/pause-bin/cp" <<'EOF'
#!/usr/bin/env bash
hold() {
  : >"$PAUSE/paused"
  for ((i = 0; i < 200; i++)); do [[ -e "$PAUSE/go" ]] && return 0; sleep 0.05; done
  exit 1
}
if [[ "$FAULT" == restore && ${0##*/} == mv && ${*: -1} == "$HOME/.local/share/bercail/lib" ]]; then
  echo "refused: $1" >&2
  exit 1
fi
if [[ "$FAULT" == sweep && ${0##*/} == find && "$*" == *' -mmin +1440 '* ]]; then
  echo 'sweep failed' >&2
  exit 1
fi
# shellcheck disable=SC2053 # PAUSE_AT and PAUSE_AFTER are patterns
if [[ -n "${PAUSE:-}" && -n "${PAUSE_AFTER:-}" ]]; then
  "/usr/bin/${0##*/}" "$@" || exit
  [[ " $* " != $PAUSE_AFTER ]] || hold
  exit 0
fi
[[ -z "${PAUSE:-}" || "${*: -1}" != ${PAUSE_AT:-*.link} ]] || hold
exec "/usr/bin/${0##*/}" "$@"
EOF
  chmod +x "$T/pause-bin/cp"
  ln "$T/pause-bin/cp" "$T/pause-bin/ln"
  ln "$T/pause-bin/cp" "$T/pause-bin/mv"
  ln "$T/pause-bin/cp" "$T/pause-bin/find"
}

case_1() { # a bercail that starts, or loads a lib or the compiled bercail late, during an update gets one release
  local hold="$T/hold" pause="$T/pause-b" held deploy
  release_tree a
  release_tree b
  setup_workers
  mkdir -p "$pause"
  deploy_from a >"$T/deploy-a.out" 2>&1 || fail "the deploy of a failed: $(cat "$T/deploy-a.out")"

  HOLD="$hold" worker held &
  held=$!
  await "$hold/held" || { : >"$hold/go"; fail "the held bercail did not get to its last lib"; }
  PAUSE="$pause" deploy_from b >"$T/run/deploy-b.out" 2>&1 &
  deploy=$!
  if ! await "$pause/paused"; then
    : >"$hold/go" && : >"$pause/go"
    fail "the deploy of b did not reach its publication: $(cat "$T/run/deploy-b.out")"
  fi
  worker during || { : >"$hold/go" && : >"$pause/go"; fail "the bercail started during the update failed"; }
  : >"$pause/go"
  wait "$deploy" || { : >"$hold/go"; fail "the deploy of b failed: $(cat "$T/run/deploy-b.out")"; }
  : >"$hold/go"
  wait "$held" || fail "the held bercail failed"
  worker after || fail "the bercail started after the update failed"

  loaded_one held a || fail "the bercail started before the update did not get a alone: $(sort -u "$T/run/held")"
  loaded_one during a || fail "the bercail started during the update did not get a alone: $(sort -u "$T/run/during")"
  loaded_one after b || fail "the bercail started after the update did not get b alone: $(sort -u "$T/run/after")"
}

# The release each lib-* folder holds, as its libs, build-id and compiled
# bercail say, one line per folder: "a a a" for a whole release a.
folder_releases() {
  local dir
  for dir in "$HOME/.local/share/bercail"/lib-*; do
    [[ -f "$dir/desk.sh" ]] || continue
    printf '%s %s %s\n' "$(sed -n "2s/.* \([a-c]\)\\\\n.*/\1/p" "$dir/desk.sh")" "$(head -c1 "$dir/build-id")" \
      "$(sed -n 's/.*compiled \([a-c]\).*/\1/p' "$dir/libexec/bercail")"
  done
}

case_2() { # two updates that overlap run one after the other, and leave each folder and a held bercail on one release
  local share="$HOME/.local/share/bercail" hold="$T/hold" pause="$T/pause-b" run="$T/run" held b c first i
  release_tree a
  release_tree b
  release_tree c
  setup_workers
  mkdir -p "$pause"
  deploy_from a >"$T/deploy-a.out" 2>&1 || fail "the deploy of a failed: $(cat "$T/deploy-a.out")"
  first="$(readlink "$share/lib")"

  HOLD="$hold" worker held &
  held=$!
  await "$hold/held" || { : >"$hold/go"; fail "the held bercail did not get to its last lib"; }
  # b has put its compiled bercail in libexec/, and stops before it links it in.
  PAUSE="$pause" PAUSE_AT='*/libexec/bercail' deploy_from b >"$run/deploy-b.out" 2>&1 &
  b=$!
  if ! await "$pause/paused"; then
    : >"$hold/go" && : >"$pause/go"
    fail "the deploy of b did not reach its compiled bercail: $(cat "$run/deploy-b.out")"
  fi
  deploy_from c >"$run/deploy-c.out" 2>&1 &
  c=$!
  for ((i = 0; i < 100; i++)); do grep -q 'waiting for another bercail update' "$run/deploy-c.out" && break; sleep 0.05; done
  local waited=1
  grep -q 'waiting for another bercail update' "$run/deploy-c.out" && [[ "$(readlink "$share/lib")" == "$first" ]] || waited=0
  : >"$pause/go"
  wait "$b" || { : >"$hold/go"; fail "the deploy of b failed: $(cat "$run/deploy-b.out")"; }
  wait "$c" || { : >"$hold/go"; fail "the deploy of c failed: $(cat "$run/deploy-c.out")"; }
  : >"$hold/go"
  wait "$held" || fail "the held bercail failed"
  ((waited)) || fail "c did not wait for b: $(cat "$run/deploy-c.out")"
  worker after || fail "the bercail started after both updates failed: lib/ -> $(readlink "$share/lib"), $(ls -A "$share")"

  loaded_one held a || fail "the held bercail did not get a alone: $(sort -u "$run/held")"
  loaded_one after c || fail "the bercail started after both updates did not get c, the last, alone: $(sort -u "$run/after")"
  [[ "$(folder_releases | sort)" == $'a a a\nb b b\nc c c' ]] \
    || fail "the folders, as libs, build-id, compiled: $(folder_releases); $(ls -A "$share")"
}

case_3() { # a deploy of lib/ moves an older install's folder aside, adds a folder only for a changed release, and drops a folder a day after it is replaced
  local share="$HOME/.local/share/bercail" first second
  release_tree a
  release_tree b
  release_tree c
  # An install from before: lib/ a folder, with a lib no release ships now.
  mkdir -p "$share/lib"
  : >"$share/lib/gone.sh"

  deploy_from a >"$T/deploy-a.out" 2>&1 || fail "the deploy of a failed: $(cat "$T/deploy-a.out")"
  [[ -L "$share/lib" && ! -e "$share/lib/gone.sh" ]] || fail "lib/ is not a link to a: $(ls -la "$share" "$share/lib/")"
  cmp -s "$T/a/lib/desk.sh" "$share/lib/desk.sh" || fail "lib/ does not hold a's desk.sh"
  cmp -s "$T/a/skills/handoff/scripts/toml.sh" "$share/lib/toml.sh" || fail "lib/ does not hold a's toml.sh"
  [[ -f "$share/lib/toml.sh" && ! -L "$share/lib/toml.sh" && -x "$share/lib/desk.sh" ]] \
    || fail "a lib is a link or not executable: $(ls -l "$share/lib/")"
  [[ "$share/lib/libexec/bercail" -ef "$share/libexec/bercail" ]] && [[ "$(cat "$share/lib/build-id")" == "$(cat "$T/a/build-id")" ]] \
    || fail "lib/ does not hold the compiled bercail just deployed and a's build-id: $(ls -l "$share/lib/" "$share/libexec")"
  first="$(readlink "$share/lib")"

  capture deploy_from a
  ((status == 0)) || fail "the same deploy again failed: $output"
  [[ "$output" == *"unchanged: $share/lib"* && "$(readlink "$share/lib")" == "$first" ]] \
    || fail "the same deploy again made a new folder: $output; $(ls -A "$share")"

  deploy_from b >/dev/null 2>&1 || fail "the deploy of b failed"
  second="$(readlink "$share/lib")"
  [[ "$second" != "$first" && -d "$share/$first" ]] || fail "b: $second, folders: $(ls -A "$share")"
  touch -d '2 days ago' "$share"/lib-*
  deploy_from c >/dev/null 2>&1 || fail "the deploy of c failed"
  cmp -s "$T/c/lib/desk.sh" "$share/lib/desk.sh" || fail "lib/ does not hold c's desk.sh"
  [[ ! -e "$share/$first" && -d "$share/$second" && "$(cd "$share" && echo lib*)" == "lib lib-"*" lib-"* ]] \
    || fail "folders after c: $(ls -A "$share")"
}

case_4() { # a bercail on a release that had no compiled bercail does not run a later release's
  local share="$HOME/.local/share/bercail" first
  release_tree a
  release_tree b
  rm -rf "$T/a/libexec"
  deploy_from a >"$T/deploy-a.out" 2>&1 || fail "the deploy of a failed: $(cat "$T/deploy-a.out")"
  first="$share/$(readlink "$share/lib")"
  deploy_from b >/dev/null 2>&1 || fail "the deploy of b failed"
  [[ -x "$share/libexec/bercail" ]] || fail "b's compiled bercail was not deployed"
  capture env LOADLOG="$T/log" bash -c 'source "$1/common.sh" && run_compiled version' _ "$first"
  ((status == 1)) && [[ "$output" == *"needs the compiled bercail"* ]] && ! grep -q compiled "$T/log" \
    || fail "a's bercail ran b's compiled one: $status: $output"
}

case_5() { # a deploy whose release is replaced while it copies, as another download does, publishes nothing
  local share="$HOME/.local/share/bercail" pause="$T/pause" deploy first
  release_tree a
  release_tree b
  release_tree c
  setup_workers
  mkdir -p "$pause"
  deploy_from a >"$T/deploy-a.out" 2>&1 || fail "the deploy of a failed: $(cat "$T/deploy-a.out")"
  first="$(readlink "$share/lib")"
  # b's libs are copied; the tree becomes c before the rest of its folder is.
  PAUSE="$pause" PAUSE_AT='*/git-backend.sh' deploy_from b >"$T/run/deploy.out" 2>&1 &
  deploy=$!
  await "$pause/paused" || { : >"$pause/go"; fail "the deploy did not reach its copy: $(cat "$T/run/deploy.out")"; }
  rm -rf "$T/b" && cp -R "$T/c" "$T/b"
  : >"$pause/go"
  if wait "$deploy"; then fail "the deploy went on: $(cat "$T/run/deploy.out")"; fi
  grep -q 'changed while this update copied it' "$T/run/deploy.out" || fail "$(cat "$T/run/deploy.out")"
  [[ "$(readlink "$share/lib")" == "$first" && "$(cd "$share" && echo lib-*)" == "$first" ]] \
    || fail "something was published or left: lib/ -> $(readlink "$share/lib"), $(ls -A "$share")"
}

case_6() { # a deploy that dies right after it points lib/ at its folder leaves the folder it replaced for a day
  local share="$HOME/.local/share/bercail" pause="$T/pause" deploy second
  release_tree a
  release_tree b
  release_tree c
  setup_workers
  mkdir -p "$pause"
  deploy_from a >"$T/deploy-a.out" 2>&1 || fail "the deploy of a failed: $(cat "$T/deploy-a.out")"
  deploy_from b >/dev/null 2>&1 || fail "the deploy of b failed"
  second="$(readlink "$share/lib")"
  touch -d '2 days ago' "$share"/lib-*
  # Its own process group, so the whole deploy dies at its publication.
  PAUSE="$pause" PAUSE_AFTER='*.link */lib ' setsid bash -c "$(declare -f libs deploy_from); deploy_from c" >/dev/null 2>&1 &
  deploy=$!
  await "$pause/paused" || { : >"$pause/go"; fail "the deploy of c did not reach its publication"; }
  [[ "$(readlink "$share/lib")" != "$second" ]] || { : >"$pause/go"; fail "c had not pointed lib/ at its folder yet"; }
  kill -9 -- -"$deploy"
  wait "$deploy" 2>/dev/null || true
  # Another release, so this deploy publishes and sweeps.
  deploy_from a >/dev/null 2>&1 || fail "a deploy after the one that died failed or waited on its lock"
  [[ -d "$share/$second" && -f "$share/$second/desk.sh" ]] || fail "the folder c replaced went at once: $(ls -A "$share")"
}

case_7() { # an update to a release from before lib/ was a link gives it a folder of its own, not the one a bercail is on
  local share="$HOME/.local/share/bercail" old="$T/old" pinned
  release_tree a
  setup_workers
  deploy_from a >/dev/null 2>&1 || fail "the deploy of a failed"
  pinned="$share/$(readlink "$share/lib")"
  # The older release: no deploy_lib_folder, and an update that copies through lib/.
  mkdir -p "$old/bin" "$old/lib" "$old/config"
  : >"$old/install.sh"
  printf ': # no lib folders\n' >"$old/lib/config.sh"
  printf '#!/usr/bin/env bash\nprintf "# old\\n" >>"$HOME/.local/share/bercail/lib/common.sh"\n' >"$old/bin/bercail"
  printf '%s\n' "$old" >"$share/source-path"
  capture "$BIN/bercail" update --bogus
  ((status == 2)) && [[ "$output" == *"unknown option: --bogus"* && "$share/$(readlink "$share/lib")" == "$pinned" ]] \
    || fail "an update with a bad word changed lib/: $status: $output; $(ls -la "$share")"
  touch -d '2 days ago' "$pinned"
  capture "$BIN/bercail" update
  ((status == 0)) || fail "update: $status: $output"
  [[ -d "$share/lib" && ! -L "$share/lib" ]] && grep -qx '# old' "$share/lib/common.sh" \
    || fail "the older release did not deploy into a folder of its own: $(ls -la "$share")"
  cmp -s "$T/a/lib/common.sh" "$pinned/common.sh" || fail "the folder a bercail is on was changed"
  [[ -n "$(find "$pinned" -maxdepth 0 -mmin -5)" ]] || fail "the folder lib/ named was not stamped as replaced"
}

case_8() { # an update stopped between the renames that make an older install's lib/ folder a link leaves a bercail that runs
  local share="$HOME/.local/share/bercail" pause="$T/pause" deploy
  setup_workers
  mkdir -p "$pause" "$share"
  # The older install: lib/ a folder, and the CLI from before it was a link.
  cp -RL "$ROOT/lib" "$share/lib"
  release_tree a
  cp -R "$T/a/libexec" "$share/"
  git -C "$ROOT" show HEAD:bin/bercail >"$BIN/bercail"
  printf '#!/bin/sh\nexit 0\n' >"$T/pause-bin/omarchy-hook-install"
  chmod +x "$BIN/bercail" "$T/pause-bin/omarchy-hook-install"
  # The update, its own process group, killed once lib/ is moved aside and before the link.
  INSTALL_SRC="$ROOT" PAUSE="$pause" PAUSE_AFTER='* '"$share"'/lib '"$share"'/lib-??????/ *' \
    setsid bash -c "$(declare -f libs); PATH=\"$T/pause-bin:\$PATH\" libs 'deploy_compiled() { :; }; deploy_configs'" \
    >"$T/deploy.out" 2>&1 &
  deploy=$!
  await "$pause/paused" || { : >"$pause/go"; fail "the update did not reach the renames: $(tail -5 "$T/deploy.out")"; }
  kill -9 -- -"$deploy"
  wait "$deploy" 2>/dev/null || true
  [[ ! -e "$share/lib" ]] || fail "the update was not stopped between the renames: $(ls -la "$share")"
  capture "$BIN/bercail" help
  ((status == 0)) || fail "the installed bercail does not run: $status: $output"
}

case_orphan() {
  local share="$HOME/.local/share/bercail" owner deploy link abandoned
  release_tree a
  release_tree b
  setup_workers
  trap ': >"$T/go"' EXIT
  INSTALL_SRC="$T/a" PATH="$T/pause-bin:$PATH" PAUSE="$T" PAUSE_AT='*/git-backend.sh' \
    libs 'echo "$BASHPID" >"$T/owner"; deploy_lib' &
  deploy=$!
  await "$T/paused" || fail 'a did not reach the handoff copy'
  owner="$(<"$T/owner")"
  [[ "$owner" =~ ^[1-9][0-9]*$ && /proc/$owner/fd/9 -ef "$share/lib.lock" ]] || fail 'not the lock owner'
  kill -KILL "$owner"
  if wait "$deploy"; then fail 'the deploy survived'; else [[ $? == 137 ]]; fi
  flock -n "$share/lib.lock" true || fail 'the copier kept the lock'
  if compgen -G "$share/lib-??????/common.sh"; then fail 'the reader can see the partial copy'; fi
  deploy_from b
  link="$(readlink "$share/lib")"
  : >"$T/go"
  await "$T/a.done" || fail 'the orphan did not finish'
  abandoned="$(<"$T/a.work")"
  cmp "$T/a/lib/common.sh" "$abandoned/ready/common.sh" || fail 'lost the private copy'
  [[ "$(readlink "$share/lib")" == "$link" ]] || fail 'the orphan published'
  [[ "$(folder_releases)" == 'b b b' ]] || fail "visible releases: $(folder_releases)"
  touch -d '2 days ago' "$abandoned"
  deploy_from a
  [[ ! -e "$abandoned" ]] || fail 'the sweep left the abandoned copy'
}

case_failure() {
  local share="$HOME/.local/share/bercail"
  release_tree a
  FAULT=writer capture deploy_from a
  [[ -f "$T/a.done" && $status != 0 && ! -e "$share/lib" && ! -L "$share/lib" ]] || fail "writer: $status: $output"
  if compgen -G "$share/lib-*"; then fail 'failed copy left behind'; fi
}

case_restore() {
  local dest="$HOME/.local/share/bercail/lib" old
  release_tree a
  setup_workers
  mkdir -p "$dest"
  : >"$dest/mine"
  FAULT=restore capture deploy_from a
  for old in "$dest"-??????/lib; do
    [[ -f "$old/mine" && ! -e "$dest" && $status == 1 && "$output" == *"refused: $old"*"move $old to $dest"* ]] \
      || fail "restore: $status: $output"
  done
}

case_sweep() {
  local dest="$HOME/.local/share/bercail/lib"
  release_tree a
  setup_workers
  FAULT=sweep capture deploy_from a
  [[ $status == 1 && "$output" == *'sweep failed'* && -L "$dest" ]] || fail "sweep: $status: $output"
  cmp "$T/a/lib/desk.sh" "$dest/desk.sh"
}

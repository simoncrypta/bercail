# shellcheck shell=bash
# Read by macOS's Bash 3.2 before the rest of bercail: keep this file 3.2-safe.
# Releases bundle GNU Bash; install/update copy it to a private runtime.

BERCAIL_BASH_DIR="$HOME/.local/share/bercail/bash"

# Whether bash FILE runs and is 4.4 or later.
bash_runtime_ok() {
  local response
  [ -x "$1" ] || return 1
  # A truncated executable can exit zero through the shell's ENOEXEC fallback.
  # shellcheck disable=SC2016 # expanded by FILE
  response="$(BASH_ENV='' "$1" -c '[ $((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1])) -ge 404 ] && printf bercail-bash-ok' 2>/dev/null)" || return 1
  [ "$response" = bercail-bash-ok ]
}

# This Mac's folder in a release's libexec/bash; fails on any other system.
bash_runtime_platform() {
  [ "$(uname -s)" = Darwin ] || return 1
  case "$(uname -m)" in
    arm64 | aarch64) echo darwin-arm64 ;;
    x86_64) echo darwin-x64 ;;
    *) return 1 ;;
  esac
}

# The bash tree ROOT carries for this Mac; fails when it has none.
bash_runtime_bundled() {
  local platform
  platform="$(bash_runtime_platform)" || return 1
  [ -x "$1/libexec/bash/$platform/bin/bash" ] || return 1
  echo "$1/libexec/bash/$platform/bin/bash"
}

# Stage and validate ROOT's runtime before replacing the executable. Rename,
# not overwrite: a running Bash keeps its inode, and failed validation keeps it usable.
bash_runtime_install() {
  local bash file tmp
  bash="$(bash_runtime_bundled "$1")" || return 0
  mkdir -p "$BERCAIL_BASH_DIR/bin" || return 1
  tmp="$BERCAIL_BASH_DIR/bin/.bash.$$"
  if ! cp "$bash" "$tmp" || ! chmod 755 "$tmp" || ! bash_runtime_ok "$tmp"; then
    rm -f "$tmp"
    printf 'error: %s does not run as bash 4.4 or later, so bercail cannot use it; %s keeps the bash it has. Reinstall: curl -fsSL https://bercail.dev/install.sh | bash\n' "$bash" "$BERCAIL_BASH_DIR" >&2
    return 1
  fi
  for file in "$1/libexec/bash"/*; do
    [ -f "$file" ] || continue
    cp "$file" "$BERCAIL_BASH_DIR/.${file##*/}.$$" && mv -f "$BERCAIL_BASH_DIR/.${file##*/}.$$" "$BERCAIL_BASH_DIR/${file##*/}" || {
      rm -f "$BERCAIL_BASH_DIR/.${file##*/}.$$" "$tmp"
      printf 'error: cannot copy %s to %s\n' "$file" "$BERCAIL_BASH_DIR" >&2
      return 1
    }
  done
  mv -f "$tmp" "$BERCAIL_BASH_DIR/bin/bash" || return 1
  # A package manager can retire its tree after install; children need the private copy.
  if [ "${PATH%%:*}" != "$BERCAIL_BASH_DIR/bin" ]; then
    export PATH="$BERCAIL_BASH_DIR/bin:$PATH"
  fi
}

# Prefer a usable installed runtime, then ROOT's bundle for a pre-install call.
# Only this process and its children get the runtime's bin on PATH.
#   bash_runtime_exec SCRIPT ROOT [ARGS...]
bash_runtime_exec() {
  local script="$1" root="$2" bash
  shift 2
  if bash_runtime_platform >/dev/null; then
    for bash in "$BERCAIL_BASH_DIR/bin/bash" "$(bash_runtime_bundled "$root")"; do
      if [ -n "$bash" ] && bash_runtime_ok "$bash"; then
        export PATH="${bash%/*}:$PATH"
        exec "$bash" "$script" "$@"
      fi
    done
  fi
  printf 'error: bercail needs bash 4.4 or later, and %s is bash %s.\n' "$BASH" "$BASH_VERSION" >&2
  if bash_runtime_platform >/dev/null; then
    printf 'A bercail release brings its own for macOS. Install one, and run bercail again:\n  curl -fsSL https://bercail.dev/install.sh | bash\n' >&2
  else
    printf 'Install bash 4.4 or later with your package manager, put it first on PATH, and run bercail again.\n' >&2
  fi
  exit 1
}

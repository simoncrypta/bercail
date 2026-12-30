// Bash body for run and capture. Like Bats, clear e, E and T in the substitution.
// A substitution drops trailing newlines; read trims IFS whitespace on stderr.
export const BATS_RUN = String.raw`if [[ "$1" == --separate-stderr ]]; then
  shift
  local bats_run_separate_stderr_file
  bats_run_separate_stderr_file="$(mktemp "$BATS_TEST_TMPDIR/separate-stderr-XXXXXX")"
  output="$(set +eET; "$@" 2>>"$bats_run_separate_stderr_file")" && status=0 || status=$?
  read -d '' -r stderr <"$bats_run_separate_stderr_file" || true
else
  output="$(set +eET; "$@" 2>&1)" && status=0 || status=$?
fi`;

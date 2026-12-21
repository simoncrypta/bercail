import { renameSync, writeFileSync } from "node:fs";

// Refuse the first read of VERB, then let the fixture's bd answer as usual.
export function busyOnce(bd: string, verb: string) {
  renameSync(bd, `${bd}-free`);
  writeFileSync(
    bd,
    `#!/bin/sh
if [ "$1" = '${verb}' ] && [ ! -e "$0.busy" ]; then
  # bd 1.4 otherwise waits 30s, past the caller's deadline.
  if [ "$1" != update ] && [ "$BEADS_GATE_WAIT_TIMEOUT" != 500ms ]; then exit 124; fi
  : >"$0.busy"
  echo '{"error":"workspacegate: held by another bd process: workspace gate busy"}'
  exit 1
fi
exec "$0-free" "$@"
`,
    { mode: 0o755 },
  );
}

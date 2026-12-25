import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

export const spawn = join(ROOT, "skills/handoff/scripts/handoff-spawn");

// A deployed lead profile with the real classifier, but no live Pi or beads.
export function handoff(ctx: TestContext) {
  const shell = isolate();
  const { dir, env, run, stub } = shell;
  shell.need(ctx, "jq");
  shell.needNode();
  const profile = join(dir, "profile");
  const guard = join(profile, "extensions/guard.ts");
  const helper = join(profile, "extensions/provider-error.ts");
  mkdirSync(join(profile, "extensions"), { recursive: true });
  copyFileSync(join(ROOT, "bstack/pi/extensions/provider-error.ts"), helper);
  writeFileSync(guard, "// guard\n");
  writeFileSync(
    join(profile, "lead.json"),
    JSON.stringify([
      "pi",
      "--model",
      "claude-bridge/lead-model:high",
      "-e",
      "npm:pi-claude-bridge@0.12.0",
      "-e",
      guard,
    ]),
  );
  env.HANDOFF_PI_PROFILE = profile;
  env.HANDOFF_PI_BIN = join(dir, "bin/pi");
  env.HANDOFF_BD_BIN = join(dir, "bin/bd");
  // Only the log of the run is the real bercail's to read.
  stub("bercail", '[ "$1 $2" = "job log" ] || exit 1\nexec "$ROOT/bin/bercail" "$@"');
  stub(
    "bd",
    `case "$1" in
    show) [ "$2" = example-237 ] || exit 1; echo '[{"id":"example-237","title":"Offline review"}]' ;;
    comment) [ "$3" = --stdin ] || exit 3; cat >/dev/null ;;
    context) printf '{"beads_dir":"%s"}\\n' "$PWD/.beads" ;;
    *) exit 2 ;;
  esac`,
  );
  stub("pi", 'echo request >>"$HOME/provider-calls"');
  const script = (body: string, ...args: string[]) =>
    run(["bash", "-c", `source "$ROOT/skills/handoff/scripts/handoff-spawn"\n${body}`, "handoff", ...args]);
  return { ...shell, helper, script };
}

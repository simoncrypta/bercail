// A deployed lead and Shep, with a Pi that logs the model lookup and the launch.
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, type TestContext } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

export const cli = [join(ROOT, "bin/bercail"), "shep"];
export const read = (file: string) => readFileSync(file, "utf8");

export function shep(ctx: TestContext) {
  const shell = isolate();
  const { dir, env, home, run, stub } = shell;
  shell.need(ctx, "git", "jq");
  shell.needCompiled(ctx);
  const state = join(home, ".local/state/bercail/shep");
  const share = join(home, ".local/share/bercail/shep");
  const config = join(home, ".config/bercail/config.toml");
  const lead = join(home, ".local/share/bercail/pi/lead.json");
  const guard = join(dir, "guard.ts");
  const log = join(dir, "log");
  for (const path of [
    dirname(config),
    dirname(lead),
    join(share, "pi"),
    join(home, ".agents/skills/handoff"),
    join(home, ".agents/skills/describe"),
  ])
    mkdirSync(path, { recursive: true });
  for (const name of ["SHEP.md", "BACKGROUND.md"]) copyFileSync(join(ROOT, "shep", name), join(share, name));
  for (const name of readdirSync(join(ROOT, "shep/pi")))
    if (name.endsWith(".ts")) copyFileSync(join(ROOT, "shep/pi", name), join(share, "pi", name));
  writeFileSync(guard, "");
  writeFileSync(
    lead,
    JSON.stringify([
      "pi",
      "--model",
      "fake/lead:high",
      "-e",
      "npm:pi-claude-bridge@0.12.0",
      "-e",
      "/x/fallback.ts",
      "-e",
      "/x/web-search.ts",
      "-e",
      guard,
      "--append-system-prompt",
      "/x/instructions.md",
      "--skill",
      "/x/bstack",
    ]),
  );
  writeFileSync(log, "");
  Object.assign(env, {
    PATH: `${dir}/bin:/usr/bin:/bin`,
    HERDR_APP_BIN: join(dir, "no-herdr-app"),
    ANTHROPIC_API_KEY: "sk-ant-test-not-for-shep",
    LOG: log,
  });
  for (const name of ["hc", "bd", "gh", "mise", "entire"]) stub(name, "exit 1");
  function pi(body: string) {
    stub(
      "pi",
      `case " $* " in *" --list-models "*)
      echo "pi-list $*" >>"$LOG"
      printf 'provider  model  context\\nclaude-bridge claude-opus-5-5 1M\\nopenai-codex gpt-6.3-astra 1M\\n'
      exit 0;;
    esac
    ${body}`,
    );
  }
  pi(`{
    echo "pi cwd=$PWD inbox=$BERCAIL_SHEP_INBOX role=$BERCAIL_ROLE anthropic=\${ANTHROPIC_API_KEY:-unset} discuss=$BERCAIL_DISCUSS_TOKEN"
    printf 'pi-arg %s\\n' "$@"
    echo "pi-osc52 \${PI_CLIPBOARD_OSC52:-unset}"
    echo "pi timeout=\${BERCAIL_SHEP_DECISION_TIMEOUT-unset}"
  } >>"$LOG"`);
  const command = (...args: string[]) => run([...cli, ...args]);
  function checked(...args: string[]) {
    const result = command(...args);
    expect(result.status, result.output).toBe(0);
    return result.output.trimEnd();
  }
  function launch(...args: string[]) {
    writeFileSync(log, "");
    checked(...args);
    const lines = read(log).split("\n");
    const argv = lines.filter((l) => l.startsWith("pi-arg ")).map((l) => l.slice(7));
    return { lines, argv, args: ` ${argv.join(" ")} ` };
  }
  return { ...shell, state, share, config, lead, guard, log, pi, command, checked, launch };
}

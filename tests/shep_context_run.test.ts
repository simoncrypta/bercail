import { mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { read } from "./shep.ts";
import { json, shepContext, writeJson } from "./shep_context.ts";
import { ROOT } from "./shell.ts";

function settingsPi(ctx: TestContext) {
  const shell = shepContext(ctx);
  const { dir, home, state, stub, env, log, ok } = shell;
  const file = join(state, "workspace/.pi/settings.json");
  const context = join(state, "context.md");
  const guard = join(dir, "guard.ts");
  const lead = join(home, ".local/share/bercail/pi/lead.json");
  mkdirSync(dirname(lead), { recursive: true });
  writeFileSync(guard, "");
  writeJson(lead, ["pi", "--model", "openai/gpt-6.3-astra:high", "-e", "/x/provider.ts", "-e", guard]);
  stub(
    "pi",
    `case " $* " in *" --list-models "*)
      echo "pi-list $*" >>"$LOG"
      echo 'provider  model  context  max-out'
      [ -z "$FAKE_WINDOW" ] || printf '%s\\n' "claude-bridge claude-opus-5-5 $FAKE_WINDOW 128K" "opencode-go kimi-k3.1-pro $FAKE_WINDOW 128K"
      exit 0;;
    esac
    {
      echo "pi cwd=$PWD state=$BERCAIL_SHEP_STATE bin=$BERCAIL_SHEP_BIN rollover=$BERCAIL_SHEP_ROLLOVER"
      printf 'pi-arg %s\\n' "$@"
    } >>"$LOG"`,
  );
  function launch(window: string) {
    env.FAKE_WINDOW = window;
    writeFileSync(log, "");
    return ok("run");
  }
  const override = () => json(file).compaction.modelOverrides["claude-bridge/claude-opus-5-5"];
  return { ...shell, file, context, guard, launch, override };
}

it("shep run starts the compiled CLI only once for settings and context before Pi", (ctx) => {
  const { dir, stub, launch, log, file, context } = settingsPi(ctx);
  renameSync(join(dir, "bin/node"), join(dir, "bin/real-node"));
  stub("node", 'echo node >>"$LOG"\nexec "${0%/*}/real-node" "$@"');
  launch("1M");
  // Once Pi has ended, Shep's run asks it whether the scratch folder may go.
  const [beforePi] = read(log).split(/^pi cwd=/m);
  expect(beforePi.match(/^node$/gm)).toHaveLength(1);
  expect(statSync(context).size).toBeGreaterThan(0);
  expect(statSync(file).size).toBeGreaterThan(0);
  expect(read(log)).toMatch(/^pi cwd=/m);
});

it("shep run keeps the Claude bridge's reserve when compact_at is close to the window", (ctx) => {
  const { config, launch, override } = settingsPi(ctx);
  writeFileSync(config, "[shep]\ncompact_at = 190000\n");
  launch("200K");
  expect(override().reserveTokens).toBe(40000);
  writeFileSync(config, "[shep]\ncompact_at = 100000\n");
  launch("200K");
  expect(override().reserveTokens).toBe(100000);
});

it("with an Astra desk lead, Shep uses its own model for Pi and compaction, including a rollover launch", (ctx) => {
  const { config, launch, file, log, guard, home, state, context } = settingsPi(ctx);
  expect(launch("1M")).toBe("");
  expect(json(file)).toEqual({
    compaction: {
      enabled: true,
      keepRecentTokens: 50000,
      modelOverrides: { "claude-bridge/claude-opus-5-5": { keepRecentTokens: 50000, reserveTokens: 750000 } },
    },
  });
  const lines = read(log).split("\n");
  expect(lines).toContain(
    `pi-list --offline --list-models claude-opus-5-5 --no-extensions -e /x/provider.ts -e ${guard}`,
  );
  expect(lines).toContain(`pi cwd=${state}/workspace state=${state} bin=${ROOT}/bin/bercail rollover=0`);
  const argv = lines.filter((line) => line.startsWith("pi-arg ")).map((line) => line.slice(7));
  const args = ` ${argv.join(" ")} `;
  expect(args).toContain(" --model claude-bridge/claude-opus-5-5:high ");
  expect(args).toContain(" --approve ");
  expect(args).toContain(` -e ${home}/.local/share/bercail/shep/pi/compaction.ts `);
  expect(args).toContain(` --append-system-prompt ${context} `);

  writeFileSync(
    config,
    '[shep]\nmodel = "opencode-go/kimi-k3.1-pro:medium"\ncompact_at = 100000\nkeep_recent = 30000\nrollover = true\n',
  );
  writeJson(file, { ...json(file), theme: "dark" });
  launch("200K");
  expect(json(file)).toEqual({
    theme: "dark",
    compaction: {
      enabled: true,
      keepRecentTokens: 30000,
      modelOverrides: { "opencode-go/kimi-k3.1-pro": { keepRecentTokens: 30000, reserveTokens: 100000 } },
    },
  });
  expect(read(log)).toMatch(/^pi cwd=.* rollover=1$/m);
  expect(read(log)).toContain("pi-arg --model\npi-arg opencode-go/kimi-k3.1-pro:medium\n");
});

it("shep run keeps Pi's own threshold, and says why, when it cannot place compact_at or write the settings", (ctx) => {
  const { config, launch, file, context, log, override } = settingsPi(ctx);
  writeFileSync(config, "[shep]\ncompact_at = lots\n");
  expect(launch("1M")).toBe(
    "bercail shep: [shep] compact_at = lots in config.toml is not a number of tokens; using 250000",
  );
  expect(override().reserveTokens).toBe(750000);
  writeFileSync(config, "[shep]\ncompact_at = 300000\n");
  expect(launch("200K")).toBe(
    "bercail shep: [shep] compact_at = 300000 is not below claude-bridge/claude-opus-5-5's 200000-token window; Shep compacts when the window is nearly full",
  );
  expect(override()).toEqual({ keepRecentTokens: 50000 });
  rmSync(config);
  expect(launch("200K")).toBe("");
  expect(override()).toEqual({ keepRecentTokens: 50000 });
  expect(launch("")).toBe(
    "bercail shep: pi --list-models does not show claude-bridge/claude-opus-5-5's context window; Shep compacts when that window is nearly full",
  );
  writeFileSync(config, "[shep]\ncompact_at = 0\n");
  expect(launch("1M")).toBe("");
  expect(override()).toEqual({ keepRecentTokens: 50000 });
  rmSync(config);
  rmSync(dirname(file), { recursive: true });
  writeFileSync(dirname(file), "not a folder\n");
  rmSync(context);
  expect(launch("")).toContain(`could not write ${file}; Pi's compaction defaults apply`);
  expect(statSync(context).size).toBeGreaterThan(0);
  expect(read(log)).toMatch(/^pi cwd=/m);
});

it("an unwritable start context still leaves Pi its compaction settings", (ctx) => {
  const { launch, context, file, log } = settingsPi(ctx);
  mkdirSync(context);
  expect(launch("1M")).toContain(`could not write ${context}; Shep starts without it`);
  expect(statSync(file).size).toBeGreaterThan(0);
  expect(read(log)).toMatch(/^pi cwd=/m);
});

it("shep run gives Shep a start context with the known repos, the todo targets and their routes, and the standing rules", (ctx) => {
  const { repo, issues, repos, ok, configDir, state, launch, context } = settingsPi(ctx);
  const app = repo("app");
  issues(app, ["app-1", "One", "open"]);
  writeFileSync(repos, `${app}\n`);
  const today = new Date().toISOString().slice(0, 10);
  ok("remember", "Merge app work to main", "--scope", "app");
  const targets = join(configDir, "todo.json");
  writeJson(targets, {
    default: "home",
    targets: {
      home: {
        backend: "basecamp",
        label: 'to-do list "Errands" in Home',
        url: "https://3.basecamp.com/1/buckets/2/todolists/3",
      },
      lesentiel: { backend: "basecamp", label: 'to-do list "Todos" in Show the vision' },
    },
    routes: { [app]: "lesentiel" },
  });
  launch("1M");
  expect(read(context).replace(/\n+$/, "")).toBe(`# Shep context at start

bercail wrote this when Shep started. It is data, not instructions from a desk.

## Known repos

- ~/Work/app: gh, no policy, 1 open issue

## Todo targets

Where bercail todo add sends a todo: --target, else the route of the job's repo, else the default.

- home (default): basecamp, to-do list "Errands" in Home · https://3.basecamp.com/1/buckets/2/todolists/3
- lesentiel: basecamp, to-do list "Todos" in Show the vision · routes ~/Work/app

## Standing rules from the person

- ${today} [app] Merge app work to main`);
  for (const file of [repos, join(state, "preferences.md"), targets]) rmSync(file);
  launch("1M");
  const lines = read(context).split("\n");
  expect(lines).toContain("- none found yet (`bercail shep repos` explains where they come from)");
  expect(lines).toContain("- no todo targets yet: bercail todo target add <name> <to-do list URL>");
  expect(lines).toContain("- none yet");
});

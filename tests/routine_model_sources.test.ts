// Drive the models query and the runner's change detection with invented leaderboards.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import { isolateCli, ROOT, writeJson } from "./shell.ts";

const posixOnly = it.skipIf(process.platform === "win32");
posixOnly("adds role-specific evidence without waking Shep when a board breaks", (ctx) => {
  const { home, stub, run, need, needCompiled } = isolateCli(ctx);
  need(ctx, "flock");
  needCompiled(ctx);
  const pi = `${home}/.local/share/bercail/pi`;
  mkdirSync(`${pi}/op-shim`, { recursive: true });
  mkdirSync(`${home}/.config/bercail`, { recursive: true });
  writeFileSync(
    `${home}/.config/bercail/config.toml`,
    '[bstack]\naa_key_ref = "op://test/key"\nop_service_account = "~/account"\n' +
      '[shep]\nmodel = "openai/gpt-9-astra"\n[routine.models]\nrun = "models"\nat = "08:00"\n' +
      'skip = ["provider:openai"]\ngo_plan = "go-plus"\n',
  );
  writeFileSync(`${home}/account`, "fake", { mode: 0o600 });
  writeFileSync(`${pi}/op-shim/op`, "#!/bin/sh\necho test-key\n", { mode: 0o755 });
  const lead = ["pi", "--model", "openai/gpt-9-astra:high"];
  writeJson(`${pi}/lead.json`, lead);
  writeJson(`${pi}/roles.json`, {
    "bstack-builder": lead,
    "bstack-judge-sol": ["env", "BERCAIL_ROLE=judge", "pi", "--model", "openai/gpt-9-sol:high"],
  });
  writeFileSync(`${pi}/models`, "");
  stub("claude", `echo '{"loggedIn":false,"authMethod":"none"}'; exit 1`);
  stub(
    "pi",
    `if [ "$1" = auth ]; then echo '{"authType":"oauth"}'; test ! -f "$HOME/failed"; exit; fi
echo 'provider model context max-out thinking
openai gpt-9-astra 1M 128K yes
openai gpt-9-sol 1M 128K yes
opencode-go bolt-2 1M 128K yes
acme red 1M 128K yes
acme blue 1M 128K yes
acme gold 1M 128K yes
acme green 1M 128K yes
acme violet 1M 128K yes
acme old 1M 128K yes
openai gpt-8-astra 1M 128K yes
opencode big-pickle 1M 128K yes'`,
  );
  const extra = ["Old", "Red", "Blue", "Gold", "Green", "Violet", "GPT 8 Astra", "Big Pickle"];
  const data = [...extra, "GPT 9 Astra", "GPT 9 Sol", "Bolt 2"].map((name, i) => ({
    name,
    evaluations: { artificial_analysis_intelligence_index: i * 4 + 10 },
    artificial_analysis_intelligence_index_cost: null,
  }));
  writeJson(`${home}/aa`, { intelligence_index_version: 1, pagination: { total_pages: 1 }, data });
  const go = { monthly_usage: { go: 17, "go-plus": 30, "go-teams": 22 }, training: true };
  const cost = { text: { input: { price: 2 }, output: { price: 7 } } };
  writeJson(`${home}/models`, { data: [{ id: "bolt-2", name: "Bolt 2", go, cost }] });
  const source = 'for url do :; done; echo "$*" >> "$HOME/reads"; cat "$HOME/${url##*/}"';
  stub("curl", `case "$*" in *artificialanalysis.ai*) cat "$HOME/aa";; *) ${source};; esac`);
  stub("chromium", source);
  const page = (slug: string, board: unknown, f = "$L1") => {
    const route = JSON.stringify({ c: ["", "leaderboard", slug], f });
    const stream = `0:${route}\naf:I[1,[],"LeaderboardEntriesSection"]\n1:${JSON.stringify(["$", "$Laf", null, board])}\n`;
    writeFileSync(`${home}/${slug}`, `<script>self.__next_f.push(${JSON.stringify([1, stream])})</script>`);
  };
  const row = (model: string, score: number, version = "") => ({
    model: `${model} (Agent)${version ? "" : " max"}`,
    score,
    version,
    confidenceInterval_upper: 2,
  });
  const entries = [row("GPT 9 Astra", 4.05), row("GPT 9 Sol", 8)];
  page("swe-atlas", {
    leaderboardTitle: "SWE Atlas",
    variants: ["overall", "testwriting", "refactoring", "qna"].map((key, i) => ({
      key,
      entries: [...entries, row("Bolt 2", [14, 8.05, 0, 2][i]!)],
    })),
  });
  const dated = { ...row("Bolt 2", 20), model: "Bolt 2 (Agent) 1017" };
  const hil = { entries: [entries[0], dated, row("Bolt 2", 20, "bolt-2-1017")] };
  page("hil", hil);
  const psi = [row("GPT 9 Astra", 4, "high"), row("Bolt 2", 16, "high"), row("Bolt 2 1214", 17, "high")];
  page("psi-bench", { entries: psi });
  const routine = (...flags: string[]) => {
    const { status, output } = run([`${ROOT}/bin/bercail`, "routine", "run", "models", ...flags]);
    expect(status, output).toBe(0);
    return output;
  };
  const dry = routine("--dry-run");
  expect(dry).toContain("lead: opencode-go/bolt-2 looks better");
  expect(dry).not.toContain("openai/gpt-9-sol scores");
  expect(dry).toMatch(/Scale Labs.*Overall agrees.*Agent.*max.*Test Writing too close to call.*Refactoring disagrees/);
  expect(dry).toContain("QnA disagrees");
  expect(dry).toMatch(/HiL-Bench not listed.*PSI Bench agrees .*Agent high/);
  expect(dry).toContain("ChatGPT plan");
  expect(dry).toMatch(/OpenCode Go Plus.*\$30.*\$2.*\$7.*trains on requests/);
  expect(dry).not.toContain("$17");
  expect(readFileSync(`${home}/reads`, "utf8").trim().split("\n")).toHaveLength(4);
  expect(routine()).toContain("emitted");
  const warned = /Scale Labs hil unavailable[\s\S]*4 found, nothing new or changed/;
  page("hil", { entries }, "$L2");
  expect(routine()).toMatch(warned);
  page("hil", { entries: [{ ...dated, model: "Bolt 2 (Agent) maximum" }] });
  expect(routine()).toMatch(warned);
  page("hil", hil);
  for (const version of ["maximum", "maximum (2027-01-01)"]) {
    page("psi-bench", { entries: psi.map((entry) => ({ ...entry, version })) });
    expect(routine()).toMatch(/Scale Labs psi-bench unavailable[\s\S]*4 found, nothing new or changed/);
  }
  page("psi-bench", { entries: psi });
  expect(routine()).toContain("4 found, nothing new or changed");
  writeJson(`${home}/models`, { data: [{ id: "bolt-2", name: "Bolt 2 1214", go, cost }] });
  expect(routine("--dry-run")).toContain("PSI Bench not listed");
  writeJson(`${home}/models`, {});
  writeFileSync(`${home}/failed`, "");
  expect(routine("--dry-run")).toMatch(/Current: plan unknown[\s\S]*PSI Bench unavailable/);

  const lists = "list_shep=acme/red:low acme/blue\nlist_lead=openai/gpt-9-astra:high acme/gold opencode-go/bolt-2";
  writeFileSync(`${pi}/models`, `${lists}\nclaude=acme/old\nsonnet=acme/old\n`);
  const chain = (role: string, list: string) => ["env", `BERCAIL_ROLE=${role}`, `BERCAIL_MODEL_LIST=${list}`, ...lead];
  writeJson(`${pi}/roles.json`, {
    "bstack-builder": chain("builder", "openai/gpt-9-astra:high acme/green"),
    "bstack-judge": chain("judge", "openai/gpt-9-astra:high openai/gpt-9-sol:high openai/gpt-8-astra acme/violet"),
  });
  const listed = routine("--dry-run");
  expect(listed).toContain("shep runs acme/red at low");
  expect(listed).toMatch(/fallback-shep-1 runs acme\/blue at low.*\n.*\n.*HiL-Bench/);
  expect(listed).toContain("fallback-lead-1: acme/violet looks better than acme/gold");
  expect(listed).toContain("fallback-builder-1 runs acme/green at high");
  expect(listed).toMatch(/fallback-judge-1 runs acme\/violet at high.*\n.*\n.*QnA/);
  expect(listed).not.toMatch(/acme\/old|gpt-8-astra|opencode\/big-pickle/);
});

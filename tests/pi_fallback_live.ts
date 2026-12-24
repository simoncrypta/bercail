// Real Pi with offline providers, no subscriptions or API requests: for each
// scenario, bstack's fallback extension pauses a limited role on its own model, or
// moves it down its chain on a plan limit, after Pi's own retries, keeps the
// desk's thinking level, and logs what it did.
// Usage: PI_FALLBACK_BIN=PI node tests/pi_fallback_live.ts
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type Event = {
  type?: string;
  event?: string;
  model?: string;
  id?: string;
  provider?: string;
  reasoning?: string;
  role?: string;
  userTurns?: number;
  at: number;
  messages: { role?: string; content?: unknown; stopReason?: string }[];
};
type SessionEntry = {
  type?: string;
  provider?: string;
  thinkingLevel?: string;
  customType?: string;
  display?: unknown;
  content?: unknown;
  data?: {
    text?: string;
    dead?: Record<string, unknown>;
    until?: number;
    skipped?: string[];
    reason?: string;
    completion?: string;
    episode_id?: string;
    attempt_id?: string;
    role?: string;
    phase?: string;
    candidate?: string;
    issue?: string;
  };
  details?: { dead?: Record<string, unknown>; skipped?: string[] };
};
type Dead = { provider?: string; model?: string };

const root = fileURLToPath(new URL("../", import.meta.url));
// Run COMMAND and stop it once it is paused: press Esc when the desk reports blocked (an OSC 7501
// record), or send SIGTERM when the session records the pause. A hung run is killed after 30 s.
const stopWhenPaused = (how: "esc" | "sigterm", command: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) =>
  new Promise<{ stdout: string; stderr: string; error?: Error; stoppedAt?: number; closedAt?: number }>((done) => {
    // Print mode reads a piped stdin to its end, so only the TUI gets one.
    const child = spawn(command, args, { env, cwd, stdio: [how === "esc" ? "pipe" : "ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let stoppedAt: number | undefined;
    const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
    const stop = () => {
      if (stoppedAt) return;
      stoppedAt = Date.now();
      if (how === "esc") child.stdin!.write("\x1b");
      else child.kill("SIGTERM");
    };
    const poll = setInterval(() => {
      const session = join(cwd, "session.jsonl");
      if (how === "sigterm" && existsSync(session) && readFileSync(session, "utf8").includes("bercail-fallback-pause"))
        stop();
    }, 100);
    child.stdout!.on("data", (chunk) => {
      stdout += chunk;
      if (how === "esc" && stdout.includes("\x1b]7501;state=blocked")) setTimeout(stop, 300);
    });
    child.stderr!.on("data", (chunk) => (stderr += chunk));
    child.on("close", () => {
      clearTimeout(timer);
      clearInterval(poll);
      done({ stdout, stderr, stoppedAt, closedAt: Date.now() });
    });
  });
const pi = process.env.PI_FALLBACK_BIN || "pi";
const version = spawnSync(pi, ["--version"], { encoding: "utf8" }).stdout.trim();
const [major, minor] = version.split(".").map(Number);
assert.ok(major > 1 || (major === 1 && minor >= 5), `tests require real Pi >=1.5 (found ${version})`);
const tmp = mkdtempSync(join(tmpdir(), "pi-fallback-"));
try {
  for (const scenario of [
    "429",
    "401",
    "403",
    "400",
    "500",
    "context",
    "usage",
    "bridge",
    "bridge-auth",
    "bridge-success",
    "bridge-warning",
    "retry-success",
    "stale",
    "abort",
    "missing-auth",
    "bridge-missing-auth",
    "bridge-metered",
    "bridge-subscription",
    "bridge-oauth-token",
    "user-reset",
    "followup-reset",
    "new-user-reset",
    "tui-status",
    "tui-pause",
    "tui-esc",
    "sigterm-pause",
    "status-only-400",
    "status-only-401",
    "status-only-403",
    "restore",
    "no-restore",
    "dead-402",
    "dead-credits",
    "plan-window",
    "model-window",
    "passed-reset",
    "role-paused",
    "judge-paused",
    "judge-stop",
    "judge-no-fable",
    "opus-window",
    "opus-plan-window",
    "cli-diagnostic",
    "lead-dead",
    "lead-no-login",
    "safety-absent",
    "safety-200",
    "safety-400",
    "safety-403",
    "safety-429",
    "safety-402",
    "safety-header",
    "safety-quota",
    "safety-secret",
    "safety-retry-success",
    "safety-stream",
    "safety-sensitive",
    "safety-content-filter",
    "safety-labels",
    "refusal-error",
    "refusal-stop",
    "refusal-stream",
    "harmless-quote",
    "ordinary-refusal",
  ].filter((name) => !process.env.PI_FALLBACK_FILTER || new RegExp(process.env.PI_FALLBACK_FILTER).test(name))) {
    const dir = join(tmp, scenario);
    mkdirSync(join(dir, "profile/extensions"), { recursive: true });
    mkdirSync(join(dir, "agent"), { recursive: true });
    mkdirSync(join(dir, "bin"));
    for (const name of ["fallback.ts", "model-pin.ts"])
      copyFileSync(join(root, "bstack/pi/extensions", name), join(dir, "profile/extensions", name));
    const helper = join(root, "bstack/pi/extensions/provider-error.ts");
    if (existsSync(helper)) copyFileSync(helper, join(dir, "profile/extensions/provider-error.ts"));
    // The judge runs fake-a (its GPT) at high; its chain is the bridge's Sonnet, then OpenCode Go's GLM.
    const judge = [
      "429",
      "usage",
      "bridge",
      "missing-auth",
      "bridge-missing-auth",
      "bridge-metered",
      "bridge-subscription",
      "bridge-oauth-token",
      "user-reset",
      "followup-reset",
      "new-user-reset",
      "tui-status",
      "restore",
      "no-restore",
      "dead-402",
      "dead-credits",
      "judge-paused",
      "judge-stop",
      "judge-no-fable",
    ].includes(scenario);
    const twoTurns = ["new-user-reset", "restore", "no-restore"].includes(scenario);
    // Where OpenCode Go has no login, the judge's GLM step is skipped too.
    const goLoggedOut = ["missing-auth", "bridge-missing-auth", "bridge-metered", "judge-no-fable", "judge-stop"];
    // The opus-* lead runs fake-a/model as its Opus, with fake-c as the GPT step of its chain.
    // Elsewhere the lead's chain is its own model alone, so only the judge moves.
    writeFileSync(
      join(dir, "profile/models"),
      scenario.startsWith("opus-")
        ? "claude=fake-a/model#high\nfable=fake-a/other\ngpt=fake-c/astra\n"
        : "claude=\nfable=\ngpt=fake-a/model\nsonnet=claude-bridge/claude-sonnet-5-5\nglm=opencode-go/glm-5.4\n",
    );
    writeFileSync(
      join(dir, "agent/settings.json"),
      JSON.stringify({ retry: { enabled: true, maxRetries: 2, baseDelayMs: 5 }, compaction: { enabled: false } }),
    );
    const auth =
      scenario === "bridge-metered"
        ? { loggedIn: true, authMethod: "api_key_helper" }
        : ["bridge-subscription", "cli-diagnostic"].includes(scenario)
          ? { loggedIn: true, authMethod: "claude.ai" }
          : scenario === "bridge-oauth-token"
            ? { loggedIn: true, authMethod: "oauth_token" }
            : { loggedIn: false };
    writeFileSync(join(dir, "bin/claude"), `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(auth)}'\n`, { mode: 0o755 });
    // A stand-in hc: the child's parent is t-lead, and every call is logged.
    writeFileSync(
      join(dir, "bin/hc"),
      `#!/bin/sh\nprintf '%s\\n' "$*" >>'${join(dir, "hc.log")}'\n[ "$1" = get ] && printf '%s\\n' '{"parent":"t-lead","labels":{"bercail.issue":"example-237","bercail.issue_title":"Offline review","bercail.phase":"final-delta-review","bercail.candidate":"tree-237"}}'\nexit 0\n`,
      { mode: 0o755 },
    );
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: dir,
      XDG_STATE_HOME: join(dir, "state"),
      XDG_CONFIG_HOME: join(dir, "config"),
      XDG_DATA_HOME: join(dir, "data"),
      XDG_CACHE_HOME: join(dir, "cache"),
      XDG_RUNTIME_DIR: join(dir, "run"),
      TMPDIR: dir,
      PI_CODING_AGENT_DIR: join(dir, "agent"),
      PI_FALLBACK_CASE: scenario,
      PI_FALLBACK_LOG: join(dir, "events.jsonl"),
      PI_OFFLINE: "1",
      PATH: `${dir}/bin:${process.env.PATH}`,
    };
    for (const key of Object.keys(env))
      if (/^(HC_|HERDR_|BERCAIL_|BEADS_|BD_)/.test(key) || key === "BASH_ENV") delete env[key];
    if (goLoggedOut.includes(scenario)) delete env.PI_FALLBACK_GO_KEY;
    else env.PI_FALLBACK_GO_KEY = "offline-test-key";
    if (scenario === "role-paused") Object.assign(env, { BERCAIL_ROLE: "builder", HC_TERMINAL_ID: "t-child" });
    if (judge) env.BERCAIL_ROLE = "judge";
    if (scenario === "judge-stop") env.HC_TERMINAL_ID = "t-child";
    if (scenario.startsWith("safety-")) Object.assign(env, { BERCAIL_ROLE: "judge", HC_TERMINAL_ID: "t-child" });
    if (scenario.startsWith("safety-") || scenario === "refusal-stream") {
      env.BERCAIL_RESULT_PATH = join(dir, "handoff-result.json");
      writeFileSync(
        env.BERCAIL_RESULT_PATH,
        JSON.stringify({ status: "ready", verification: [{ candidate: "old-tree", evidence: "proof.txt" }] }),
      );
      writeFileSync(join(dir, "proof.txt"), "candidate-specific proof");
    }
    const args = [
      "--offline",
      "--no-extensions",
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      "--no-builtin-tools",
      "--no-mcp",
      // tmpdir() sits under the real HOME on a desk, and its ~/.agents/skills would ask for trust.
      "--no-approve",
      "--mode",
      "json",
      "--session",
      join(dir, "session.jsonl"),
      "-e",
      join(dir, "profile/extensions/fallback.ts"),
      "-e",
      resolve(root, "tests/pi_fallback_provider.ts"),
      "--model",
      scenario === "lead-no-login"
        ? "claude-bridge/model:high"
        : scenario === "cli-diagnostic"
          ? "pi-claude-cli/model:high"
          : "fake-a/model:high",
      "-p",
      "Finish the original request.",
      ...(twoTurns ? ["Second real user turn"] : []),
    ];
    let command = pi;
    if (["tui-status", "tui-pause", "tui-esc"].includes(scenario)) {
      command = "script";
      env.HC_TERMINAL_ID = "t-offline-test";
      env.PI_PROGRAM_STATUS = "1";
      env.PI_FALLBACK_TUI_SHUTDOWN = "1";
      args.splice(args.indexOf("--mode"), 2);
      args.splice(args.indexOf("-p"), 1);
      const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
      const shellCommand = [pi, ...args].map(quote).join(" ");
      args.splice(0, args.length, "-qefc", shellCommand, "/dev/null");
    }
    const result =
      scenario === "tui-esc" || scenario === "sigterm-pause"
        ? await stopWhenPaused(scenario === "tui-esc" ? "esc" : "sigterm", command, args, env, dir)
        : spawnSync(command, args, {
            env,
            cwd: dir,
            encoding: "utf8",
            timeout: 30000,
            // A run stuck in a pause would ignore the default SIGTERM.
            killSignal: "SIGKILL",
            maxBuffer: 8 * 1024 * 1024,
          });
    writeFileSync(join(dir, "stdout.jsonl"), result.stdout || "");
    writeFileSync(join(dir, "stderr.log"), result.stderr || "");
    assert.equal(result.error, undefined, `${scenario}: ${result.error}`);
    assert.doesNotMatch(
      result.stderr,
      /Failed to load extension|extension.*error|without runnable model context/i,
      `${scenario}: ${result.stderr}`,
    );
    const events: Event[] = readFileSync(join(dir, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const requests = events.filter((e) => e.type === "request");
    const switches = events.filter((e) => e.event === "model_select");
    const session: SessionEntry[] = readFileSync(join(dir, "session.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    // These pause on the desk's own model and then finish there.
    const paused = [
      "plan-window",
      "model-window",
      "passed-reset",
      "tui-pause",
      "role-paused",
      "missing-auth",
      "bridge-missing-auth",
      "bridge-metered",
      "judge-no-fable",
      "cli-diagnostic",
    ].includes(scenario);
    const noSwitch =
      paused ||
      ["judge-stop", "dead-402", "dead-credits", "lead-dead", "lead-no-login", "tui-esc", "sigterm-pause"].includes(
        scenario,
      ) ||
      [
        "401",
        "403",
        "400",
        "500",
        "context",
        "bridge-auth",
        "bridge-success",
        "bridge-warning",
        "retry-success",
        "stale",
        "abort",
        "status-only-400",
        "status-only-401",
        "status-only-403",
      ].includes(scenario) ||
      scenario.startsWith("safety-") ||
      ["refusal-error", "refusal-stop", "refusal-stream", "harmless-quote", "ordinary-refusal"].includes(scenario);
    if (noSwitch) assert.equal(switches.length, 0, `${scenario}: must not switch`);
    else {
      assert.ok(switches.length > 0, `${scenario}: must switch; ${result.stderr}`);
      const target = ["bridge-subscription", "bridge-oauth-token"].includes(scenario)
        ? "claude-bridge"
        : scenario.startsWith("opus-")
          ? "fake-c"
          : "opencode-go";
      assert.equal(switches[0].model, target, scenario);
      if (target === "claude-bridge") assert.equal(switches[0].id, "claude-sonnet-5-5", "the judge's Sonnet step");
      if (scenario.startsWith("opus-"))
        assert.equal(switches[0].id, "astra", "Opus moves down its chain, not to Fable");
      // Pi's setModel resets thinking to its default (medium); the desk's :high must stay, over the models file's #low and :medium.
      assert.deepEqual(
        [...new Set(requests.map((e) => e.reasoning))],
        ["high"],
        `${scenario}: every request at the desk's thinking level`,
      );
      assert.equal(
        session.filter((e) => e.type === "thinking_level_change").at(-1)?.thinkingLevel,
        "high",
        `${scenario}: session ends at the desk's level`,
      );
      assert.ok(
        session.some((e) => e.type === "model_change" && e.provider === target),
        `${scenario}: model persisted`,
      );
      assert.ok(
        session.some((e) => e.type === "custom_message" && e.customType === "bercail-fallback" && e.display),
        `${scenario}: visible session note`,
      );
      assert.match(result.stdout, /PI_FALLBACK_OK/, `${scenario}: turn finishes`);
    }
    const pauses = session.filter((e) => e.type === "custom" && e.customType === "bercail-fallback-pause");
    const notes = session.filter((e) => e.type === "custom_message" && e.customType === "bercail-fallback");
    if (paused) {
      const desk = scenario === "cli-diagnostic" ? "pi-claude-cli/model" : "fake-a/model";
      assert.deepEqual(
        [...new Set(requests.map((e) => `${e.provider}/${e.id}`))],
        [desk],
        `${scenario}: every request on the desk's own model, no other model`,
      );
      assert.equal(pauses.length, 1, `${scenario}: one pause`);
      assert.match(pauses[0].data!.text!, /Paused until \d\d:\d\d; then the same request goes on/);
      const resumed = requests.filter((e) => e.at >= pauses[0].data!.until!);
      assert.ok(resumed.length > 0, `${scenario}: a request after the reset`);
      assert.equal(
        requests.at(-1)!.at >= pauses[0].data!.until!,
        true,
        `${scenario}: the last request waits for the reset`,
      );
      assert.ok(
        resumed[0].messages.some(
          (m) => m.role === "user" && JSON.stringify(m.content).includes("Finish the original request"),
        ),
        `${scenario}: the same request goes on`,
      );
      assert.equal(
        resumed[0].messages.some((m) => m.role === "assistant" && m.stopReason === "error"),
        false,
        `${scenario}: failed assistant omitted`,
      );
      assert.equal(events.filter((e) => e.event === "before_agent_start").length, 1, `${scenario}: same user run`);
      assert.ok(
        notes.some(
          (e) =>
            e.display &&
            new RegExp(`^Limit lifted at \\d\\d:\\d\\d: continuing the same request on ${desk}\\.$`).test(
              String(e.content),
            ),
        ),
        `${scenario}: visible resume note`,
      );
      assert.deepEqual([...new Set(requests.map((e) => e.reasoning))], ["high"], `${scenario}: the desk's level`);
      assert.match(result.stdout, /PI_FALLBACK_OK/, `${scenario}: turn finishes`);
    }
    if (["missing-auth", "bridge-missing-auth", "bridge-metered"].includes(scenario))
      assert.ok(
        pauses[0].data!.skipped!.some((s) =>
          scenario === "missing-auth"
            ? s === "opencode-go/glm-5.4: no login"
            : s.startsWith("claude-bridge/claude-sonnet-5-5: no Claude subscription login"),
        ),
        `${scenario}: the stand-in could not run, so the judge waits for GPT: ${JSON.stringify(pauses[0].data!.skipped)}`,
      );
    if (["429", "stale", "retry-success"].includes(scenario)) {
      assert.equal(
        requests.filter((e) => e.provider === "fake-a").length,
        scenario === "retry-success" ? 2 : scenario === "stale" ? 2 : 3,
        `${scenario}: native retry budget`,
      );
    }
    if (scenario.startsWith("safety-")) {
      // Pi retries text containing 429 before extensions reach final settlement.
      const nativeRequests = scenario === "safety-429" ? 3 : scenario === "safety-retry-success" ? 2 : 1;
      const failedAttempts = scenario === "safety-retry-success" ? 1 : nativeRequests;
      assert.equal(requests.length, nativeRequests, `${scenario}: only native attempts, no fallback continuation`);
      const failures = session.filter((e) => e.type === "custom" && e.customType === "bercail-provider-error");
      assert.equal(failures.length, failedAttempts, `${scenario}: retain each native failure attempt`);
      assert.ok(
        failures.every((e) => e.data?.reason === "provider_safety_block" && e.data.completion === "incomplete"),
      );
      assert.equal(new Set(failures.map((e) => e.data?.episode_id)).size, 1, "one blocked episode");
      assert.equal(new Set(failures.map((e) => e.data?.attempt_id)).size, failedAttempts, "distinct attempts");
      assert.ok(
        failures.every(
          (e) =>
            e.data?.candidate === "tree-237" &&
            e.data.phase === "final-delta-review" &&
            e.data.role === "judge" &&
            e.data.issue === "example-237",
        ),
      );
      const hc = readFileSync(join(dir, "hc.log"), "utf8");
      assert.equal(hc.split("\n").filter((line) => line.startsWith("send ")).length, 1, "one parent notice");
      assert.match(hc, /example-237: Offline review/);
      assert.match(hc, /final-delta-review.*tree-237/);
      assert.match(hc, /incomplete/);
      assert.doesNotMatch(hc, /do this part yourself|approved|secret-canary-237|request body private/i);
      assert.doesNotMatch(JSON.stringify(failures), /secret-canary-237|request body private/);
      assert.equal(
        session.some((e) => e.customType === "bercail-fallback"),
        false,
        "no rewritten continuation",
      );
      const artifact = JSON.parse(readFileSync(join(dir, "handoff-result.json"), "utf8"));
      assert.equal(artifact.status, "blocked", "native success cannot approve a safety-blocked phase");
      assert.equal(artifact.completion, "incomplete");
      assert.equal(artifact.verification[0].candidate, "old-tree");
      assert.equal(readFileSync(join(dir, "proof.txt"), "utf8"), "candidate-specific proof");
    }
    const expectedReason: Record<string, string> = {
      "401": "auth_expired_or_denied",
      "403": "auth_expired_or_denied",
      "400": "unknown_provider_error",
      "500": "transient_transport",
      usage: "usage_limit",
      "bridge-auth": "auth_expired_or_denied",
      "bridge-warning": "unknown_provider_error",
      "429": "usage_limit",
    };
    if (expectedReason[scenario])
      assert.ok(
        session.some(
          (entry) => entry.customType === "bercail-provider-error" && entry.data?.reason === expectedReason[scenario],
        ),
        `${scenario}: typed failure persisted`,
      );
    if (["refusal-error", "refusal-stop", "refusal-stream"].includes(scenario)) {
      assert.ok(session.some((e) => e.customType === "bercail-provider-error" && e.data?.reason === "model_refusal"));
      assert.equal(requests.length, 1);
      if (scenario === "refusal-stream") {
        const artifact = JSON.parse(readFileSync(join(dir, "handoff-result.json"), "utf8"));
        assert.equal(artifact.provider_error.reason, "model_refusal");
        assert.equal(artifact.completion, "incomplete");
      }
    }
    if (["harmless-quote", "ordinary-refusal"].includes(scenario)) {
      assert.equal(
        session.some((e) => e.customType === "bercail-provider-error"),
        false,
        "no prose inference",
      );
      assert.equal(requests.length, 1);
    }
    if (scenario === "tui-status") {
      // oxlint-disable-next-line no-control-regex -- an OSC 7501 record is ESC ] ... BEL or ST.
      const records = [...result.stdout.matchAll(/\x1b\]7501;([^\x07\x1b]+)(?:\x07|\x1b\\)/g)].map((m) => m[1]);
      assert.equal(records.filter((r) => r.includes("id=bercail-fallback")).length, 0, "Pi owns program status");
      const done = records.find((r) => r.startsWith("state=done:app=pi:msg="));
      assert.ok(done, `Pi done status missing: ${records.join(" | ")}`);
      assert.match(
        Buffer.from(done.split("msg=")[1], "base64").toString(),
        /stand-in opencode-go\/glm-5\.4/,
        "session name carries the switch",
      );
      assert.match(result.stdout, /stand-in: opencode-go\/glm-5\.4/, "real Pi footer status");
    }
    if (scenario === "tui-pause") {
      // oxlint-disable-next-line no-control-regex -- an OSC 7501 record is ESC ] ... BEL or ST.
      const records = [...result.stdout.matchAll(/\x1b\]7501;([^\x07\x1b]+)(?:\x07|\x1b\\)/g)].map((m) => m[1]);
      const decode = (record: string) => Buffer.from(record.split("msg=")[1] ?? "", "base64").toString();
      const blocked = records.findIndex(
        (r) => r.startsWith("state=blocked") && /paused until \d\d:\d\d/.test(decode(r)),
      );
      assert.ok(blocked >= 0, `the paused desk reports blocked, so Shep gets the event: ${records.join(" | ")}`);
      assert.ok(
        records.slice(blocked + 1).some((r) => r.startsWith("state=working")),
        "back to working once the limit lifts",
      );
      assert.ok(
        records.slice(blocked + 1).some((r) => r.startsWith("state=done")),
        "then done",
      );
    }
    if (scenario === "429") {
      const firstSwitch = events.findIndex((e) => e.event === "model_select");
      assert.equal(
        events.slice(0, firstSwitch).filter((e) => e.type === "request").length,
        3,
        "switch only after retry exhaustion",
      );
      assert.ok(requests[2].at - requests[0].at >= 10, "Pi retry backoff precedes fallback");
      const next = requests.find((e) => e.provider === "opencode-go");
      assert.ok(
        next!.messages.some(
          (m) => m.role === "user" && JSON.stringify(m.content).includes("Finish the original request"),
        ),
        "original request preserved",
      );
      assert.equal(
        next!.messages.some((m) => m.role === "assistant" && m.stopReason === "error"),
        false,
        "failed assistant omitted",
      );
      assert.equal(events.filter((e) => e.event === "before_agent_start").length, 1, "same user run");
      assert.equal(events.filter((e) => e.event === "agent_settled").length, 1, "settles only after continuation");
    }
    if (["user-reset", "followup-reset", "new-user-reset"].includes(scenario)) {
      assert.deepEqual(
        switches.map((e) => e.model),
        ["opencode-go", "fake-a"],
        "a user message after the reset goes back to the desk's model",
      );
      assert.equal(
        events.filter((e) => e.event === "message_start" && e.role === "user").length,
        2,
        "two real user messages",
      );
      assert.equal(
        events.filter((e) => e.event === "before_agent_start").length,
        scenario === "new-user-reset" ? 2 : 1,
        "queued messages reset without before_agent_start",
      );
    }
    if (scenario === "429") {
      // The same session in a new Pi on the desk's own model, as desk restart and restore start it.
      const again = spawnSync(command, args, {
        env,
        cwd: dir,
        encoding: "utf8",
        timeout: 30000,
        killSignal: "SIGKILL",
      });
      assert.equal(again.status, 0, `restart: the launch-model check passes before the stand-in: ${again.stderr}`);
      const later = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").slice(events.length);
      assert.deepEqual(
        later.map((line) => JSON.parse(line) as Event).flatMap((e) => (e.type === "request" ? [e.provider] : [])),
        ["opencode-go"],
        "restart: no request to the desk's own model while its limit holds",
      );
    }
    const turn2 = requests.filter((e) => e.userTurns === 2);
    const restores = session.filter((e) => e.type === "custom" && e.customType === "bercail-fallback-restore");
    if (scenario === "restore") {
      assert.deepEqual(
        switches.map((e) => `${e.model}/${e.id}`),
        ["opencode-go/glm-5.4", "fake-a/model"],
        "falls back, then back to the desk's model",
      );
      assert.deepEqual(
        turn2.map((e) => `${e.provider}:${e.reasoning}`),
        ["fake-a:high"],
        "the next user turn runs on the desk's model at its level",
      );
      assert.equal(restores.length, 1, "the switch back is logged");
      assert.match(
        restores[0]!.data!.text!,
        /back to fake-a\/model \(thinking high\) from opencode-go\/glm-5\.4/,
        "restore note",
      );
      assert.equal(
        session.filter((e) => e.type === "model_change").at(-1)?.provider,
        "fake-a",
        "session ends on the desk's model",
      );
    }
    if (scenario === "no-restore") {
      assert.deepEqual(
        switches.map((e) => e.model),
        ["opencode-go"],
        "the stand-in stays: GPT is still limited",
      );
      assert.equal(
        turn2.some((e) => e.provider === "fake-a"),
        false,
        "no request to the desk's model before its limit lifts",
      );
      assert.equal(restores.length, 0, "no restore while limited");
      assert.equal(pauses.length, 1, "a limited stand-in pauses the judge");
      assert.match(String(notes.at(-1)?.content), /continuing the same request on opencode-go\/glm-5\.4/);
    }
    if (["dead-402", "dead-credits"].includes(scenario)) {
      assert.equal(requests.length, 1, "dead is not a limit: no native retries and no step down the chain");
      const dead: Dead[] = readFileSync(join(dir, "state/bercail/fallback-dead.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.deepEqual(
        dead.map((e) => [e.provider, e.model]),
        [["fake-a", "fake-a/model"]],
        "one dead record for doctor",
      );
      const stop = session.find((e) => e.type === "custom" && e.customType === "bercail-fallback-error");
      assert.match(
        stop?.data?.text ?? "",
        /^Dead model: fake-a\/model cannot go on: .*Add credits/,
        "the stop says dead",
      );
      assert.ok(stop?.data?.dead?.["fake-a"], "dead providers in the stop's data");
    }
    if (scenario === "model-window")
      assert.equal(
        requests.some((e) => e.id === "other"),
        false,
        "a role not on Opus pauses on a one-model window: no other model on the plan",
      );
    if (scenario === "passed-reset")
      assert.ok(
        pauses[0].data!.until! - requests[0].at < 5000,
        "a reset that has passed retries in a second, not as an unknown reset in 5 minutes",
      );
    if (scenario === "cli-diagnostic")
      assert.ok(
        pauses[0].data!.until! % 1000 === 0 && pauses[0].data!.until! - requests[0].at < 5000,
        "pi-claude-cli sends no headers: the pause ends at its diagnostic's reset, not as an unknown reset in 5 minutes",
      );
    if (scenario === "opus-window")
      assert.ok(
        notes.some((e) => /the lead switched fake-a\/model → fake-c\/astra/.test(String(e.content))),
        "the note names the lead's move down its chain",
      );
    if (scenario === "judge-no-fable")
      assert.equal(
        requests.some((e) => ["claude-bridge", "opencode-go"].includes(e.provider!)),
        false,
        "no usable step: the judge waits for GPT",
      );
    if (scenario === "opus-plan-window")
      assert.equal(
        requests.some((e) => e.id === "other"),
        false,
        "a plan window moves the lead on Opus down its chain, never to Fable",
      );
    if (scenario === "role-paused")
      assert.equal(
        readFileSync(join(dir, "hc.log"), "utf8").includes("send "),
        false,
        "a paused builder tells its lead nothing: it goes on",
      );
    if (scenario === "judge-paused") {
      assert.deepEqual(
        switches.map((e) => e.model),
        ["opencode-go"],
        "a GPT limit moves the judge down its chain to GLM",
      );
      assert.equal(pauses.length, 1, "a GLM limit after that pauses the judge");
      assert.match(pauses[0].data!.text!, /^Rate limit: opencode-go\/glm-5\.4 is limited until/);
      const after = requests.filter((e) => e.at >= pauses[0].data!.until!);
      assert.ok(
        after.length > 0 && after.every((e) => e.provider === "opencode-go"),
        "resumes on GLM, which reset first",
      );
      assert.ok(
        session.some((e) => e.type === "model_change" && e.provider === "opencode-go"),
        "the switch to the stand-in is persisted",
      );
    }
    const stops = session.filter((e) => e.type === "custom" && e.customType === "bercail-fallback-error");
    if (["judge-stop", "dead-402", "dead-credits", "lead-dead", "lead-no-login"].includes(scenario)) {
      assert.equal(stops.length, 1, `${scenario}: one stop`);
      assert.equal(pauses.length, 0, `${scenario}: a limit that never resets does not pause`);
      assert.match(
        stops[0].data!.text!,
        scenario === "lead-no-login"
          ? /^Rate limit: claude-bridge\/model cannot go on: .*no Claude subscription login.*Run claude auth login/
          : /^Dead model: fake-a\/model cannot go on: .*Add credits or a subscription/,
        scenario,
      );
    }
    if (scenario === "tui-esc") {
      assert.equal(pauses.length, 1, "it paused");
      assert.ok(
        stops.some((e) => e.data?.text?.endsWith("Esc stops waiting. Stopped by the person.")),
        "Esc ends the pause and stops the run",
      );
      assert.ok(
        requests.every((e) => e.at < pauses[0].data!.until!),
        "no request after Esc: the run did not wait out the reset",
      );
      assert.doesNotMatch(result.stdout, /PI_FALLBACK_OK/);
    }
    if (scenario === "sigterm-pause") {
      const { stoppedAt, closedAt } = result as { stoppedAt?: number; closedAt?: number };
      assert.ok(stoppedAt, "the run paused and got SIGTERM");
      assert.ok(
        closedAt! - stoppedAt! < 5000,
        `a paused Pi exits on SIGTERM, not at the reset: ${closedAt! - stoppedAt!} ms`,
      );
      assert.ok(
        stops.some((e) => e.data?.text?.endsWith("Stopped because Pi got SIGTERM.")),
        "the stop is recorded with its reason",
      );
      assert.ok(
        requests.every((e) => e.at < pauses[0].data!.until!),
        "no request after SIGTERM",
      );
    }
    if (scenario === "judge-stop") {
      const hc = readFileSync(join(dir, "hc.log"), "utf8");
      assert.match(hc, /Unfinished review cannot approve shipping or be replaced by parent self-approval/);
      assert.match(hc, /example-237: Offline review/);
      assert.doesNotMatch(hc, /Do this part yourself/);
    }
    if (["lead-dead", "lead-no-login"].includes(scenario))
      assert.equal(existsSync(join(dir, "hc.log")), false, "the lead tells no one");
    if (scenario === "lead-dead")
      assert.equal(requests.length, 1, "dead is not a limit: no native retries and no other model");
    console.log(`PASS: real Pi ${scenario} (${requests.length} requests, ${switches.length} switches)`);
  }
} catch (error) {
  console.error(`Artifacts: ${tmp}`);
  throw error;
}
rmSync(tmp, { recursive: true, force: true });

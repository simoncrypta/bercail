// What bstack asks Pi and Claude Code: the plan logins that are ready, the
// bridge Pi's settings declare, and Pi's offline catalog. No model is called.
import { Effect, Option } from "effect";
import type { Provider } from "./bstack.ts";
import { BRIDGE, catalog } from "./bstack.ts";
import { Env, Proc, Which } from "./platform/capabilities.ts";

const PI_READY = '.status == "ready"';
// API-key auth and the bridge's dummy key do not count as a subscription.
const CLAUDE_READY = '.loggedIn == true and (.authMethod == "claude.ai" or .authMethod == "oauth_token")';
// It said there is no plan login: a logout, which exits 1, or another method, such as an API key.
const CLAUDE_OUT = `.loggedIn == false or (.loggedIn == true and (.authMethod | type) == "string" and (${CLAUDE_READY} | not))`;
// Settings that are not an object are left to Pi.
const BRIDGE_SETTINGS = 'type != "object" or any(.packages[]?; (.source? // .) == $pin)';

const jq = Effect.fn(function* (args: ReadonlyArray<string>, stdin?: Uint8Array) {
  const found = yield* (yield* Which).find("jq");
  return Option.isSome(found) && (yield* (yield* Proc).run(found.value, ["-e", ...args], { stdin })).exitCode === 0;
});

// COMMAND exits 0 and jq says yes to its answer, which is private: it goes to
// jq on stdin, never into argv or output.
const says = (command: string, args: ReadonlyArray<string>, filter: string) =>
  Effect.gen(function* () {
    const { exitCode, stdout } = yield* (yield* Proc).run(command, args, { stdoutEncoding: "latin1" });
    return exitCode === 0 && (yield* jq([filter], Buffer.from(stdout, "latin1")));
  }).pipe(Effect.orElseSucceed(() => false));

// Whether Claude Code is on a plan login, or undefined when its check broke.
// Only this process loses the overrides.
export const claudeLogin = Effect.gen(function* () {
  const claude = yield* (yield* Which).find("claude");
  const {
    ANTHROPIC_API_KEY: _key,
    ANTHROPIC_BASE_URL: _url,
    ANTHROPIC_AUTH_TOKEN: _token,
    ...env
  } = yield* (yield* Env).vars;
  if (Option.isNone(claude)) {
    return false;
  }
  const args = ["auth", "status", "--json"];
  const { exitCode, stdout } = yield* (yield* Proc).run(claude.value, args, { env, stdoutEncoding: "latin1" });
  const answer = Buffer.from(stdout, "latin1");
  if (exitCode === 0 && (yield* jq([CLAUDE_READY], answer))) {
    return true;
  }
  return exitCode <= 1 && (yield* jq([CLAUDE_OUT], answer)) ? false : undefined;
}).pipe(Effect.orElseSucceed(() => undefined));

// _bstack_pi_claude_ready.
export const claudeReady = Effect.map(claudeLogin, (ready) => ready === true);

// _bstack_pi_connected_ids, one provider. --no-refresh keeps it offline.
export const piReady = (pi: string, provider: Provider) =>
  says(pi, ["auth", "check", "--provider", provider, "--no-refresh", "--json"], PI_READY);

// DIR is Pi's own folder, not the profile deployed by bercail.
export const bridgeDeclared = (dir: string) =>
  jq(["--arg", "pin", BRIDGE, BRIDGE_SETTINGS, `${dir}/settings.json`]).pipe(Effect.orElseSucceed(() => false));

// Pi shares one npm folder between -e packages, separate from `pi install`.
// Its name is the first eight hex digits of sha256("npm-").
export const bridgeCached = (dir: string) => {
  const file = `${dir}/tmp/extensions/npm/f35b2129/node_modules/pi-claude-bridge/package.json`;
  return jq(["--arg", "v", BRIDGE.slice(BRIDGE.lastIndexOf("@") + 1), ".version == $v", file]).pipe(
    Effect.orElseSucceed(() => false),
  );
};

// _bstack_pi_load_models: a signal keeps the rows, as $(...) does. GPT-only
// loads no bridge, and takes no rows from a failed run.
export const listModels = Effect.fn(function* (pi: string, gptOnly: boolean) {
  const args = ["--offline", "-ne", ...(gptOnly ? [] : ["-e", BRIDGE]), "--list-models"];
  return yield* (yield* Proc).run(pi, args, { stdoutEncoding: "latin1", keepOutputOnSignal: true }).pipe(
    Effect.map(({ exitCode, stdout }) =>
      catalog(exitCode, gptOnly && exitCode !== 0 ? "" : stdout.replaceAll("\0", "")),
    ),
    Effect.orElseSucceed(() => catalog(1, "")),
  );
});

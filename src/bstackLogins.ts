// What bstack asks Pi and Claude Code: the plan logins that are ready, the
// bridge Pi's settings declare, and Pi's offline catalog. No model is called.
import { Effect, Option } from "effect";
import type { PiProvider } from "./bstack.ts";
import { BRIDGE, catalog } from "./bstack.ts";
import { Env, Proc, Which } from "./platform/capabilities.ts";
import { ambiguousEnv } from "./platform/env.ts";

const PI_READY = '.status == "ready"';
// API-key auth and the bridge's dummy key do not count as a subscription.
const CLAUDE_READY = '.loggedIn == true and (.authMethod == "claude.ai" or .authMethod == "oauth_token")';
// It said there is no plan login: a logout, which exits 1, or another method, such as an API key.
const CLAUDE_OUT = `.loggedIn == false or (.loggedIn == true and (.authMethod | type) == "string" and (${CLAUDE_READY} | not))`;
// Settings that are not an object are left to Pi.
const BRIDGE_SETTINGS = 'type != "object" or any(.packages[]?; (.source? // .) == $pin)';

const findJq = Effect.gen(function* () {
  return Option.getOrUndefined(yield* (yield* Which).find("jq"));
});
const jq = Effect.fn(function* (args: ReadonlyArray<string>, stdin?: Uint8Array, path?: string) {
  const command = path ?? (yield* findJq);
  return command !== undefined && (yield* (yield* Proc).run(command, ["-e", ...args], { stdin })).exitCode === 0;
});

// Doctor needs only a yes, and won't ask without jq or with a lossy
// environment. Status warns but asks anyway. Routines distinguish a broken
// check from a logout. Only the status process loses the overrides.
const checkClaude = Effect.fn(function* (caller: "doctor" | "login") {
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
  let path;
  if (caller === "doctor") {
    path = yield* findJq;
    if (path === undefined || ambiguousEnv(env)) {
      return false;
    }
  }
  const args = ["auth", "status", "--json"];
  const { exitCode, stdout } = yield* (yield* Proc).run(claude.value, args, { env, stdoutEncoding: "latin1" });
  const answer = Buffer.from(stdout, "latin1");
  const ready = exitCode === 0 && (yield* jq([CLAUDE_READY], answer, path));
  if (ready || caller === "doctor") {
    return ready;
  }
  return exitCode <= 1 && (yield* jq([CLAUDE_OUT], answer)) ? false : undefined;
});

export const claudeLogin = checkClaude("login").pipe(Effect.orElseSucceed(() => undefined));
export const claudeReady = checkClaude("doctor").pipe(
  Effect.map((ready) => ready === true),
  Effect.orElseSucceed(() => false),
);

// --no-refresh keeps it offline. The private answer goes to jq on stdin.
export const piReady = (pi: string, provider: PiProvider, jqPath?: string) =>
  Effect.gen(function* () {
    const args = ["auth", "check", "--provider", provider, "--no-refresh", "--json"];
    const { exitCode, stdout } = yield* (yield* Proc).run(pi, args, { stdoutEncoding: "latin1" });
    return exitCode === 0 && (yield* jq([PI_READY], Buffer.from(stdout, "latin1"), jqPath));
  }).pipe(Effect.orElseSucceed(() => false));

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

// bercail's environment: whole, for a child given a filtered copy of it, or
// one variable at a time through Config.
import { Config, Effect, Layer, Option } from "effect";
import { Env } from "./capabilities.ts";

// Read when asked, not when the Layer is built: a test may change it between runs.
export const EnvLive = Layer.succeed(
  Env,
  Env.of({
    // Object.entries can omit a POSIX name that Node could not decode.
    namesIntact: Effect.sync(() => Object.getOwnPropertyNames(process.env).every((name) => !name.includes("\uFFFD"))),
    vars: Effect.sync(() =>
      Object.fromEntries(
        Object.entries(process.env).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]])),
      ),
    ),
  }),
);

// A lossy profile path could select someone else's login; the spawner also drops an own __proto__.
export const ambiguousEnv = (env: Readonly<Record<string, string>>) =>
  Object.entries(env).some(([key, value]) => key === "__proto__" || key.includes("\uFFFD") || value.includes("\uFFFD"));

// One variable. Empty is unset, as the old `process.env.X || fallback` read it.
export const variable = (name: string): Effect.Effect<string | undefined> =>
  Config.option(Config.String(name)).pipe(Effect.map(Option.getOrUndefined), Effect.orDie);

// The ten seconds land gives a backend probe and bd list before it stops them,
// or BERCAIL_TEST_BOUND_MS (1 to 9999 ms): a test that waits them out sets it shorter.
export const boundMs = variable("BERCAIL_TEST_BOUND_MS").pipe(
  Effect.map((ms) => (ms !== undefined && /^[1-9][0-9]{0,3}$/.test(ms) ? Number(ms) : 10_000)),
);

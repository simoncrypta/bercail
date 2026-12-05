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

// One variable. Empty is unset, as the old `process.env.X || fallback` read it.
export const variable = (name: string): Effect.Effect<string | undefined> =>
  Config.option(Config.String(name)).pipe(Effect.map(Option.getOrUndefined), Effect.orDie);

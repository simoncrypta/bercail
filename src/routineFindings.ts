import { createHash } from "node:crypto";
import { Effect, Schema } from "effect";
import { byBytes, compact, isJsonObject, jsonOf } from "./json.ts";

const nightOffer = Schema.is(Schema.Struct({ ids: Schema.NonEmptyArray(Schema.String), working: Schema.Boolean }));

// The runner has already bounded the query to 64 KB. Check the entire batch
// before returning anything: a partial set would forget previously sent keys.
export const routineFindings = (text: string, run?: string) =>
  Effect.gen(function* () {
    const rows = [];
    const keys = new Set<string>();
    let duplicate: string | undefined;
    for (const [index, line] of text.split("\n").entries()) {
      if (!/\P{White_Space}/u.test(line)) {
        continue;
      }
      const n = index + 1;
      const value = yield* jsonOf(line);
      if (!isJsonObject(value)) {
        return yield* Effect.fail(`line ${n} is not a JSON object`);
      }
      const { key, title } = value;
      if (typeof key !== "string" || key === "") {
        return yield* Effect.fail(`line ${n} has no key`);
      }
      if (typeof title !== "string") {
        return yield* Effect.fail(`line ${n} has no title`);
      }
      const field = (name: string) => {
        const v = value[name] ?? null;
        return v === null || typeof v === "string"
          ? Effect.succeed(v)
          : Effect.fail(`line ${n}: ${name} must be a string`);
      };
      const row = {
        key,
        title,
        detail: yield* field("detail"),
        repo: yield* field("repo"),
        issue: yield* field("issue"),
      };
      if (run === "night") {
        if (!nightOffer(value.offer)) {
          return yield* Effect.fail(`line ${n} has no valid night offer`);
        }
        rows.push({ ...row, offer: value.offer });
      } else {
        // Existing state.json hashes cover jq -cS output including its final LF.
        const hash = createHash("sha256")
          .update(`${compact(row, true)}\n`)
          .digest("hex");
        // Scale and plan context travels with the comparison, but never wakes Shep.
        if (run === "models" && typeof value.context === "string") {
          row.detail = `${row.detail ?? ""}\n           ${value.context}`;
        }
        rows.push({ ...row, hash });
      }
      // jq group_by reports the first repeated key in byte order, not query order.
      if (keys.has(key) && (duplicate === undefined || byBytes(key, duplicate) < 0)) {
        duplicate = key;
      }
      keys.add(key);
    }
    if (duplicate !== undefined) {
      const titles = rows.flatMap((row) => (row.key === duplicate ? [row.title] : []));
      const message = `key ${duplicate} is there twice: ${titles.join(", ")}`;
      return yield* Effect.fail(message.split("\n")[0] ?? message);
    }
    return rows;
  });

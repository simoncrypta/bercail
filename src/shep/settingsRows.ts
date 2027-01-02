import { createHash } from "node:crypto";
import { Effect, Option } from "effect";
import { freeModel } from "../../bstack/pi/extensions/model-pin.ts";
import { profiles, providers, releases } from "../bstack.ts";
import { UserConfig } from "../platform/config.ts";
import { get } from "../platform/toml.ts";
import { savedRules } from "./store.ts";

const roles = [...profiles, "builder", "builder_small", "judge", "web_reader"] as const;
// Read the saved choices, not Pi's current catalog or login state.
const modelSpec = (spec: string) =>
  providers(spec).some((provider) => releases(spec, provider).length > 0) ||
  (/^[\w-]+\/\w[\w./:+-]*$/.test(spec) && !freeModel(spec));

export const settingsRows = Effect.gen(function* () {
  const lines = yield* savedRules.pipe(Effect.orElseSucceed(() => null));
  const rules =
    lines?.map((line, i) => {
      const value = `${i + 1}. ${line.slice(2)}`;
      return { id: `rule.${i + 1}.${createHash("sha256").update(value).digest("hex")}`, value };
    }) ?? null;
  const user = yield* UserConfig;
  const rows = Option.getOrElse(user.records, () => []);
  if (user.unreadable || (Option.isSome(user.records) && !user.utf8) || rows.some((row) => "error" in row)) {
    return { layout: null, models: null, rules };
  }
  const layout = (["auto_review", "focus_follows_mouse"] as const).map((key) => ({
    id: `layout.${key}`,
    value: get(rows, ["layout"], key) ? (user.config.layout?.[key] ?? null) : key === "auto_review",
  }));
  const models = roles.map((role) => {
    const id = `models.${role}`;
    if (!get(rows, ["models"], role)) {
      return { id, value: [] };
    }
    const specs = user.config.models?.[role];
    return { id, value: specs?.length && specs.every(modelSpec) ? specs : null };
  });
  return { layout, models, rules };
});

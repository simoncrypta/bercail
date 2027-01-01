// Bstack's automatic model picks, the parts that run no process: what
// Pi's offline catalog lists, each family's plain releases, and the variant
// [bstack] effort asks for. Deployment and doctor order the releases with sort -V.

import deps from "../lib/deps.json" with { type: "json" };

// Use the exact version in lib/deps.json, not the newest installed bridge.
export const BRIDGE = deps
  .filter((dep) => dep.name === "pi-claude-bridge")
  .map((dep) => `${dep.source}@${dep.known}`)
  .join("");

export const modelId = (model: string) =>
  model.split("#", 1)[0].replace(/:(?:off|minimal|low|medium|high|xhigh|max)$/, "");

// Thinking levels, lowest first.
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

// pi --offline -ne -e BRIDGE --list-models, from its status and its stdout less
// NULs, as $(...) reads it, kept as the doctor asks of it. The bridge is
// there when the run succeeded and lists a row whose first field, after
// spaces and tabs only, is claude-bridge. Read rows whatever the status: past the first
// line, each of five or more fields split on spaces and tabs, as
// provider/model and whether it thinks.
export const catalog = (exitCode: number, stdout: string) => ({
  complete: exitCode === 0,
  bridge: exitCode === 0 && /(?:^|\n)[ \t]*claude-bridge(?:[ \t\n]|$)/.test(stdout),
  rows: stdout
    .split("\n")
    .slice(1)
    .flatMap((line) => {
      const fields = line.split(/[ \t]+/).filter(Boolean);
      return fields.length >= 5 ? [{ id: `${fields[0]}/${fields[1]}`, thinks: fields[4] === "yes" }] : [];
    }),
});
export type Catalog = ReturnType<typeof catalog>;

// Desk and Shep launchers share the lead's extensions, not its model list.
export const profiles = ["lead", "autopilot", "shep", "discuss", "background"] as const;
export const modelList = (models: string, role: string) =>
  new RegExp(`^list_${role}=(.+)$`, "m").exec(models)?.[1].split(" ");

export const modelsText = (
  rows: Catalog["rows"],
  pins: Record<"claude" | "fable" | "gpt" | "opencode" | "sonnet" | "glm", string> & {
    lists: Record<string, Array<string>>;
  },
) => {
  const { lists } = pins;
  // A blocked review takes this exact release, not the quota chain's newest GLM.
  const blocked = "opencode-go/glm-5.3";
  return [
    `claude=${pins.claude}`,
    `fable=${pins.fable}`,
    `gpt=${pins.gpt}`,
    `opencode=${pins.opencode}`,
    ...(rows.some(({ id }) => id === blocked) ? [`blocked_review=${blocked}`] : []),
    `sonnet=${pins.sonnet}`,
    `glm=${pins.glm}`,
    ...profiles.flatMap((role) => (lists[role] ? [`list_${role}=${lists[role].join(" ")}`] : [])),
  ].join("\n");
};

// The Pi providers behind a family, in login order.
export type Provider = "claude-bridge" | "openai" | "openai-codex";
export type PiProvider = Provider | "opencode-go";
export const providers = (family: string): ReadonlyArray<Provider> =>
  ["gpt", "astra", "sol", "terra", "luna"].includes(family) ? ["openai", "openai-codex"] : ["claude-bridge"];

// Plain releases from one provider, in the order bstack
// tries them: GPT's astra, then sol, then a plain release.
export const releases = (family: string, provider: string) => {
  switch (family) {
    case "gpt":
      return ["-astra", "-sol", ""].map((tail) => new RegExp(`^${provider}/gpt-[0-9][0-9.]*${tail}$`));
    case "astra":
    case "sol":
    case "terra":
    case "luna":
      return [new RegExp(`^${provider}/gpt-[0-9][0-9.]*-${family}$`)];
    case "deepseek-flash":
    case "deepseek":
      return [/^opencode-go\/deepseek-v[0-9]+(?:\.[0-9]+)*-flash$/];
    case "kimi":
      return [/^opencode-go\/kimi-k[0-9][0-9.]*-pro$/];
    case "glm":
      return [/^opencode-go\/glm-[0-9][0-9.]*$/];
    default:
      if (!["claude", "opus", "sonnet", "fable", "haiku"].includes(family)) {
        return [];
      }
      return [new RegExp(`^claude-bridge/claude-${family === "claude" ? "opus" : family}-[0-9]+(-[0-9]{1,2})?$`)];
  }
};

// Pins for a catalog that lists no release of a family.
export const NAMED: Readonly<Record<string, string>> = {
  claude: "claude-bridge/claude-opus-5-5",
  opus: "claude-bridge/claude-opus-5-5",
  sonnet: "claude-bridge/claude-sonnet-5-5",
  fable: "claude-bridge/claude-fable-5-2",
  gpt: "openai/gpt-6.3-astra",
  astra: "openai/gpt-6.3-astra",
  sol: "openai/gpt-6.2-sol",
  deepseek: "opencode-go/deepseek-v4.1-flash",
  glm: "opencode-go/glm-5.4",
};

// Per provider the first matching pattern wins, then its numerically highest
// id. Status and Shep use numeric collation, not deployment's sort -V.
export const newestListed = (rows: Catalog["rows"], family: string, from: ReadonlyArray<PiProvider>) => {
  const collator = new Intl.Collator("en", { numeric: true });
  for (const provider of from) {
    for (const re of releases(family, provider)) {
      const ids = rows.map((row) => row.id).filter((id) => re.test(id));
      const last = ids.toSorted(collator.compare).at(-1);
      if (last !== undefined) {
        return last;
      }
    }
  }
  return undefined;
};

export const newest = (rows: Catalog["rows"], family: string) =>
  newestListed(rows, family, providers(family)) ?? NAMED[family] ?? "";

// The family [shep] model names, Opus by default, or undefined for an exact pin.
export const shepFamily = (setting: string) =>
  /^(claude|opus|sonnet|fable|gpt|astra|sol)(?:[:#]|$)/.exec(setting || "opus")?.[1];
export const shepModel = (setting: string, rows: Catalog["rows"]) => {
  const family = shepFamily(setting);
  return family === undefined
    ? setting
    : `${newest(rows, family)}${setting.slice(family.length).replace("#", ":") || ":high"}`;
};

// The highest level up to EFFORT that MODEL offers. Bash's $(...)
// joins awk's line for each of its rows, so a row that does not think, before
// one that does, hides low.
export const variant = (rows: Catalog["rows"], model: string, effort: string) => {
  const lines = rows.filter((row) => row.id === model).map((row) => (row.thinks ? EFFORTS.join(",") : ""));
  return bestEffort(lines.join("\n").replace(/\n+$/, ""), effort);
};

export const bestEffort = (offered: string, effort: string) => {
  let best = "";
  for (const level of effort === "none" ? [] : EFFORTS) {
    best = `,${offered},`.includes(`,${level},`) ? level : best;
    if (level === effort) {
      break;
    }
  }
  return best;
};

// Whether Pi lists MODEL, as grep -qxF matches any whole id in the catalog's bytes.
// Don't guess lost bytes or interpret a model as grep options.
export const known = (rows: Catalog["rows"], model: string, lossy: boolean) => {
  if (rows.length === 0) {
    return true;
  }
  const id = modelId(model);
  if (lossy || id.startsWith("-")) {
    return undefined;
  }
  const patterns = new Set(id.split("\n").map((line) => Buffer.from(line).toString("latin1")));
  return rows.some((row) => patterns.has(row.id));
};

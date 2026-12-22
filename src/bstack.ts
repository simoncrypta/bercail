// lib/bstack.sh's automatic model picks, the parts that run no process: what
// Pi's offline catalog lists, each family's plain releases, and the variant
// [bstack] effort asks for. sort -V orders the releases where the caller runs it.

export const DEFAULT_SHEP_MODEL = "claude-bridge/claude-opus-5-5:high";

export const modelId = (model: string) =>
  model.split("#", 1)[0].replace(/:(?:off|minimal|low|medium|high|xhigh|max)$/, "");

// _bstack_variant's levels, lowest first.
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

// pi --offline -e BRIDGE --list-models, from its status and its stdout less
// NULs, as $(...) reads it, kept as the doctor asks of it. The bridge is
// there when the run succeeded and _bstack_pi_bridge_present's awk finds a
// row whose first field, after spaces and tabs only, is claude-bridge. The
// rows are _bstack_pi_load_models's, read whatever the status: past the first
// line, each of five or more fields split on spaces and tabs, as
// provider/model and whether it thinks.
export const catalog = (exitCode: number, stdout: string) => ({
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

// _bstack_pi_pick_model's plain releases from one provider, in the order it
// tries them: GPT's astra, then sol, then a plain release.
export const releases = (family: string, provider: string) =>
  family === "gpt"
    ? ["-astra", "-sol", ""].map((tail) => new RegExp(`^${provider}/gpt-[0-9][0-9.]*${tail}$`))
    : [new RegExp(`^claude-bridge/claude-${family === "claude" ? "opus" : "fable"}-[0-9]+(-[0-9]{1,2})?$`)];

// _bstack_variant: the highest level up to EFFORT that MODEL offers. $(...)
// joins awk's line for each of its rows, so a row that does not think, before
// one that does, hides low.
export const variant = (rows: Catalog["rows"], model: string, effort: string) => {
  const lines = rows.filter((row) => row.id === model).map((row) => (row.thinks ? EFFORTS.join(",") : ""));
  const offered = `,${lines.join("\n").replace(/\n+$/, "")},`;
  let best = "";
  for (const level of effort === "none" ? [] : EFFORTS) {
    best = offered.includes(`,${level},`) ? level : best;
    if (level === effort) {
      break;
    }
  }
  return best;
};

// _bstack_pi_known: grep -qxF matches any whole id in the catalog's bytes.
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

// A bercail role starts on its exact --model pin, never Pi's fallback or a
// model with "free" in its name. Loaded by fallback.ts on every bstack Pi.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const efforts = /[#:](?:off|minimal|low|medium|high|xhigh|max)$/;

// Unlike pi-log.sh's cut, the TypeScript readers strip only a final #word.
export const modelPins = (models: string) => models.replaceAll(/#\w+$/gm, "").trimEnd();

// The pair deploy writes last, on one login. The caller has stripped the efforts.
export function gptPair(pins: string) {
  const [, astra, , sol] =
    /^gpt_only=true\ngpt=((openai|openai-codex)\/gpt-[\d.]+-astra)\njudge=(\2\/gpt-[\d.]+-sol)$/.exec(pins) ?? [];
  return astra && sol ? { astra, sol } : undefined;
}

// Pi options that take even a dash-prefixed value. The compiled CLI imports
// this file without Pi, and Pi's parseArgs treats --model= as an unknown flag.
const takesValue = new Set(
  `--provider --thinking --api-key --system-prompt --append-system-prompt --session --session-id --fork --export
   --session-dir --name -n --models --tools -t --exclude-tools -xt --extension -e --skill --prompt-template --theme
   --agent-dir`.split(/\s+/),
);

// The exact provider/id Pi was asked to launch, without its thinking suffix.
// Reading argv rather than Pi's resolved model catches a fuzzy match and a
// provider-replacing extension that selects another model during startup.
export function requestedModel(argv: readonly string[]): string | undefined {
  let model: string | undefined;
  for (let i = 0; i < argv.length && argv[i] !== "--"; i++) {
    const arg = argv[i]!;
    if (takesValue.has(arg)) i++;
    else if (arg === "--model") model = argv[++i];
    else if (arg.startsWith("--model=")) model = arg.slice("--model=".length);
  }
  return model?.replace(efforts, "");
}

export default function (pi: ExtensionAPI) {
  const role = process.env.BERCAIL_ROLE || "lead";
  const pin = requestedModel(process.argv);
  let refused: string | undefined;
  const active = (ctx: ExtensionContext) => (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "no model");
  const free = (ctx: ExtensionContext) => /free/i.test(`${ctx.model?.id ?? ""} ${ctx.model?.name ?? ""}`);
  const refuse = (ctx: ExtensionContext, reason: string) => {
    if (!refused) {
      refused = `bercail ${role}: refusing to run: ${reason}. Name an exact provider/id from pi --offline --list-models, and check the loaded Pi extensions.`;
      console.error(refused);
      process.exitCode = 1;
    }
    // Shutdown is deferred in the TUI and ignored in print mode; the turn hook
    // below keeps the prompt from reaching the provider in either mode.
    ctx.abort();
    ctx.shutdown();
  };
  const checkLaunch = (ctx: ExtensionContext) => {
    if (free(ctx)) return refuse(ctx, `${active(ctx)} is a free model`);
    if (!pin) return;
    if (active(ctx) !== pin) return refuse(ctx, `--model ${pin} selected ${active(ctx)} instead`);
    const slash = pin.indexOf("/");
    const listed = ctx.modelRegistry.find(pin.slice(0, slash), pin.slice(slash + 1));
    // Pi warns but continues with a custom model when the id is not listed.
    if (!listed || `${listed.provider}/${listed.id}` !== pin)
      return refuse(ctx, `Pi has no model ${pin}; --model must name a row in pi --list-models`);
  };
  // This hook runs after every session_start handler. OpenCode Console hides
  // other providers and selects its own model there, so an earlier check would
  // accept the substituted model. /new, /resume and /fork land here too, each
  // back on the pin; only /reload keeps a model the person chose.
  pi.on("resources_discover", (event, ctx) => {
    if (event.reason === "startup") checkLaunch(ctx);
  });
  pi.on("before_agent_start", (_event, ctx) => {
    if (refused) ctx.abort();
    else if (free(ctx)) refuse(ctx, `${active(ctx)} is a free model`);
  });
  // A summary sends the transcript without before_agent_start. fallback.ts
  // already covers Shep and Discuss.
  if (role !== "shep" && role !== "discuss") {
    pi.on("session_before_compact", (_event, ctx) => (free(ctx) ? { cancel: true } : undefined));
    pi.on("session_before_tree", ({ preparation }, ctx) => {
      if (preparation?.userWantsSummary && free(ctx)) return { cancel: true };
    });
  }
}

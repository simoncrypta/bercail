// Which judge may review a lead's work, for bercail sibling, which starts it,
// and the models routine, which compares its model: no model judges its own work.
import { Option, Schema } from "effect";
import { modelFamily as lineOf } from "../bstack/pi/extensions/model-pin.ts";
import { modelId } from "./bstack.ts";
import { at } from "./json.ts";

// A role's argv in roles.json: its program, then its words.
export const Argv = Schema.NonEmptyArray(Schema.String);

// The judges bercail update writes for a judge on a model that did the work, in
// the order one is taken: Sol, then Claude where Claude is allowed.
const STAND_INS = ["bstack-judge-sol", "bstack-judge-claude"];

export const pinOf = (argv: ReadonlyArray<string>) => {
  const index = argv.indexOf("--model");
  return index < 0 ? "" : modelId(argv[index + 1] ?? "");
};

// Astra on openai and on openai-codex, at any effort, is one model.
export const modelOf = (pin: string) => pin.slice(pin.lastIndexOf("/") + 1).split(":", 1)[0] ?? "";

// Without a judge list, work by a GPT model goes to Sol alone.
export const isGpt = (model: string) => model.startsWith("gpt-");
export const solRole = (roles: unknown) => (at(roles, "bstack-judge-sol") ? "bstack-judge-sol" : "bstack-judge");

// The argv that starts for ROLE, whose own is ARGV, on work by AUTHORS: its own,
// a stand-in's, or why none may.
export const eligible = (
  roles: unknown,
  role: string,
  argv: ReadonlyArray<string>,
  authors: ReadonlySet<string>,
  solOnly: boolean,
): { readonly argv: ReadonlyArray<string> } | { readonly refused: string } => {
  const isJudge = argv.includes("BERCAIL_ROLE=judge");
  const lines = new Set([...authors].map(lineOf));
  const pin = pinOf(argv);
  const own = modelOf(pin);
  const list = argv.find((word) => word.startsWith("BERCAIL_MODEL_LIST="));
  if (isJudge && list) {
    // Pass only independent models to Pi, including for quota switches and restores.
    const pins = list.slice("BERCAIL_MODEL_LIST=".length).split(" ");
    const allowed = pins.filter((name) => !lines.has(lineOf(name)));
    if (!allowed[0] || !pin) {
      return { refused: "no independent judge in [models] judge; review blocked until a non-author is available" };
    }
    const filtered = argv.with(argv.indexOf(list), `BERCAIL_MODEL_LIST=${allowed.join(" ")}`);
    return { argv: filtered.with(argv.indexOf("--model") + 1, allowed[0]) };
  }
  if (solOnly) {
    if (!isJudge || !/^openai(?:-codex)?\/gpt-\d+(?:\.\d+)*-sol$/.test(pin)) {
      return {
        refused: "GPT leads require an OpenAI Sol judge; check /login and run bercail reconfigure; review blocked",
      };
    }
    return lines.has(lineOf(own))
      ? { refused: `${role} runs on ${own}, which worked on this change in this or another version; review blocked` }
      : { argv };
  }
  if (!isJudge || !lines.has(lineOf(own))) {
    return { argv };
  }
  const standIn = STAND_INS.flatMap((name) => {
    const other = Schema.decodeUnknownOption(Argv)(at(roles, name));
    if (Option.isNone(other)) {
      return [];
    }
    // One with no --model would run Pi's default model, which can be one of them.
    const model = modelOf(pinOf(other.value));
    return model && !lines.has(lineOf(model)) ? [other.value] : [];
  })[0];
  return standIn
    ? { argv: standIn }
    : {
        refused: `${role} runs on ${own}, which worked on this change in this or another version, and no judge on another model is set up; report review blocked`,
      };
};

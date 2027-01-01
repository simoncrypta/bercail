// Shep's chat only. The renderers work from the same messages on delivery and on resume.
import type { ExtensionAPI, MessageRenderer, Theme } from "@earendil-works/pi-coding-agent";
import { Box, type Component, Spacer, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { TYPE } from "./inbox.ts";

const WARNING = "bercail guard warning: ";

const clean = (text: string) => text.replace(/\p{Cc}+/gu, " ").trim();
// Strip truncateToWidth's resets so they don't end the row background.
const cut = (text: string, width: number) => truncateToWidth(text, width, "…").replaceAll("\x1b[0m", "");
const row = (render: (width: number) => string[]): Component => ({ render, invalidate() {} });

function box(padding: number, background: (text: string) => string, children: Component[]): Box {
  const made = new Box(padding, 0, background);
  for (const child of children) made.addChild(child);
  return made;
}

const start = (text: string, rows: number, paint: (text: string) => string) =>
  row((width) => {
    const lines = wrapTextWithAnsi(clean(text), width);
    const kept = lines.length > rows ? [...lines.slice(0, rows - 1), cut(`${lines[rows - 1]} …`, width)] : lines;
    return kept.map(paint);
  });

// What the person did on a card, from decisionLine's words in inbox.ts.
const PICKS: [RegExp, string][] = [
  [/^The person picked (".*") (?:in the \w+ picker$|on the panel for a guard card\..*)/, "You picked $1"],
  [/^The person said OK to the default (".*") in the \w+ picker:.*/, "You said OK to the default $1"],
  [/^The person reversed the default (".*") in the \w+ picker, (.*): undo what .*/, "You reversed $1 $2"],
  [/^Nobody picked .*? your recommendation (".*") \(default after timeout.*/, "Nobody picked: defaulted to $1"],
  [/^The person closed (Discuss|the card)(?: on it)? after it defaulted .*/, "You closed $1 after the default"],
  [/^The person (closed (?:Discuss|the card) (?:without \w+|after reversing the default)).*/, "You $1"],
];

// Read inbox.ts's existing lines, not new session metadata. Put outcomes before long titles.
function foldEvent(line: string): [what: string, which: string] {
  const end = Math.max(line.lastIndexOf(" [event "), line.lastIndexOf(" [local notice "));
  const text = line.slice(2, end < 0 ? undefined : end);
  if (/^(?:The person |Nobody picked |Ask again)/.test(text)) {
    // Free text isn't escaped. Don't guess when a choice or prompt quotes another card.
    const [said, card, extra] = text.split(/ (?:for|on) Q\d+@\d+ "/);
    const title = card?.split('" (topic ');
    if (!said || extra !== undefined || title?.length !== 2) return ["Decision · ctrl+o for details", ""];
    const pick = PICKS.find(([words]) => words.test(said));
    return [pick ? said.replace(...pick) : said, title[0]!];
  }
  let m =
    /^(?:(.*?)\.? )?(Desk|Background Shep) (\S+)(?: \((.*?)\))? (?:is )?(finished|blocked|had its turn cut mid-tool)\.$/.exec(
      text,
    );
  if (m) return [`${m[2]} ${m[5]}`, [m[4], m[1]].filter(Boolean).join(" · ") || m[3]!];
  m = /^Reconstructed notice: .* desk status (\S+) observed/.exec(text);
  if (m) {
    const facts = /\bissue ([^,)]+)(?:, checkout (?:.*\/)?([^/)]+))?/.exec(line.slice(end));
    return [`Desk maybe ${m[1]} (from a gap)`, facts ? [facts[2], facts[1]].filter(Boolean).join(" · ") : ""];
  }
  m = /^The (root command )?(.*?)(?:, for \S+,| you handed off) (.*)\. Tell the person/.exec(text);
  if (m) {
    const kind = m[1] ? "Root" : "Guard";
    const ran = /^ran .*?, exit (-?\d+)/.exec(m[3]!);
    const how = m[1] ? "after approval" : m[3]!.startsWith("ran by") ? "by default" : "on your Allow";
    if (ran) return [`${kind} exit ${ran[1]} ${how}`, m[2]!];
    const said = m[3]!
      .replace(/^defaulted to Allow at its deadline, as nobody answered, then /, "after default: ")
      .replace(/^defaulted to Allow at its deadline, but .*/, "default expired; nothing ran")
      .replace(/(: check what|; ask again|\. Do not ask again|; its output is in).*/, "");
    return [`${kind}: ${said.replace("the person", "you")}`, m[2]!];
  }
  m =
    /^(\S+) landed(?: on|: merged \S+ into) ([^\s,]+).*? \(branch (\S+)\)\.(?:.* Not done after it landed: (.*?)\. Handle)?/.exec(
      text,
    );
  if (m) return [m[4] ? `Landed with a warning: ${m[4]}` : `Landed on ${m[2]}`, `${m[3]} · ${m[1]}`];
  m =
    /^(\S+)'s land card \S+ \(branch (\S+) in .+?\) stopped(?: before landing:)? (.*?)\. The (?:job stays|merge may)/.exec(
      text,
    );
  if (m) return [`Landing stopped: ${m[3]}`, `${m[2]} · ${m[1]}`];
  m = /^Routine (\S+) (.*?); see bercail /.exec(text);
  if (m) return [`Routine ${m[2]!.replace(/^(failed .*?) in a row and is paused$/, "paused: $1")}`, m[1]!];
  m = /^(\S+) at \S+ in (.+) landed on (\S+)\. (CI failed|CI passed|No CI result)/.exec(text);
  if (m) return [`${m[4]}, landed on ${m[3]}`, `${m[1]} in ${m[2]}`];
  m = /^A request (about routine \S+) from .*?: (".*")\. Do only/.exec(text);
  if (m) return [`Your request ${m[1]}`, m[2]!];
  m = /^(\S+) at \S+ in (.+) is (ready to land: .*?|already on \S+?)(?:\. |\.$|: only delete)/.exec(text);
  if (m) return [m[3]!.replace(/^./, (c) => c.toUpperCase()), `${m[1]} in ${m[2]}`];
  m = /^.*? on (\S+) at \S+ in (.+), but (.*?) has moved on to /.exec(text);
  if (m) return [`${m[3] === "the branch" ? "Branch" : m[3]} moved`, `${m[1]} in ${m[2]}`];
  return [text.replace(/ (?:Do not land it|Its jobs not on).*/, ""), ""];
}

const event: MessageRenderer = ({ content }, { expanded, outputPad }, theme) => {
  if (expanded || typeof content !== "string") return undefined;
  const folded = (content.match(/^- [^\n]*/gm) ?? []).map(foldEvent);
  if (!folded.length) folded.push([content.replace(/\. Run again what the old guard.*/, "."), ""]);
  const rows = folded.map(([what, which]) => {
    const subject = which ? ` · ${clean(which)}` : "";
    return row((width) => {
      const reserve = Math.min(visibleWidth(subject), Math.floor(width * 0.3));
      const label = cut(clean(what), width - reserve);
      const title = cut(subject, width - visibleWidth(label));
      return [theme.fg("customMessageLabel", label) + theme.fg("customMessageText", title)];
    });
  });
  return box(outputPad, (text) => theme.bg("customMessageBg", text), rows);
};

function commandRow(command: unknown, theme: Theme): Component {
  const lines = (typeof command === "string" ? command : "").split("\n").filter((line) => line.trim());
  const first = lines[0] ?? "…";
  const more = lines.length > 1 ? ` +${lines.length - 1} ${lines.length === 2 ? "line" : "lines"}` : "";
  return row((width) => [
    theme.fg("toolTitle", theme.bold(cut(`$ ${clean(first)}`, Math.max(1, width - visibleWidth(more))))) +
      theme.fg("muted", cut(more, width - 1)),
  ]);
}

export default function (pi: ExtensionAPI) {
  // Not bercail-questions: the person typed the command it answers.
  for (const type of [TYPE, "bercail-guard", "bercail-fallback"]) pi.registerMessageRenderer(type, event);

  // Only how bash is drawn: registering the tool again would take over how it runs too.
  pi.registerToolRenderer((name, next) => {
    const shell = next();
    if (name !== "bash" || !shell?.renderCall || !shell.renderResult) return shell;
    const { renderCall, renderResult } = shell;
    type Context = Parameters<typeof renderCall>[2];
    const frame = (theme: Theme, { isPartial, isError, outputPad }: Context, children: Component[]) => {
      const color = isPartial ? "toolPendingBg" : isError ? "toolErrorBg" : "toolSuccessBg";
      return box(outputPad, (text) => theme.bg(color, text), children);
    };
    // Pi's own drawing runs folded too: it starts and stops the call's clock.
    return {
      // Pi's own frame has a blank row above and below, which a one-line call has no use for.
      renderShell: "self",
      renderCall(args, theme, context) {
        const full = renderCall(args, theme, { ...context, lastComponent: undefined });
        const command = (args as { command?: unknown } | undefined)?.command;
        return frame(theme, context, context.expanded ? [new Spacer(1), full] : [commandRow(command, theme)]);
      },
      renderResult(result, options, theme, context) {
        const texts = result.content.map((part) => (part.type === "text" ? part.text : ""));
        // The guard's warnings are a block of their own, so output that quotes one is not taken for it.
        const warnings = texts.length > 1 && texts[0]!.startsWith(WARNING) ? texts[0]!.split("\n") : [];
        const shown = warnings.length && !options.expanded ? { ...result, content: result.content.slice(1) } : result;
        const full = renderResult(shown, options, theme, { ...context, lastComponent: undefined });
        if (options.expanded) return frame(theme, context, [full, new Spacer(1)]);
        if (options.isPartial) return frame(theme, context, []);
        const failed = context.isError;
        // Refusals and handoffs have no duration. Older runs can lack it too, but end in a status.
        const status = /(?:^|\n)Command (?:exited with code|aborted|timed out)[^\n]*$/;
        if (failed && context.durationMs === undefined && !status.test(texts.at(-1) ?? ""))
          return frame(theme, context, [start(texts.join("\n"), 5, (text) => theme.fg("toolOutput", text))]);
        return frame(theme, context, [
          ...warnings.map((text) => start(text, 2, (line) => theme.fg("warning", line))),
          ...(failed ? [full] : []),
        ]);
      },
    };
  });
}

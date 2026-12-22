// `bercail shep pick`: the panel's cards and picks on a plain terminal, for the Herdr phone app
// (docs/shep.md#the-terminal-picker).
import { randomBytes } from "node:crypto";
import { pick, settle } from "./discuss.ts";
import { QuestionStore, tokenOf, type AnswerResult } from "./questions.ts";

const SOURCE = "terminal picker";

// A card as `question-cli.ts panel` gives it.
export interface Card {
  token: string;
  kind: string;
  prompt: string;
  brief: string | null;
  options: string[];
  recommendation: { choice: string; why: string } | null;
  push: { approves: string } | null;
  guard: { expires: string; defaults: boolean } | null;
  createdAt: string;
  deadline: string | null;
  defaulted: { choice: string; at: string } | null;
  reversed: { choice: string | null; at: string } | null;
  target: { repo: string | null; topic: string; worktree: string | null; space: string | null };
  status: string;
  reasons: string[];
  warnings: string[];
  change: { lines: number; stakes: string; files: number; highStakes: string[] } | null;
  description: { title: string; summary: string } | null;
  landing: { step: string | null; detail: string | null } | null;
  refreshing: { since: string } | null;
}

export interface PickerIO {
  /** The person's next line, or null once the terminal closes. */
  read(): Promise<string | null>;
  write(text: string): void;
  width: number;
}

export interface PickerDeps {
  load(): Promise<{ cards: Card[] }>;
  /** Herdr's names of the cards' spaces. */
  names(ids: string[]): Record<string, string | null>;
  state: string;
  /** How often the list reloads while it waits for a key, in ms. */
  every: number;
}

// What the panel offers on a card (bercail-shep's main.js: answerable, confirmable).
const past = (iso: string | null, now: number) => iso !== null && Date.parse(iso) <= now;
const answerable = (c: Card, now: number) => c.status === "fresh" && c.options.length > 0 && !past(c.deadline, now);
const confirmable = (c: Card) => Boolean(c.defaulted) && !c.reversed && c.status === "fresh";
// A pick hard to undo asks once more: a push's approving choice, a review not known to be
// low stakes.
const weighty = (c: Card, choice: string) =>
  c.push?.approves === choice || (c.kind === "review" && c.change?.stakes !== "low");
// What the picker lists: the cards it takes keys on, numbered; the guard cards that count as a
// Deny if nobody answers and the land cards, read-only, since an Allow or a Ship it from a
// terminal could be an agent's keys; and how many guard cards default to Allow.
interface Listed {
  cards: Card[];
  panel: Card[];
  defaults: number;
}
const onPanel = (c: Card) => Boolean(c.guard) || c.kind === "land";
async function listed(deps: PickerDeps): Promise<Listed> {
  const all = (await deps.load()).cards;
  return {
    cards: all.filter((c) => !onPanel(c)),
    panel: all.filter((c) => onPanel(c) && !c.guard?.defaults),
    defaults: all.filter((c) => c.guard?.defaults).length,
  };
}

// Shep's and the desks' words reach the screen as text only: no escape sequence redraws it.
// eslint-disable-next-line no-control-regex
const plain = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, " ");

// Words wrapped to the screen, each line indented.
function wrap(text: string, width: number, indent = ""): string[] {
  const max = Math.max(20, width - indent.length);
  const out: string[] = [];
  for (const para of plain(text).split("\n")) {
    let line = "";
    for (const word of para.split(/ +/)) {
      for (let w = word; w.length;) {
        if (line && (line + " " + w).length > max) {
          out.push(indent + line);
          line = "";
        }
        const room = max - (line ? line.length + 1 : 0);
        const part = w.length > max ? w.slice(0, room) : w;
        line = line ? `${line} ${part}` : part;
        w = w.slice(part.length);
      }
    }
    out.push(indent + line);
  }
  return out;
}

const pad = (n: number) => String(n).padStart(2, "0");
function clock(iso: string, now: number) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "at an unknown time";
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date(now).toDateString()
    ? time
    : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
}
function timeLeft(ms: number) {
  const min = Math.floor(ms / 60000);
  if (min < 1) return "under a minute";
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
}

const REASONS: Record<string, string> = {
  "repo changed": "the repo",
  "head changed": "new commits",
  "branch changed": "the branch",
  "stagedTree changed": "the staged change",
  "base changed": "the base",
  "worktree changed": "the worktree",
};

// Where the card is (its space as Herdr names it, else its folder or topic), what it is,
// and its state and clock, in words.
function title(c: Card, names: Record<string, string | null>) {
  const folder = (c.target.worktree || c.target.repo || "")
    .replace(/\/\.git$/, "")
    .split("/")
    .filter(Boolean)
    .pop();
  const where = (c.target.space && names[c.target.space]) || folder || c.target.topic;
  return [
    where,
    onPanel(c) ? c.kind : null,
    c.change ? `${c.change.lines} ${c.change.lines === 1 ? "line" : "lines"}` : null,
    c.change?.stakes === "high" ? "high-stakes" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function state(c: Card, now: number) {
  const reasons = c.reasons.map((r) => REASONS[r] ?? r).join(", ");
  if (c.landing)
    return `landing: ${c.landing.step ? `${c.landing.step}${c.landing.detail ? `: ${c.landing.detail}` : ""}` : "waiting for its worker"}`;
  if (c.reversed) return `reversed ${c.defaulted!.choice}: Shep undoes it, then the card leaves`;
  if (c.defaulted)
    return c.status === "fresh"
      ? `defaulted to ${c.defaulted.choice}: OK or Reverse it`
      : `defaulted to ${c.defaulted.choice}; ${c.status === "stale" ? `changed since (${reasons}), so no OK or Reverse` : `can't check it now (${reasons || "no answer"})`}`;
  if (c.status === "stale")
    return c.refreshing
      ? `refreshing: you asked again at ${clock(c.refreshing.since, now)}`
      : `stale: changed since Shep asked (${reasons})`;
  if (c.status !== "fresh") return `can't check it now (${reasons || "no answer"})`;
  if (c.deadline) {
    const ms = Date.parse(c.deadline) - now;
    return `open · two-way door: defaults to ${c.recommendation?.choice} ${ms > 0 ? `in ${timeLeft(ms)}` : "at Shep's next check"}`;
  }
  return "open";
}

// A panel card's clock: a guard card's deadline, else when it was asked.
function panelClock(c: Card, now: number) {
  if (!c.guard) return `${state(c, now)} · asked ${clock(c.createdAt, now)}`;
  const ms = Date.parse(c.guard.expires) - now;
  return ms > 0
    ? `counts as a Deny if nobody answers by ${clock(c.guard.expires, now)}, in ${timeLeft(ms)}`
    : `past its deadline at ${clock(c.guard.expires, now)}: it counts as a Deny`;
}

// One card in the list after its lead (its number, or a dash for one the panel answers): its
// title, its question, its state.
function row(c: Card, lead: string, said: string, io: PickerIO, names: Record<string, string | null>) {
  const indent = " ".repeat(lead.length);
  const [first, ...rest] = wrap(title(c, names), io.width, indent);
  return [
    lead + first!.slice(indent.length),
    ...rest,
    ...wrap(c.prompt, io.width, indent),
    ...wrap(said, io.width, indent),
  ];
}

// The card in full, and the keys it takes now.
function detail(c: Card, n: number, io: PickerIO, names: Record<string, string | null>, now: number) {
  const lines = [...wrap(`── ${n}. ${title(c, names)}`, io.width), ...wrap(c.prompt, io.width)];
  if (c.change)
    lines.push(
      ...wrap(
        `${c.change.files} ${c.change.files === 1 ? "file" : "files"}${c.change.highStakes.length ? `, high-stakes: ${c.change.highStakes.join(", ")}` : ""}`,
        io.width,
      ),
    );
  // The desk's words, indented under a label and each one paragraph: at the margin, or after a
  // line break, they could pass for Shep's.
  if (c.description)
    lines.push(
      "",
      "The desk's description:",
      ...wrap(c.description.title.replace(/\s+/g, " "), io.width, "  "),
      ...wrap(c.description.summary.replace(/\s+/g, " "), io.width, "  "),
    );
  if (c.brief) lines.push("", ...wrap(c.brief, io.width));
  if (c.recommendation)
    lines.push("", ...wrap(`Shep recommends ${c.recommendation.choice}: ${c.recommendation.why}`, io.width));
  if (c.push)
    lines.push(
      ...wrap(
        `Only a pick on the panel card approves the push; "${c.push.approves}" here answers it, and Shep's push then goes to a guard card.`,
        io.width,
      ),
    );
  for (const w of c.warnings) lines.push(...wrap(`Warning: ${w}.`, io.width));
  lines.push(...wrap(`${state(c, now)} · asked ${clock(c.createdAt, now)}`, io.width), "");
  if (confirmable(c)) {
    lines.push(`o   OK: keep ${c.defaulted!.choice} as your pick`, "r   Reverse it, with no other choice");
    c.options.forEach((o, i) => o !== c.defaulted!.choice && lines.push(`r${i + 1}  Reverse it to ${o}`));
  } else if (!c.defaulted && answerable(c, now))
    c.options.forEach((o, i) => lines.push(`${i + 1}   ${o}${o === c.recommendation?.choice ? "  ★" : ""}`));
  lines.push("b   Back (Close and Ask again are on the panel)");
  return lines;
}

// The person's key on a card as what it records, or null for none it takes now.
type Act = { op: "pick"; choice: string } | { op: "settle"; outcome: "ok" | "reversed"; choice: string | null };
function act(c: Card, key: string, now: number): Act | null {
  const k = key.trim().toLowerCase();
  if (confirmable(c)) {
    if (k === "o") return { op: "settle", outcome: "ok", choice: null };
    if (k === "r") return { op: "settle", outcome: "reversed", choice: null };
    const i = /^r([1-9]\d*)$/.exec(k)?.[1];
    const choice = i ? c.options[Number(i) - 1] : undefined;
    if (choice !== undefined && choice !== c.defaulted!.choice) return { op: "settle", outcome: "reversed", choice };
  }
  if (/^[1-9]\d*$/.test(k) && !c.defaulted) {
    const choice = c.options[Number(k) - 1];
    if (choice !== undefined && answerable(c, now)) return { op: "pick", choice };
  }
  return null;
}

// What the person records, in words.
const said = (a: Act) =>
  a.op === "pick"
    ? `"${a.choice}"`
    : a.outcome === "ok"
      ? "OK"
      : `Reverse${a.choice === null ? "" : ` to "${a.choice}"`}`;

// The record, by the panel's own functions. An error after the ledger took it (Shep's event
// could not be written) still leaves it recorded: the ledger says which.
async function record(c: Card, a: Act, state: string): Promise<{ recorded: boolean; why: string | null }> {
  const id = `terminal-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  try {
    const r: AnswerResult =
      a.op === "pick"
        ? await pick(state, id, c.token, a.choice, SOURCE)
        : await settle(state, id, c.token, a.outcome, a.choice, SOURCE);
    return { recorded: r.accepted, why: r.accepted ? null : (r.reason ?? null) };
  } catch (error) {
    const q = new QuestionStore(state).snapshot().questions.find((x) => tokenOf(x) === c.token);
    const recorded = q?.answer?.requestId === id || q?.settled?.requestId === id;
    return { recorded, why: (error as Error).message };
  }
}

// The program status (OSC 7501) the terminal shows, and the phone app's Inbox with it: blocked
// on a question while a card takes a key here, else idle. Only the count, no card text.
const APP = "bercail-decisions";
function status(cards: Card[], now: number) {
  const n = cards.filter((c) => confirmable(c) || answerable(c, now)).length;
  const msg = Buffer.from(`${n} Decisions ${n === 1 ? "card waits" : "cards wait"} for you`).toString("base64");
  return n
    ? `\x1b]7501;state=blocked:kind=question:app=${APP}:msg=${msg}\x1b\\`
    : `\x1b]7501;state=idle:app=${APP}\x1b\\`;
}
export const CLEAR_STATUS = "\x1b]7501;state=clear\x1b\\";

// What a reload would change on the list: a card that came, went, or changed its state.
const shape = (v: Listed) =>
  JSON.stringify(
    [...v.cards, ...v.panel].map((c) => [
      c.token,
      c.status,
      c.reasons,
      c.defaulted,
      c.reversed,
      c.landing,
      c.refreshing,
    ]),
  ) + v.defaults;

// The list, then a card, then what the person records on it, until they quit. While it waits
// for a key it reloads every `every` ms to keep its status true, and on the list shows the
// list again when a card came, went or changed. Everything it prints but its status goes
// through plain(): a choice or a reason is Shep's or a desk's text.
export async function terminalPicker(deps: PickerDeps, io: PickerIO): Promise<void> {
  const say = (text: string) => io.write(plain(text));
  // One read at a time: a reload that wins the race leaves the person's line to come.
  let pending: Promise<string | null> | null = null;
  const next = () => (pending ??= io.read().then((line) => ((pending = null), line)));
  let reported = "";
  const report = (cards: Card[]) => {
    const now = status(cards, Date.now());
    if (now !== reported) io.write((reported = now));
  };
  const tick = () => new Promise<undefined>((done) => setTimeout(() => done(undefined), deps.every).unref());
  // The person's line; each reload meanwhile reports the status and goes to `reloaded`.
  const wait = async (reloaded: (view: Listed) => void = () => {}) => {
    let line: string | null | undefined;
    while ((line = await Promise.race([next(), tick()])) === undefined) {
      const now = await listed(deps);
      report(now.cards);
      reloaded(now);
    }
    return line;
  };
  const ask = (prompt: string) => (say(prompt), wait());
  const spaces = (v: Listed) =>
    deps.names([...v.cards, ...v.panel].flatMap((c) => (c.target.space ? [c.target.space] : [])));
  for (;;) {
    let view = await listed(deps);
    let names = spaces(view);
    const list = () => {
      const { cards, panel, defaults } = view;
      const now = Date.now();
      const lines = [
        cards.length
          ? `Decisions: ${cards.length} ${cards.length === 1 ? "card" : "cards"}`
          : `Decisions: ${panel.length || defaults ? "nothing to pick here" : "nothing waits on you"}. Watching for cards.`,
      ];
      if (cards.length) lines.push("", ...cards.flatMap((c, i) => row(c, `${i + 1}. `, state(c, now), io, names)));
      if (panel.length)
        lines.push(
          "",
          "Answered on the panel only:",
          ...panel.flatMap((c) => row(c, "-  ", panelClock(c, now), io, names)),
        );
      if (defaults)
        lines.push(
          "",
          `${defaults} guard ${defaults === 1 ? "card defaults" : "cards default"} to Allow if nobody answers on the panel.`,
        );
      say(lines.join("\n") + "\n\n");
      report(cards);
      say(cards.length ? `Card 1-${cards.length}, Enter refreshes, q quits: ` : "Enter refreshes, q quits: ");
    };
    list();
    const at = await wait((now) => {
      if (shape(now) === shape(view)) return;
      view = now;
      names = spaces(view);
      say("\n");
      list();
    });
    const { cards } = view;
    if (at === null || at.trim().toLowerCase() === "q") return;
    const card = cards[Number(at.trim()) - 1];
    if (!/^[1-9]\d*$/.test(at.trim()) || !card) continue;
    const n = Number(at.trim());
    say("\n" + detail(card, n, io, names, Date.now()).join("\n") + "\n\n");
    let chosen: Act | null = null;
    for (;;) {
      const key = await ask("Your pick: ");
      if (key === null) return;
      if (["b", ""].includes(key.trim().toLowerCase())) break;
      chosen = act(card, key, Date.now());
      if (chosen) break;
      say("That key does nothing on this card.\n");
    }
    if (!chosen) continue;
    if (chosen.op === "settle" || weighty(card, chosen.choice)) {
      const sure = await ask(`Record ${said(chosen)} on card ${n}? y to confirm: `);
      if (sure === null) return;
      if (sure.trim().toLowerCase() !== "y") {
        say("Nothing recorded.\n\n");
        continue;
      }
    }
    const { recorded, why } = await record(card, chosen, deps.state);
    say(
      recorded
        ? `Recorded ${said(chosen)} as the terminal picker${why ? `, but Shep's event failed: ${why}` : ""}.\n\n`
        : `Not recorded: ${why ?? "no reason given"}.\n\n`,
    );
  }
}

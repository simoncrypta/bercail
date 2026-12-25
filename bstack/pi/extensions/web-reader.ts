// The web reader's own half (docs/plans/web-reader.md): a fresh Pi reads the web for one
// question and gives back one short answer. The program that started it searches for it over
// the channel it inherits (process.send), so it never holds the Exa key.
import { truncateHead, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { printable } from "./web-fetch.ts";

const MAX_ANSWER = 6000;

/** What the reader sends its parent. */
export type FromReader =
  | { type: "search"; id: number; query: string; numResults?: number }
  | { type: "answer"; text: string; model: string; pages: number; hosts: string[] }
  | { type: "failed"; why: string };
/** The parent's answer to a search. */
export type ToReader = { id: number; text: string; isError?: boolean };

// What a copied quote may lack or add beside its page: spacing, Markdown's marks and a link's URL.
const mark = /\]\([^()\s]*\)|[\s*_`#>|\\~[\]]/y;
const space = /\s+/y;
const straight: Record<string, string> = { "‘": "'", "’": "'", "“": '"', "”": '"' };

// TEXT with AS in place of each SKIPPED, and where in TEXT each character left stands.
function fold(text: string, skipped: RegExp, as: string) {
  let folded = "";
  const at: number[] = [];
  for (let i = 0; i < text.length;) {
    skipped.lastIndex = i;
    const skip = skipped.exec(text)?.[0].length;
    const left = skip ? as : (straight[text[i]!] ?? text[i]!);
    folded += left;
    if (left) at.push(i);
    i += skip ?? 1;
  }
  return { folded, at };
}

// How far a quote reaches for the space that ends its first and last word. One-line JSON has none.
const REACH = 40;

// QUOTE in BODY's own characters, or nothing when BODY does not hold it. It takes in whole words:
// "You can" out of "You can't", or "is 1" out of "is 1,000", would say what the page does not.
function onPage(quote: string, body: string): string | undefined {
  const find = (skipped: RegExp, as: string) => {
    const wanted = fold(quote.trim(), skipped, as).folded;
    const { folded, at } = fold(body, skipped, as);
    const start = folded.indexOf(wanted);
    return start < 0 ? undefined : { from: at[start]!, to: at[start + wanted.length - 1]! + 1 };
  };
  if (!fold(quote, mark, "").folded) return undefined;
  // As copied but for spacing first: it keeps the marks a quote opens or ends with, "# off" or "> 18".
  const found = find(space, " ") ?? find(mark, "");
  if (!found) return undefined;
  const { from, to } = found;
  // Not \S: "1 000" can hold a narrow no-break space.
  const before = /[^ \t\n]*$/.exec(body.slice(Math.max(from - REACH, 0), from))![0];
  const after = /^[^ \t\n]*/.exec(body.slice(to, to + REACH))![0];
  return before + body.slice(from, to) + after;
}

const address = (url: string) => (URL.canParse(url) ? new URL(url).href.replace(/#.*$/, "") : url);
const text = (words: string, isError = false) => ({
  content: [{ type: "text" as const, text: words }],
  details: {},
  isError,
});

export default function (pi: ExtensionAPI) {
  const send = (message: FromReader) => process.send?.(message);
  const pages: { urls: string[]; body: string }[] = [];
  const searches = new Map<number, (reply: ToReader) => void>();
  let asked = 0;
  let answered = false;

  process.on("message", (reply: ToReader) => searches.get(reply.id)?.(reply));
  // Nobody is left to answer, or was gone before this loaded.
  process.on("disconnect", () => process.exit(1));
  if (!process.connected) process.exit(1);
  // Only a search in flight keeps Pi alive for the channel: a finished one ends.
  process.channel?.unref();

  // A page that failed proves nothing: its text can echo the URL asked for.
  pi.on("tool_result", (event) => {
    if (event.toolName !== "web_fetch" || event.isError) return;
    const { urls, body } = event.details as { urls: string[]; body: string };
    pages.push({ urls: urls.map(address), body });
  });

  pi.registerTool({
    name: "web_search",
    label: "Web Search",
    description: "Search the web and return matching titles, URLs, and relevant text highlights.",
    parameters: Type.Object({
      query: Type.String({ description: "What to search for. Clear, descriptive queries work well." }),
      num_results: Type.Optional(Type.Number({ description: "Number of results to return (default 8, max 20)" })),
    }),
    async execute(_id, params) {
      const id = asked++;
      process.channel?.ref();
      const reply = await new Promise<ToReader>((done) => {
        searches.set(id, done);
        send({ type: "search", id, query: params.query, numResults: params.num_results });
      });
      searches.delete(id);
      if (!searches.size) process.channel?.unref();
      return text(truncateHead(reply.text).content, reply.isError);
    },
  });

  pi.registerTool({
    name: "answer",
    label: "Answer",
    description: `Give your one answer and end. At most ${MAX_ANSWER} characters in all. A quote that is not on the page you fetched from its url is dropped.`,
    parameters: Type.Object({
      answer: Type.String({ description: 'The direct answer, or "Not found"' }),
      quotes: Type.Array(
        Type.Object({
          text: Type.String({ description: "One unbroken piece of the page, copied character for character" }),
          url: Type.String({ description: "The page you fetched it from" }),
        }),
      ),
      unsure: Type.String({ description: 'What you could not confirm, or "nothing"' }),
    }),
    async execute(_id, params, _signal, _update, ctx) {
      const quotes = params.quotes.flatMap(({ text: quote, url }) => {
        for (const page of pages) {
          const found = page.urls.includes(address(url)) ? onPage(quote, page.body) : undefined;
          // Each line is marked, so a page's text cannot pose as another page's quote.
          if (found) return [`From ${page.urls.at(-1)}:\n${found.replace(/^/gm, "> ")}`];
        }
        return [];
      });
      const dropped = params.quotes.length - quotes.length;
      // The model's words come last, so they cannot pose as a checked quote.
      const parts = [
        `Quotes, each checked against its page: ${quotes.length}. Dropped, not on the page they name: ${dropped}.`,
        ...quotes,
        "The reader's own words, not checked:",
        params.answer,
        `Unsure: ${params.unsure}`,
      ];
      const whole = printable(parts.join("\n\n"));
      if (whole.length > MAX_ANSWER)
        return text(`Error: ${whole.length} characters, over ${MAX_ANSWER}. Answer again, shorter.`, true);
      answered = true;
      const model = `${ctx.model?.provider}/${ctx.model?.id}`;
      const hosts = [...new Set(pages.map(({ urls }) => new URL(urls.at(-1)!).host))];
      send({ type: "answer", text: whole, model, pages: pages.length, hosts });
      return { ...text("Sent."), terminate: true };
    },
  });

  // Why it ends with no answer: what fallback.ts recorded when a model failed it.
  pi.on("agent_settled", (_event, ctx) => {
    if (answered) return;
    const entries = ctx.sessionManager.getBranch();
    const last = entries.findLast((entry) => entry.type === "message" && entry.message.role === "assistant");
    const failed = last?.type === "message" && last.message.role === "assistant" && last.message.stopReason === "error";
    const stop = entries.findLast(
      (entry) => entry.type === "custom" && /^bercail-(fallback|provider)-error$/.test(entry.customType),
    );
    const data = (failed && stop?.type === "custom" ? stop.data : {}) as { text?: string; reason?: string };
    send({ type: "failed", why: data.text ?? data.reason ?? "the reader ended without an answer" });
  });
}

// A step of a repo's markdown runbook, as the person runs it, for bercail todo
// step and todo add --from-doc.
import { Console, Effect } from "effect";
import { gitOk, gitOut } from "./git.ts";
import { isDirectory, mainCheckout, physical } from "./repo.ts";
import { TodoError } from "./todo.ts";

// 4, 4.2 or 4a.1, up to the character that ends it.
const LABEL = /^\d+[a-z]?(?:\.\d+[a-z]?)*(?:[.,* ]|$)/;
const labelOf = (title: string) => LABEL.exec(title)?.[0].replace(/[.,* ]$/, "");
const isBlank = (line: string | undefined) => /^[ \t]*$/.test(line ?? "");

// The headings and bold labels of a runbook, by line. A bold label ranks under
// every heading that markdown has.
const stepsOf = (lines: ReadonlyArray<string>) => {
  let fenced = false;
  return lines.flatMap((text, line) => {
    if (/^[ \t]*(?:```|~~~)/.test(text)) {
      fenced = !fenced;
      return [];
    }
    const [, marks, heading] = /^(#+) +(.*)$/s.exec(text) ?? [];
    const bold = isBlank(lines[line - 1]) ? /^\*\*(\d.*)$/s.exec(text)?.[1] : undefined;
    const title = heading ?? bold;
    if (fenced || title === undefined) {
      return [];
    }
    const label = labelOf(title);
    if (heading === undefined && label === undefined) {
      return [];
    }
    const anchor = title
      .toLowerCase()
      .replaceAll(/[^\p{Alphabetic}\p{Nd} _-]/gu, "")
      .replaceAll(" ", "-");
    return [{ line, rank: marks?.length ?? 7, label, anchor }];
  });
};

// Step KEY of a runbook: the lead of its section verbatim (who, where, what comes
// first), the earlier steps of that section by their first paragraph, then the
// step whole. A step is a heading, or a paragraph that opens with a bold label
// (**4.2 …); a bold step runs to the next one or the next heading. KEY is a
// heading's anchor or a step's whole label (4 is not 4.1 or 4a). With no such
// step or several, the line of each found, as "LINE: TEXT".
export const quoteStep = (doc: string, key: string) => {
  const lines = doc.split("\n");
  const steps = stepsOf(lines);
  const hits = steps.filter(({ label, anchor }) => anchor === key || label === key);
  const [step] = hits;
  if (step === undefined || hits.length > 1) {
    return { found: hits.map(({ line }) => `${line + 1}: ${lines[line]}`) };
  }
  const nextLine = (from: number, rank = Infinity) =>
    steps.find((each) => each.line > from && each.rank <= rank)?.line ?? lines.length;
  const whole = (from: number, to: number) => {
    const last = lines.findLastIndex((text, line) => line < to && !isBlank(text));
    return lines.slice(from, last + 1).join("\n");
  };
  const before = steps.filter(({ line }) => line < step.line);
  const section = before.findLast(({ rank }) => rank < step.rank);
  const earlier = before
    .filter(({ line, rank }) => rank === step.rank && line > (section?.line ?? -1))
    .map(({ line }) => {
      const blank = lines.findIndex((text, i) => i > line && isBlank(text));
      return whole(line, Math.min(nextLine(line), blank === -1 ? lines.length : blank));
    });
  return {
    text: [
      ...(section === undefined ? [] : ["Its section:", whole(section.line, nextLine(section.line))]),
      ...(earlier.length === 0
        ? []
        : ["The steps before it, named here, not quoted (each is its own todo):", ...earlier]),
      "The step:",
      whole(step.line, nextLine(step.line, step.rank)),
    ].join("\n\n"),
  };
};

// The doc and step FILE#STEP names, the doc from its repo's root.
export const stepRef = (ref: string) => {
  const [, path, step] = /^([^/].*)#([^#]+)$/s.exec(ref) ?? [];
  return path === undefined || step === undefined || path.split("/").includes("..") ? undefined : { path, step };
};

// The main checkout of DIR, or DIR itself where git has none.
export const stepRepo = (dir: string) =>
  Effect.gen(function* () {
    const main = yield* mainCheckout(dir);
    if (main !== undefined) {
      return main;
    }
    if (!(yield* isDirectory(dir))) {
      return yield* new TodoError({ message: `no folder ${dir}; pass the repo's checkout with --repo` });
    }
    return yield* physical(dir);
  });

// STEP of the doc PATH in the main checkout MAIN at HEAD, the commit the
// person's checkout holds, with where it came from on the first line.
export const docStep = (main: string, { path, step }: { readonly path: string; readonly step: string }) =>
  Effect.gen(function* () {
    const git = (...args: ReadonlyArray<string>) => gitOut(["-C", main, ...args], { quiet: true });
    const head = yield* git("rev-parse", "--short", "HEAD");
    if (!head.ok) {
      return yield* new TodoError({
        message: `${main} has no commit to read ${path} from; pass the repo's checkout with --repo`,
      });
    }
    const branch = (yield* git("branch", "--show-current")).out;
    const at = branch === "" ? head.out : `${head.out} (${branch})`;
    const doc = yield* git("show", `HEAD:${path}`);
    if (!doc.ok) {
      return yield* new TodoError({
        message: `no ${path} at ${at} in ${main}: name it from the repo's root, and land a desk's branch before handing out its doc`,
      });
    }
    if (!(yield* gitOk(["-C", main, "diff", "--quiet", "HEAD", "--", path], { quiet: true }))) {
      yield* Console.error(`bercail todo: warning: ${path} in ${main} differs from its commit; the todo quotes ${at}`);
    }
    const { text, found } = quoteStep(doc.out, step);
    if (text === undefined) {
      return yield* new TodoError({
        message:
          found.length === 0
            ? `no step ${step} in ${path} at ${at} in ${main}: name a heading's anchor or a step's label as the doc has it, and land a desk's branch before handing out its step`
            : [`${step} names several steps in ${path} at ${at}, so none is quoted:`, ...found].join("\n"),
      });
    }
    return `From ${path}#${step} at ${at}:\n\n${text}`;
  });

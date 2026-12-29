import { Buffer } from "node:buffer";
import { Console, Effect, FileSystem } from "effect";
import { exists, FileError } from "./files.ts";
import { Env } from "./platform/capabilities.ts";
import { kind } from "./skillCopy.ts";

type Row = { line: string; syntax: string };
const section = (syntax: string) => syntax.split("#", 1)[0].replaceAll(" ", "");

// Even an unrecognized value in [git] reserves the quoted key. Like the
// original line scan, stop at the next matching quote, not a TOML escape.
const asGit = ({ line, syntax }: Row) => {
  const start = syntax.search(/[^ ]/);
  const quote = line[start];
  if (quote !== '"' && quote !== "'") {
    return;
  }
  const end = line.indexOf(quote, start + 1);
  if (end < 0) {
    return;
  }
  const key = line.slice(start + 1, end);
  const rest = syntax.slice(end + 1);
  const value = /^(?: *= *)?(true|false) *(?:#.*)?$/.exec(rest);
  if (!value) {
    return { key };
  }
  const match = /= *(?:true|false)/.exec(rest);
  if (!match) {
    return { key, entry: line.slice(start) };
  }
  const at = end + 1 + match.index;
  const backend = value[1] === "true" ? "gt" : "gh";
  return { key, entry: `${line.slice(start, at)}= "${backend}"${line.slice(at + match[0].length)}` };
};

const graphite = (rows: Array<Row>) => {
  // GNU grep's ["\047] accepts a backslash or one of the digits, not a
  // single quote. Once it matches, awk strips both kinds of quotes.
  if (!rows.some(({ syntax }) => /(?:^|\0) *\[ *["\\047]?graphite["\\047]? *\]/.test(syntax))) {
    return;
  }
  const headers = new Set<number>();
  const entries = new Map<number, { key: string; entry: string }>();
  const existing = new Set<string>();
  let keepHeaders = false;
  let table = "";
  let firstGit = false;
  let gitEnd = -1;
  for (const [i, row] of rows.entries()) {
    if (/^ *\[/.test(row.syntax)) {
      table = section(row.syntax).replaceAll(/["']/g, "");
      if (table === "[graphite]") {
        headers.add(i);
      }
      firstGit = table === "[git]" && gitEnd < 0;
    }
    // Insert in the first [git], before its trailing blank lines.
    if (firstGit && /[^ ]/.test(row.syntax)) {
      gitEnd = i;
    }
    if (table === "[git]") {
      const key = asGit(row)?.key;
      if (key) {
        existing.add(key);
      }
    } else if (table === "[graphite]" && !headers.has(i)) {
      const item = asGit(row);
      if (item?.entry) {
        entries.set(i, { key: item.key, entry: item.entry });
      } else if (!/^ *(?:#.*)?$/.test(row.syntax)) {
        keepHeaders = true;
      }
    }
  }
  const out: Array<string> = [];
  for (const [i, { line }] of rows.entries()) {
    const item = entries.get(i);
    if (headers.has(i)) {
      if (gitEnd < 0) {
        out.push("[git]");
      } else if (keepHeaders) {
        out.push(line);
      }
    } else if (item) {
      if (gitEnd < 0) {
        out.push(item.entry);
      }
    } else {
      out.push(line);
    }
    if (i === gitEnd) {
      for (const { key, entry } of entries.values()) {
        if (!existing.has(key)) {
          out.push(entry);
        }
      }
    }
  }
  return out;
};

const bstack = Effect.fn(function* (rows: Array<Row>, lead: string) {
  const out: Array<string> = [];
  let inside = false;
  let seen = false;
  let hadSwitch = false;
  let off = false;
  for (const { line, syntax } of rows) {
    if (/^ *\[/.test(syntax)) {
      inside = section(syntax) === "[bstack]";
      seen ||= inside;
    }
    if (inside && /^ *enabled *=/.test(syntax)) {
      hadSwitch = true;
      off ||= !/^ *enabled *= *true *(?:#.*)?$/.test(syntax);
      continue;
    }
    if (inside && line === "# `bercail bstack off` turns bstack off.") {
      continue;
    }
    if (inside && line === "# Pi with your own logins. `bercail bstack setup` shows what's missing;") {
      out.push(`${line.slice(0, -1)}.`);
    } else {
      out.push(line);
    }
  }
  if (off || (!seen && !(yield* exists(lead)))) {
    yield* Console.error(
      "warning: bstack has no switch from this release on. This update sets up its Pi profile, and the desk runs bstack's lead with bercail's guard, not plain pi (bercail bstack status)",
    );
  }
  // The old explanatory comments only change along with a switch.
  return hadSwitch ? out : undefined;
});

export const configMigrate = Effect.fn(function* (
  step: "probe" | "graphite" | "bstack",
  dry: boolean,
  file: string,
  lead: string,
) {
  if (file.includes("\uFFFD") || lead.includes("\uFFFD")) {
    return yield* new FileError({ message: "ambiguous config migration path; use the Bash installer" });
  }
  if ((yield* kind(file)) !== "File") {
    return;
  }
  const fs = yield* FileSystem.FileSystem;
  const bytes = Buffer.from(yield* fs.readFile(file));
  // Let the host awk decide how to match invalid bytes and wide spaces.
  // Check again on the write path in case the file changed after the probe.
  const { LC_ALL, LC_CTYPE, LANG } = yield* (yield* Env).vars;
  const locale = LC_ALL || LC_CTYPE || LANG;
  if (locale !== "C" && locale !== "POSIX" && /\uFFFD|[^\S \t\r\n\v\f]/u.test(bytes.toString("utf8"))) {
    return yield* new FileError({ message: "locale-dependent config migration; use the Bash installer" });
  }
  if (step === "probe") {
    return yield* Console.log("install-config-migrate-v1");
  }
  // Latin-1 keeps offsets and untouched bytes intact, even in a non-UTF-8 file.
  const before = bytes.toString("latin1");
  const rows = before
    .replace(/\n$/, "")
    .split("\n")
    .map((line) => ({ line, syntax: line.replaceAll(/[\t\r\v\f]/g, " ") }));
  const out = step === "graphite" ? graphite(rows) : yield* bstack(rows, lead);
  if (!out) {
    return;
  }
  const after = `${out.join("\n")}\n`;
  if (before === after) {
    return;
  }
  if (dry) {
    return yield* Console.log(
      step === "graphite"
        ? `→ [dry-run] would move the [graphite] entries of ${file} under [git]`
        : `→ [dry-run] would remove enabled from [bstack] in ${file}`,
    );
  }
  // Write through links to the person's dotfiles, without replacing the inode.
  yield* fs.writeFile(file, Buffer.from(after, "latin1"));
  yield* Console.log(
    step === "graphite"
      ? `→ moved the [graphite] entries of ${file} under [git]`
      : `→ removed enabled from [bstack] in ${file}: nothing reads it`,
  );
});

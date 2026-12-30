// The resume line a desk restore or restart types and the Pi it runs, the
// restore's plan, and the jq readings desk commands share: lib/desk.sh's
// desk_resume_command, desk_resume_args, desk_session_file, _desk_pi_pick,
// _desk_pi_unfit, DESK_AT_SHELL_JQ and desk_restore_plan, before the port.
// bin/bercail-desk-agent --resume and the cleanup routine ask for them through
// bercail desk resume-plan and desk transcript. tests/desk_restart.test.ts
// holds them to what bash gave, kept in tests/fixtures.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, open } from "node:fs/promises";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import { Clock, Console, Effect, FileSystem, Option, Schema } from "effect";
import { isPlatformError } from "effect/PlatformError";
import { minimum, piVersionUnfit } from "../commands/doctor.ts";
import { die } from "../commands/config.ts";
import { Failed } from "../commands/failed.ts";
import { readText, realPath } from "../files.ts";
import { at, parseJson } from "../json.ts";
import { Env, Paths, Proc, Which } from "../platform/capabilities.ts";
import { quoted } from "../quoted.ts";

export { quoted };

// What jq reads in text: a JSON value, or nothing where jq fails.
export const parsed = (text: string) => parseJson(text).pipe(Effect.orElseSucceed(() => undefined));

// jq's whitespace, which is JSON.parse's too: space, tab, LF and CR.
const BLANK = /^[ \t\n\r]*$/;
// jq 1.8 stops past this many open arrays and objects.
const JQ_DEPTH = 10_000;

// TEXT read as one JSON text, as jq reads a file: null when it holds nothing
// but whitespace, undefined when it is not one text jq takes (two values, one
// cut off, a vertical tab, a \uD800-\uDBFF escape with no low half after it,
// nesting past jq's limit), else its value and tokens. tokens is the text
// without the whitespace between them: two texts jq -c prints differently
// never have the same tokens, numbers past a double's precision included.
// pid: the top object's .pid as written, when it is no object or list.
// Each object's .pid as written, for the objects jqRead made.
const pidTexts = new WeakMap<WeakKey, string>();

export const jqRead = (text: string) => {
  if (BLANK.test(text)) {
    return null;
  }
  let value: unknown;
  // The object or list each pid is in: JSON.parse's reviver gives a number's text only as it goes.
  const pids = pidTexts;
  try {
    value = JSON.parse(text, function (this: WeakKey, key: string, item: unknown, context?: { source?: string }) {
      if (key === "pid" && context?.source !== undefined) {
        pids.set(this, context.source);
      }
      // A number past a double's range (1e400) is no value the readers can hold:
      // they would take it for a field that is not there, where jq saw one.
      if (typeof item === "number" && !Number.isFinite(item)) {
        throw new RangeError("number out of range");
      }
      return item;
    });
  } catch {
    return undefined;
  }
  // JSON.parse took it, so every string is closed and every escape whole.
  let tokens = "";
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (c === '"') {
      let end = i + 1;
      for (; text.charAt(end) !== '"'; end++) {
        if (text.charAt(end) !== "\\") {
          continue;
        }
        end++;
        const code = text.charAt(end) === "u" ? Number.parseInt(text.slice(end + 1, end + 5), 16) : 0;
        if (code >= 0xd8_00 && code <= 0xdb_ff) {
          if (!/^\\u[dD][c-fC-F][0-9a-fA-F]{2}$/.test(text.slice(end + 5, end + 11))) {
            return undefined;
          }
          end += 10;
        }
      }
      tokens += text.slice(i, end + 1);
      i = end;
    } else if (!BLANK.test(c)) {
      depth += c === "[" || c === "{" ? 1 : c === "]" || c === "}" ? -1 : 0;
      if (depth > JQ_DEPTH) {
        return undefined;
      }
      tokens += c;
    }
  }
  return { value, tokens, pid: typeof value === "object" && value !== null ? pids.get(value) : undefined };
};

// jq -r's text for one value, as $( ) keeps it: no NUL, no line breaks at the end.
export const raw = (value: unknown) =>
  (typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2)).replaceAll("\0", "").replace(/\n+$/, "");

// jq's VALUE // FALLBACK: a missing value, null and false give FALLBACK.
export const alt = (value: unknown, fallback: unknown = "") =>
  value === undefined || value === null || value === false ? fallback : value;

// jq -r's `.field // ""` as $( ) keeps it.
export const text = (value: unknown) => raw(alt(value));

// jq -c's line: JSON.stringify's, with DEL escaped as jq does.
export const jqLine = (value: unknown) => JSON.stringify(value).replaceAll("\u007f", String.raw`\u007f`);

// jq's text for a value in a string: text as it is, anything else as JSON.
export const jqText = (value: unknown) => (typeof value === "string" ? value : jqLine(value ?? null));

// A jq filter that stopped on an error (startswith on a number, say): its
// caller fails as the jq did.
class JqError extends Error {}

// Two objects' .pid name one process: both written as the same plain whole
// number. An object jqRead did not make (a test's) has no written text, so its
// pids must be numbers JSON keeps exactly. Never a double's rounding, which
// would take 42.000000000000000000001 for 42 where jq's == did not: this gates
// the kill and the resume line, so anything else names no process.
const writtenPid = (o: unknown) => (typeof o === "object" && o !== null ? pidTexts.get(o) : undefined);

export const samePid = (a: unknown, b: unknown) => {
  const [x, y] = [writtenPid(a), writtenPid(b)];
  if (x !== undefined || y !== undefined) {
    return x !== undefined && x === y && /^[1-9][0-9]*$/.test(x);
  }
  const [m, n] = [at(a, "pid"), at(b, "pid")];
  return typeof m === "number" && Number.isSafeInteger(m) && m > 0 && m === n;
};

// O's .pid, which jqRead read, as jq's == and samePid compare it alike: none,
// or a whole number written as plain digits.
export const plainPid = (o: unknown) => {
  const pid = at(o, "pid") ?? null;
  return pid === null || (Number.isSafeInteger(pid) && /^[1-9][0-9]*$/.test(writtenPid(o) ?? ""));
};

// jq's == : numbers by value, objects by their keys whatever the order, and a missing value is null.
export const same = (a: unknown, b: unknown): boolean => {
  const [x, y] = [a ?? null, b ?? null];
  if (Array.isArray(x) || Array.isArray(y)) {
    return Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((v, i) => same(v, y[i]));
  }
  if (typeof x === "object" && typeof y === "object" && x !== null && y !== null) {
    const keys = Object.keys(x);
    return keys.length === Object.keys(y).length && keys.every((k) => Object.hasOwn(y, k) && same(at(x, k), at(y, k)));
  }
  return x === y;
};

// Array.isArray, its items unknown.
const isList = (value: unknown): value is ReadonlyArray<unknown> => Array.isArray(value);

// jq's any(.[]; COND), which stops at the first true; COND may throw JqError.
const anyOf = (list: unknown, cond: (item: unknown) => boolean) => {
  if (!isList(list)) {
    throw new JqError("cannot iterate");
  }
  return list.some(cond);
};

// jq's startswith and test, which fail on anything but text.
const startsWith = (item: unknown, prefix: string) => {
  if (typeof item !== "string") {
    throw new JqError("startswith() requires string inputs");
  }
  return item.startsWith(prefix);
};
export const apiKey = (item: unknown) => item === "--api-key" || startsWith(item, "--api-key=");

// Pi's flags that pick, fork or drop the session, or where it looks for one (pi --help).
const SELECTORS = ["--session", "--session-id", "--fork", "--session-dir"];
const selectsSession = (item: unknown, selectors: ReadonlyArray<string>) =>
  ["--continue", "-c", "--resume", "-r", "--no-session", ...selectors].includes(String(item)) ||
  selectors.some((flag) => startsWith(item, `${flag}=`));
const GUARDED = /(^|\/)(guard|review)\.ts$/;

// jq -e's verdict on a filter: an error is a failure.
const holds = (filter: () => boolean) => {
  try {
    return filter();
  } catch (error) {
    if (error instanceof JqError) {
      return false;
    }
    throw error;
  }
};

// jq's .KEY: null has no fields, and anything but an object stops jq.
const dot = (value: unknown, key: string) => {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "object" || isList(value)) {
    throw new JqError(`cannot index with "${key}"`);
  }
  return at(value, key) ?? null;
};

// DESK_AT_SHELL_JQ's at_shell: the terminal (hc get) sits at its own
// interactive shell, by the argv hc shows for it. A shell running a command or
// script (-c, -ic, -lic, Herdr's resume launcher) is busy, and so is one hc
// shows no argv for. Throws where jq stopped (a foreground that is text, a
// number first in argv); atShell, restart's, takes that for no shell.
const SHELLS = new Set<unknown>(["bash", "zsh", "fish", "sh", "dash", "ksh"]);
const FLAGS = new Set<unknown>(["-i", "-l", "-li", "-il", "--login"]);
const atShellJq = (terminal: unknown) => {
  const fg = dot(terminal, "foreground");
  if (!SHELLS.has(alt(dot(fg, "name"))) || !samePid(fg, terminal)) {
    return false;
  }
  const argv = dot(fg, "argv");
  if (!isList(argv) || argv.length === 0) {
    return false;
  }
  const first = argv[0];
  if (typeof first !== "string") {
    // ltrimstr leaves it, and split fails.
    throw new JqError("split input must be a string");
  }
  const name = first.replace(/^-/, "").split("/").at(-1) ?? "";
  return SHELLS.has(name) && argv.slice(1).every((flag) => FLAGS.has(flag));
};
export const atShell = (terminal: unknown) => holds(() => atShellJq(terminal));

export const runs = (path: string) =>
  Effect.tryPromise(() => access(path, constants.X_OK)).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

// [[ -f PATH ]]: a regular file, through links.
export const isFile = (path: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) => fs.stat(path)),
    Effect.map((info) => info.type === "File"),
    Effect.orElseSucceed(() => false),
  );

// A resume line its record cannot give, WHY says why: restart dies with it, and
// a restore skips the desk with it.
export class Unbuildable extends Schema.TaggedError<Unbuildable>()("Unbuildable", { why: Schema.String }) {}

// desk_session_file: the transcript Pi wrote RECORD's session to, while it is
// there, by the path Pi opens for it: Pi resolves a .. before the kernel follows
// a link, so link/../t.jsonl is its t.jsonl, there or not whatever the link does.
// Pi records it absolute; a relative one would be read from the wrong folder,
// so it does not count. Taken as written: a line break a shell would trim is
// left in, and the path then names no file (resumeArgs refuses such a path).
// Fails when the path cannot be looked at (a folder on the way denies it): the
// transcript may be there, and a resume by id would open an empty one over it.
export const sessionFile = (record: unknown) =>
  Effect.gen(function* () {
    const file = at(record, "session_file");
    if (typeof file !== "string" || !file.startsWith("/")) {
      return Option.none<string>();
    }
    const opens = posix.resolve(file);
    const there = yield* (yield* FileSystem.FileSystem).stat(opens).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.catch((error) =>
        error.reason._tag === "NotFound"
          ? Effect.succeed(false)
          : Effect.fail(new Unbuildable({ why: `cannot tell whether its transcript is there: ${opens}` })),
      ),
    );
    return there ? Option.some(opens) : Option.none<string>();
  });

// A jq filter's result, or the failure of a jq that stopped on an error.
export const jq = <A>(filter: () => A) =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(filter());
    } catch (error) {
      if (error instanceof JqError) {
        return Effect.fail(new Failed());
      }
      throw error;
    }
  });

// jq, its stop said in words: bash printed jq's own.
const unread = <A>(lead: string, filter: () => A) =>
  jq(filter).pipe(Effect.catch(() => die(`${lead} or a desk record's flags cannot be read`)));

// jq's test, which fails on anything but text.
const matches = (item: unknown, pattern: RegExp) => {
  if (typeof item !== "string") {
    throw new JqError("cannot be matched, as it is not a string");
  }
  return pattern.test(item);
};

// [[ -r PATH ]].
const readable = (path: string) =>
  Effect.tryPromise(() => access(path, constants.R_OK)).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

// head -n 1 FILE: its text up to the first newline, read a chunk at a time,
// or undefined when it cannot be read or that line, its newline aside, runs
// past 1 MiB, longer than any session header Pi writes.
// A session id as Pi's SessionManager takes one.
const SESSION_ID = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;

const LINE_LIMIT = 1 << 20;
const firstLine = (path: string) =>
  Effect.tryPromise(async () => {
    const handle = await open(path, "r");
    try {
      const chunks: Array<Buffer> = [];
      let size = 0;
      for (;;) {
        const { bytesRead, buffer } = await handle.read(Buffer.alloc(64 * 1024), 0, 64 * 1024, null);
        const chunk = buffer.subarray(0, bytesRead);
        const end = chunk.indexOf(10);
        const kept = end < 0 ? chunk : chunk.subarray(0, end);
        size += kept.length;
        if (size > LINE_LIMIT) {
          return undefined;
        }
        chunks.push(kept);
        if (end >= 0 || bytesRead === 0) {
          // A byte order mark stays: Pi reads the line as it is, and rejects one.
          return new TextDecoder("utf-8", { ignoreBOM: true }).decode(Buffer.concat(chunks));
        }
      }
    } finally {
      await handle.close();
    }
  }).pipe(Effect.orElseSucceed(() => undefined));

// The session a transcript opens, by its header.
const headerId = (file: string) =>
  Effect.map(firstLine(file), (head) => {
    const opened = head === undefined ? undefined : jqRead(head)?.value;
    return at(opened, "type") === "session" ? at(opened, "id") : undefined;
  });
const opensSession = (file: string, session: string) => Effect.map(headerId(file), (id) => id === session);

// A word of a resume line that holds a NUL, which no argument can carry.
const nul = (word: unknown) => typeof word === "string" && word.includes("\0");
const NUL_WHY = "a word of its resume line holds a NUL, which no argument can carry; start it by hand";

const BRIDGE = "npm:pi-claude-bridge@";
const EXTENSION = new Set<unknown>(["-e", "--extension"]);

// A prompt can name a managed file without loading it.
function* extensionFlags(args: ReadonlyArray<string>) {
  for (const [arg, value, end] of options(args)) {
    if (EXTENSION.has(arg)) {
      yield { path: value, start: end - 1, end };
    } else if (arg.startsWith("--extension=")) {
      yield { path: arg.slice("--extension=".length), start: end, end };
    }
  }
}

export const extensionsOf = (args: ReadonlyArray<string>) => Array.from(extensionFlags(args), (flag) => flag.path);

export function* localImports(file: string, source: string) {
  for (const [, name] of source.matchAll(/from "\.\/([^"\n]+)"/g)) {
    yield posix.join(posix.dirname(file), name);
  }
}

// Keep installed order: web-search before the guard. The wrapper adds the desk last.
const refreshExtensions = (args: ReadonlyArray<string>, profile: unknown, cwd: string) =>
  Effect.gen(function* () {
    const { data, home } = yield* Paths;
    const lead = `${data}/pi/lead.json`;
    if (!Schema.is(Schema.Array(Schema.String))(profile)) {
      return yield* die(`${lead} or a desk record's flags cannot be read`);
    }
    const root = `${data}/pi/extensions/`;
    const desk = `${data}/pi-extensions/bercail-desk.ts`;
    const paths = extensionsOf(profile);
    // A GPT-only lead publishes no replacement for a saved Claude model's provider.
    const repin = paths.some((path) => path.startsWith(BRIDGE));
    const managed = (path: string) => path.startsWith(root) || (repin && path.startsWith(BRIDGE));
    if (
      posix.basename(profile[0] ?? "") !== "pi" ||
      !paths.includes(`${root}guard.ts`) ||
      paths.includes(`${root}review.ts`) ||
      paths.includes("") ||
      profile.some(nul)
    ) {
      return yield* die(`${lead} is not a guarded Pi profile; run bercail update`);
    }
    const current = new Set(paths.filter(managed));
    const required = new Set([desk, ...paths.filter((path) => path.startsWith(root))]);
    // bercail-desk-agent also checks the quota handler's imports on GPT-only installs.
    const models = `${data}/pi/models`;
    if (yield* isFile(models)) {
      const pins = yield* readText(models).pipe(Effect.catch(() => die(`cannot read ${models}; run bercail update`)));
      if (pins.split("\n").includes("gpt_only=true")) {
        required.add(`${root}fallback.ts`).add(`${root}model-pin.ts`).add(`${root}provider-error.ts`);
      }
    }
    // Pi can skip a damaged extension. The receipt covers the profile, not the wrapper's desk file.
    const receipt = `${data}/pi.sha256`;
    const hashes = (yield* isFile(receipt)) ? yield* readText(receipt).pipe(Effect.orElseSucceed(() => "")) : "";
    const entries = new Set(hashes.split("\n"));
    const fs = yield* FileSystem.FileSystem;
    for (const file of required) {
      const source = (yield* isFile(file)) ? yield* fs.readFile(file).pipe(Effect.option) : Option.none<Uint8Array>();
      if (Option.isNone(source)) {
        return yield* die(`cannot read ${file}; run bercail update`);
      }
      if (file.startsWith(root)) {
        const hash = createHash("sha256").update(source.value).digest("hex");
        if (!entries.has(`${hash}  extensions/${file.slice(root.length)}`)) {
          return yield* die(`cannot verify ${file}; run bercail update`);
        }
      }
      for (const dependency of localImports(file, new TextDecoder().decode(source.value))) {
        required.add(dependency);
      }
    }
    const drop = new Set<number>();
    for (const { path: value, start, end } of extensionFlags(args)) {
      const path = value.startsWith(BRIDGE) ? value : extensionPath(value, home, cwd);
      if (!value || path === `${root}review.ts`) {
        return yield* die("cannot refresh this desk's extensions; start it by hand");
      }
      if (managed(path) || path === desk) {
        drop.add(start).add(end);
      }
    }
    return [...Array.from(current).flatMap((path) => ["-e", path]), ...args.filter((_, i) => !drop.has(i))];
  });

// desk_resume_args: the flags, as a list, a resume of RECORD gives Pi, its
// session first. A written transcript reopens by its path; a session never
// written takes --session-id, which creates it. Never an API key: the line
// goes to hc and Herdr's argv. A lead.json that is no list fails as its jq
// stopped, and so does a word that is not text in the flags it gives, the
// lead's too: bash's jq typed one written as JSON.
const resumeArgs = (record: unknown, mode: "restart" | "restore" | "native") =>
  Effect.gen(function* () {
    let args = alt(at(record, "args"), []);
    const lead = `${(yield* Paths).data}/pi/lead.json`;
    const fs = yield* FileSystem.FileSystem;
    // As --slurpfile read it, whole: what jq stops on, two values or nothing is no list.
    // Only a regular file: a FIFO there would hold the restart with no writer, as it held bash.
    const leadFile = yield* fs.stat(lead).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );
    const leadValue = leadFile
      ? yield* fs.readFileString(lead).pipe(
          Effect.map((body) => jqRead(body)?.value),
          Effect.orElseSucceed(() => undefined),
        )
      : undefined;
    // Restore old plain-Pi records on today's lead. Restart takes only its
    // extensions: adding a --model would override the transcript's model.
    if (mode !== "restart" && !holds(() => anyOf(args, (word) => matches(word, GUARDED)))) {
      if (!(yield* readable(lead))) {
        return yield* die(`${lead} is missing; run bercail update`);
      }
      const saved = args;
      args = yield* unread(lead, () => {
        if (!isList(leadValue) || !isList(saved)) {
          throw new JqError("not a list");
        }
        let rest = leadValue.slice(1);
        if (anyOf(saved, (word) => word === "--model" || startsWith(word, "--model="))) {
          const i = rest.indexOf("--model");
          rest = i < 0 ? rest : [...rest.slice(0, i), ...rest.slice(i + 2)];
        }
        return [...rest, ...saved];
      });
    }
    // The bridge the desk started on may be an older pin. Desks resumed together on
    // two pins reinstall it over each other in Pi's one npm prefix. Take today's.
    // jq's first(.[] | select(startswith(...))) stops at a word that is not text.
    const first =
      mode !== "restart" && isList(leadValue)
        ? leadValue.find((word) => typeof word !== "string" || word.startsWith(BRIDGE))
        : undefined;
    const bridge = typeof first === "string" ? first : "";
    if (bridge !== "") {
      const list = args;
      args = yield* unread(lead, () => {
        if (!isList(list)) {
          throw new JqError("not a list");
        }
        return list.map((word, i) => (i > 0 && EXTENSION.has(list[i - 1]) && startsWith(word, BRIDGE) ? bridge : word));
      });
    }
    const list = args;
    if (!isList(list) || !list.every((word): word is string => typeof word === "string")) {
      return yield* die(`${lead} or a desk record's flags cannot be read`);
    }
    // Checked as typed: a NUL cut out or split at would make words the checks never read.
    if ([...list, ...["session", "session_file", "cwd", "pi"].map((key) => at(record, key))].some(nul)) {
      return yield* new Unbuildable({ why: NUL_WHY });
    }
    // The session is the one this line names first: a flag after it that picks or
    // forks another, or none, would open another session than the one checked.
    // Native resume keeps --session-dir: the flag before it names the session.
    const selects = mode === "native" ? SELECTORS.filter((flag) => flag !== "--session-dir") : SELECTORS;
    if (list.some((word) => selectsSession(word, selects))) {
      return yield* new Unbuildable({ why: "its flags select another session than its own; start it by hand" });
    }
    if (list.some(apiKey)) {
      return yield* new Unbuildable({
        why: "its flags hold an API key, which a resume would pass on; start it by hand",
      });
    }
    const flags = mode === "restart" ? yield* refreshExtensions(list, leadValue, raw(at(record, "cwd"))) : list;
    const session = raw(at(record, "session"));
    // A transcript path with a line break: a shell would read another name, and
    // a missing transcript would start a new session in its place.
    if (/\n/.test(String(at(record, "session_file") ?? ""))) {
      return yield* new Unbuildable({ why: "its transcript's path holds a line break; start it by hand" });
    }
    const file = yield* sessionFile(record);
    if (Option.isNone(file)) {
      // Only what Pi reads as a session id: a name it would take for a file
      // (a slash, a .jsonl) was a transcript the record lost, and --session-id
      // would open a new, empty session by that name, or none.
      if (!SESSION_ID.test(session) || session.endsWith(".jsonl")) {
        return yield* new Unbuildable({
          why: "its record names a transcript bercail cannot find, not a session id; start it by hand",
        });
      }
      return ["--session-id", session, ...flags];
    }
    // A reused path must not attach this desk's issue and role to another session.
    if (!(yield* opensSession(file.value, session))) {
      return yield* new Unbuildable({ why: `recorded transcript is not session ${session}: ${file.value}` });
    }
    return ["--session", file.value, ...flags];
  });

// desk_resume_command: the line typed into the bare shell. exec: quitting the
// agent then finishes the terminal as a quit desk does, instead of leaving a
// live labelled shell. Same terminal settings as a desk's spawn; no prompt, the
// session has it. PI: the Pi to run, from piPick.
export const resumeCommand = (record: unknown, pi: string, mode: "restart" | "restore" = "restore") =>
  Effect.gen(function* () {
    const installed = `${(yield* Paths).home}/.local/bin/bercail-desk-agent`;
    const agent = (yield* runs(installed)) ? installed : "bercail-desk-agent";
    // Only restart stops a running Pi. Don't rely on the next shell's PATH.
    if (mode === "restart" && (agent !== installed || !(yield* isFile(installed)) || !(yield* readable(installed)))) {
      return yield* new Unbuildable({ why: `cannot run ${installed}; run bercail update` });
    }
    const role = mode === "restart" ? (at(record, "role") ?? "") : "";
    if ((role !== "" && role !== "autopilot") || (mode === "restart" && posix.basename(pi) !== "pi")) {
      return yield* new Unbuildable({ why: "cannot restart with the recorded Pi and role; start it by hand" });
    }
    const words = yield* resumeArgs(record, mode);
    // Unlike bash's, which split a word at a NUL: no word here holds one.
    if (nul(pi)) {
      return yield* new Unbuildable({ why: NUL_WHY });
    }
    return [
      `cd ${quoted(raw(at(record, "cwd")))} && TERM=xterm-256color COLORTERM=truecolor exec ${quoted(agent)}${role ? " --role autopilot" : ""} ${quoted(pi)}`,
      ...words.map(quoted),
    ].join(" ");
  });

// Restore checks the size of the argument bash passed jq. Count the bytes
// added to each failure so a more detailed note can't stop another desk.
const versionFailure = (why: string) => ({
  why,
  extraBytes: Buffer.byteLength(jqLine(why)) - Buffer.byteLength(jqLine("fails on --version")),
});

// _desk_pi_unfit: why the pi at PI cannot run a desk's lead in folder CWD, or
// nothing: it must be a file that runs and says, for --version, at least
// lib/deps.json's minimum. Asked in the desk's folder, where the resume line
// runs it: a shim (mise) picks its Pi by folder. Pi 0.75 prints its version on
// stderr. Ten seconds, then its group is killed, as is what a pi that ended left
// in it: that never makes it unfit. One stream, as bash's 2>&1:
// a version on stderr before one on stdout comes first. bash read all of it;
// past 64 KiB the port stops it and takes it as failing on --version.
const piUnfit = (cwd: string, pi: string) =>
  Effect.gen(function* () {
    if (!(yield* isFile(pi)) || !(yield* runs(pi))) {
      return { why: "is gone", extraBytes: 0 };
    }
    const env = yield* (yield* Env).vars;
    const asked = yield* (yield* Proc)
      .run("/bin/sh", ["-c", 'exec "$0" --version 2>&1', pi], {
        cwd,
        env,
        timeout: 10_000,
        killGroup: true,
        boundChild: true,
        maxBuffer: 64 * 1024,
        stdoutEncoding: "latin1",
      })
      .pipe(Effect.result);
    if (asked._tag === "Success") {
      const { exitCode, stdout } = asked.success;
      if (exitCode !== 0) {
        return versionFailure(`exited with code ${exitCode} on --version`);
      }
      const why = piVersionUnfit(true, stdout);
      return why === undefined ? undefined : { why, extraBytes: 0 };
    }
    const error = asked.failure;
    switch (error._tag) {
      case "ProcTimeout":
        return versionFailure(`did not answer in ${error.timeout / 1000} seconds when asked for --version`);
      case "ProcOutputLimit":
        return versionFailure(`printed more than ${error.maxBuffer / 1024} KiB on --version`);
      case "ProcError":
        switch (isPlatformError(error.cause) ? error.cause.reason.method : undefined) {
          case "access": // The spawner checks the working folder first.
          case "spawn":
            return versionFailure("could not start for --version");
          case "exitCode":
            return versionFailure("was interrupted during --version");
          case "fromReadable(stdout)":
          case "fromReadable(stderr)":
            return versionFailure("ran, but its --version output could not be read");
          default:
            return versionFailure("could not be checked with --version");
        }
    }
  });

// _desk_pi_pick: the pi a desk in folder CWD starts on: WANT, the one it ran,
// when it can run the lead, else the first pi on bercail's own PATH, made
// absolute because the resume line runs from CWD, with a note saying why. Not
// ok, the note saying why, when neither can. NONE: why there is no WANT.
export const piPick = (cwd: string, want: string, none = "its record names no pi") =>
  Effect.gen(function* () {
    let why = none;
    let extraBytes = 0;
    if (want !== "") {
      const unfit = yield* piUnfit(cwd, want);
      if (unfit === undefined) {
        return { ok: true, pi: want, note: "", extraBytes };
      }
      why = `its pi ${want} ${unfit.why}`;
      extraBytes += unfit.extraBytes;
    }
    const found = Option.getOrElse(yield* (yield* Which).find("pi"), () => "");
    const own = found === "" || found.startsWith("/") ? found : `${process.cwd()}/${found}`;
    let ownWhy: string;
    if (own === "") {
      ownWhy = "bercail's PATH finds no pi";
    } else if (own === want) {
      ownWhy = "it is the first pi on bercail's PATH too";
    } else {
      const unfit = yield* piUnfit(cwd, own);
      if (unfit === undefined) {
        return { ok: true, pi: own, note: `${why}; starting ${own} instead`, extraBytes };
      }
      ownWhy = `bercail's pi ${own} ${unfit.why}`;
      extraBytes += unfit.extraBytes;
    }
    return {
      ok: false,
      pi: want,
      extraBytes,
      note: `${why}, and ${ownWhy}; put Pi ${minimum("pi")} or newer first on PATH (bercail bstack setup installs it)`,
    };
  });

// The desk's record in ADDRESS.json, or undefined when it cannot be read as one JSON text.
const deskRecord = (address: string, read = true) =>
  Effect.gen(function* () {
    const paths = yield* Paths;
    const path = `${paths.bstackState ?? paths.state}/desk-sessions/${address}.json`;
    // A stale FIFO here must not hold up the next launch.
    const body = read && (yield* isFile(path)) ? yield* readText(path).pipe(Effect.orElseSucceed(() => "")) : "";
    return { path, record: jqRead(body)?.value };
  });

const takesValue = new Set(
  `--provider --model --api-key --system-prompt --append-system-prompt --mode --session --session-id --fork --export
   --session-dir --name -n --models --tools -t --exclude-tools -xt --thinking --extension -e --skill --prompt-template
   --theme --use-theme --tui-mode --agent-dir`.split(/\s+/),
);

// A flag's value is never an extension or a theme switch, even when it starts with '-'.
function* options(args: ReadonlyArray<string>) {
  for (let i = 0; i < args.length && args[i] !== "--"; i++) {
    const arg = args[i];
    const value = takesValue.has(arg) ? (args[++i] ?? "") : "";
    yield [arg, value, i] as const;
  }
}

// Compare local -e paths as Pi resolves them, without rewriting what it loads.
function extensionPath(value: string, home: string, cwd = process.cwd()) {
  const path = value.trim();
  if (path.startsWith("file://")) {
    try {
      return fileURLToPath(path);
    } catch {
      return path;
    }
  }
  return posix.resolve(cwd, path.startsWith("~/") ? `${home}/${path.slice(2)}` : path);
}

const canonical = (path: string) => realPath(path).pipe(Effect.orElseSucceed(() => path));

export const deskGate = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { data, home, piAgent } = yield* Paths;
    const ext = `${data}/pi/extensions`;
    const original = new Map([...options(args)].map(([arg, value]) => [arg, value]));
    const ownTheme = original.has("--use-theme") || original.has("--no-themes");
    const theme = ownTheme ? "" : (original.get("--agent-dir") ?? piAgent ?? "");
    // Pi's --agent-dir scan stops at the first --. Its flag parser can still
    // consume that -- as a value, so keep positions for the whole command.
    let agent = "";
    let scanAgent = true;
    const positions: Array<number> = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--") {
        scanAgent = false;
      }
      if (scanAgent && args[i] === "--agent-dir") {
        agent = args[++i] ?? "";
      } else {
        positions.push(i);
      }
    }
    const flags = [...options(positions.map((index) => args[index]))];
    const extensions = flags.filter(([arg, , index]) => EXTENSION.has(arg) && index < positions.length);
    const loaded = extensions.map(([, value]) => value);
    const gate = loaded.find((path) => path === `${ext}/guard.ts` || path === `${ext}/review.ts`);
    const fallback = loaded.includes(`${ext}/fallback.ts`) ? "1" : "";
    const has = (long: string, short: string) => (flags.some(([arg]) => arg === long || arg === short) ? "1" : "");
    const [key, value] = flags.findLast(([arg]) => arg === "--model" || arg.startsWith("--model=")) ?? ["", ""];
    const model = key === "--model" ? value : key.slice(8);
    // The wrapper prepends flags. Count from the end so it can still insert after the last extension.
    const last = extensions.at(-1);
    const tail = args.length - (last ? positions[last[2]] + 1 : 0);
    // Drop explicit copies before adding the desk last. Word zero in the wrapper is Pi.
    const desk = yield* canonical(posix.resolve(data, "pi-extensions/bercail-desk.ts"));
    const drop: Array<string> = [];
    for (const [, path, index] of extensions) {
      if ((yield* canonical(extensionPath(path, home))) === desk) {
        drop.push(String(positions[index - 1] + 1), String(positions[index] + 1));
      }
    }
    return [
      gate ?? "",
      model,
      fallback,
      has("--no-extensions", "-ne"),
      has("--no-approve", "-na"),
      agent,
      theme,
      String(tail),
      ...drop,
    ];
  });

// Only replay flags beside an explicit session. Unlike Pi's gate scan, the
// record never swallows another flag as a value, except for session selectors.
export const rememberDesk = ([address, pid, cwd, pi, role, prompt, hc, ...argv]: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (!address || address.includes("/") || !/^[1-9]\d*$/.test(pid) || hc === undefined) {
      return [];
    }
    const args: Array<string> = [];
    let session = "";
    let byFile = false;
    let resumable = true;
    for (let i = 0; i < argv.length && argv[i] !== "--"; i++) {
      const arg = argv[i];
      const name = arg.split("=", 1)[0];
      if (!arg.startsWith("-") || ["--continue", "-c", "--resume", "-r"].includes(name)) {
        continue;
      }
      if (name === "-p" || name === "--print") {
        return [];
      }
      if (name === "--session" || name === "--session-id" || name === "--fork") {
        const value = name === arg ? (argv[++i] ?? "") : arg.slice(name.length + 1);
        if (name !== "--fork") {
          byFile = name === "--session";
          session = value;
        }
        continue;
      }
      resumable &&= name !== "--no-session" && name !== "--api-key";
      args.push(arg);
      const next = argv[i + 1];
      if (takesValue.has(arg) && next && !next.startsWith("-")) {
        args.push(argv[++i]);
      }
    }
    const { home } = yield* Paths;
    let session_file: string | undefined;
    // A --session prefix is not an id. Wait for Pi unless we have the transcript itself.
    if (byFile) {
      const name = session.replace(/^~\//, () => `${home}/`);
      const file = name.startsWith("/") ? name : `${cwd}/${name}`;
      const path = name.includes("/") || name.endsWith(".jsonl");
      session = path && (yield* isFile(file)) ? text(yield* headerId(file)).toWellFormed() : "";
      session_file = session ? file : undefined;
    }
    const terminal = jqRead(hc || (yield* getTerminal(address)))?.value;
    const labels = at(terminal, "labels");
    const space = text(at(labels, "bercail.space"));
    const terminalRole = at(labels, "bercail.role");
    if (!space || (terminalRole !== "agent" && terminalRole !== "explore")) {
      return [];
    }
    // An agent the person opened on a main checkout: doctor and the stale-code list tell it from a desk.
    const explore = terminalRole === "explore" ? true : undefined;
    const given =
      /^Your job is (trail:[1-9]\d*)/.exec(prompt)?.[1] ??
      /beads issue ([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)/.exec(prompt)?.[1];
    const label = at(labels, "bercail.issue");
    const { path, record } = yield* deskRecord(address, !given || given !== label);
    const issue = given ?? text(at(record, "issue"));
    const saved = at(record, "issue") === issue ? at(record, "issue_title") : "";
    const title = label === issue ? at(labels, "bercail.issue_title") : saved;
    const desk = { address, session, cwd, harness: "pi", pi, issue, issue_title: issue && text(title), space, role };
    const entry = { ...desk, explore, args, pid: Number(pid), session_file };
    const fs = yield* FileSystem.FileSystem;
    const dir = posix.dirname(path);
    yield* fs.makeDirectory(posix.dirname(dir), { recursive: true });
    // Override even a restrictive owner mask, only on the new leaf and file.
    const created = yield* fs.makeDirectory(dir, { mode: 0o700 }).pipe(Effect.isSuccess);
    if (created) {
      yield* fs.chmod(dir, 0o700);
    }
    const tmp = `${dir}/.${address}.json.${randomUUID()}`;
    const file = yield* fs.open(tmp, { flag: "wx", mode: 0o600 });
    yield* fs.chmod(tmp, 0o600).pipe(
      Effect.andThen(file.writeAll(Buffer.from(`${JSON.stringify(entry, null, 2)}\n`))),
      Effect.andThen(fs.rename(tmp, path)),
      Effect.onError(() => fs.remove(tmp).pipe(Effect.ignore)),
    );
    return [path, resumable && at(terminal, "keep") === true ? "1" : ""];
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(() => []),
  );

// Herdr core 0.1.23+ resumes a kept terminal with the last command its
// foreground PID reported (OSC 7577). Sign the original path and token bytes.
export const reportResume = ([pid, self, token, ...extra]: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (!/^[1-9]\d*$/.test(pid) || !self || !token || extra.length) {
      return yield* new Failed();
    }
    const seconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const argv = [self, "--resume"].map((word) => Buffer.from(word, "latin1").toString("base64"));
    const body = `pid=${pid}:time=${seconds}:argv=${argv.join(",")}`;
    const mac = createHash("sha256").update(`${body}:`).update(token, "latin1").digest("hex");
    return `\u001b]7577;${body}:mac=${mac}\u0007`;
  });

const getTerminal = (address: string) =>
  Effect.gen(function* () {
    const env = yield* (yield* Env).vars;
    const got = yield* (yield* Proc).run("hc", ["get", address, "--json"], { env }).pipe(Effect.option);
    return Option.isSome(got) && got.value.exitCode === 0 ? raw(got.value.stdout) : "";
  });

// nativeResume's one word for an explore session whose transcript was never written: no
// conversation to bring back, so bercail-desk-agent ends its terminal.
const END = "end";

// What bercail-desk-agent --resume starts when Herdr resumes the kept desk in
// terminal ADDRESS: hc's text for it, then its record's folder and role, the Pi
// and its flags. Unbuildable says why it starts nothing, which is what any read
// that fails gives: never a desk with no session, whose Pi would open a new one.
export const nativeResume = (address: string) =>
  Effect.gen(function* () {
    const hc = yield* getTerminal(address);
    const terminal = jqRead(hc)?.value;
    const labels = at(terminal, "labels");
    const space = alt(at(labels, "bercail.space"));
    const kept = at(terminal, "state") === "live" && at(terminal, "keep") === true;
    const explore = at(labels, "bercail.role") === "explore";
    if (!kept || !(explore || at(labels, "bercail.role") === "agent") || space === "") {
      return yield* new Unbuildable({ why: `${address} is not a kept desk` });
    }
    const { path, record } = yield* deskRecord(address);
    if (
      explore &&
      typeof at(record, "session_file") === "string" &&
      at(record, "address") === address &&
      at(record, "space") === space &&
      Option.isNone(yield* sessionFile(record))
    ) {
      return [END];
    }
    const [session, folder] = [at(record, "session"), at(record, "cwd")];
    const role = alt(at(record, "role"));
    const args = alt(at(record, "args"), []);
    if (
      at(record, "address") !== address ||
      at(record, "space") !== space ||
      at(record, "harness") !== "pi" ||
      ![session, folder].every((field) => typeof field === "string" && field !== "") ||
      (role !== "" && role !== "autopilot") ||
      !isList(args) ||
      !args.every((word) => typeof word === "string")
    ) {
      return yield* new Unbuildable({ why: `its record ${path} does not name this desk's Pi session` });
    }
    // Into the folder, as the wrapper goes: a relative entry of PATH is that folder's.
    const cwd = raw(folder);
    yield* Effect.try({
      try: () => process.chdir(cwd),
      catch: () => new Unbuildable({ why: `its folder is gone: ${cwd}` }),
    });
    const pick = yield* piPick(cwd, text(at(record, "pi")));
    if (!pick.ok) {
      return yield* new Unbuildable({ why: pick.note });
    }
    if (pick.note !== "") {
      yield* Console.error(`bercail-desk-agent: ${pick.note}`);
    }
    const flags = yield* resumeArgs(record, "native").pipe(
      Effect.catchTag("Unbuildable", ({ why }) => die(why)),
      Effect.mapError(() => new Unbuildable({ why: "its flags could not be rebuilt" })),
    );
    return [hc, cwd, role, pick.pi, ...flags];
  });

// The session and transcript of the desk the cleanup routine read as DESK, when
// its record is still for that desk's job and the transcript holds its session.
export const deskTranscript = (desk: unknown) =>
  Effect.gen(function* () {
    const { record } = yield* deskRecord(String(at(desk, "address")));
    const session = at(record, "session");
    if (
      typeof session !== "string" ||
      session === "" ||
      !["address", "issue", "cwd", "space"].every((key) => same(at(record, key), at(desk, key)))
    ) {
      return [];
    }
    const file = yield* sessionFile(record).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    );
    return file !== undefined && (yield* opensSession(file, session)) ? [session, file] : [];
  });

// jq's .[]?: a list's items, an object's values, nothing for anything else.
export const items = (value: unknown): ReadonlyArray<unknown> =>
  isList(value) ? value : typeof value === "object" && value !== null ? Object.values(value) : [];

// jq's truth: all but false and null.
const truthy = (value: unknown) => value !== undefined && value !== null && value !== false;

// jq's keys[]: an object's keys, a list's indices; anything else stops jq.
const keys = (value: unknown): ReadonlyArray<unknown> => {
  if (isList(value)) {
    return value.map((_, i) => i);
  }
  if (typeof value !== "object" || value === null) {
    throw new JqError("has no keys");
  }
  return Object.keys(value);
};

// Why a desk whose record's flags hold an API key stays a shell.
const KEY = "its flags hold an API key; start it by hand";
// Why one whose record is another harness's does, its name after.
const HARNESS = "its record is for another harness: ";

// desk_restore_plan's DESK_RESTORE_WINDOW: a record this close to the shutdown was still running then.
const RESTORE_WINDOW = 600;

// What the gather knows of one terminal or record, as desk_restore_plan reads it: hc get's
// terminal (null when gone), the record (null when none), its mtime, whether
// its folder is there, the pi it would start on, whether a process names its
// session, and the sessions live claims name.
export interface RestoreFact {
  readonly address: string;
  readonly record: unknown;
  readonly mtime: number;
  readonly terminal: unknown;
  readonly cwd_exists: boolean;
  readonly pi?: { readonly use: string; readonly note: string; readonly ok: boolean } | null;
  readonly in_ps: boolean;
  readonly open_sessions?: ReadonlyArray<unknown>;
}
type RestoreAction = "resume" | "wait" | "gone" | "skip";

// At its prompt: the terminal runs a shell and nothing has started from it.
const bare = (t: unknown) => atShellJq(t) && !truthy(dot(t, "reported"));
const recovering = (t: unknown) => dot(t, "reason") !== null || dot(t, "foreground") === null;
// Running something, so its records are a session open now. A bare or
// recovering terminal still carries the session from before the reboot.
const hosting = (t: unknown) => t !== null && dot(t, "state") === "live" && !recovering(t) && !bare(t);

// bash's $open, from hc: the sessions FACTS' terminals have open now, each
// hosting one's record session and its records. Throws where jq stopped.
export const hostedSessions = (facts: ReadonlyArray<Pick<RestoreFact, "record" | "terminal">>) => {
  const all = facts.map((d) => ({ terminal: d.terminal ?? null, record: d.record ?? null }));
  const held = new Set<unknown>();
  for (const d of all) {
    if (truthy(dot(d.record, "session")) && hosting(d.terminal)) {
      held.add(dot(d.record, "session"));
    }
  }
  for (const d of all) {
    if (hosting(d.terminal)) {
      keys(alt(dot(d.terminal, "records"), {})).forEach((key) => held.add(key));
    }
  }
  return held;
};

// desk_restore_plan, bash's before the port: what to do with each desk, from facts
// alone, for a shutdown at SHUTDOWN (Unix seconds). A fact with no record and
// no desk label is there only so its records count. resume: type the resume
// line; wait: hc is still recovering it; gone: the terminal ended; skip: why
// says why. Fails where its jq stopped, on any desk: then nothing is listed.
// tests/desk_restore.test.ts holds it to what bash's gave on a table of facts.
// Identity fields are compared as text: the gather passes no session or space
// that is not. Unlike bash's, a desk that would come back but for an API key in
// its flags keeps its session, as one whose line the lead's key stops does:
// neither proves the session free for another desk. Unlike bash's too, a
// record that names a harness other than pi stays a shell, and keeps its
// session the same way: it contradicts a Pi resume of that session.
export const restorePlan = (facts: ReadonlyArray<RestoreFact>, shutdown: number) =>
  jq(() => {
    const all = facts.map((d) => ({ ...d, terminal: d.terminal ?? null, record: d.record ?? null, pi: d.pi ?? null }));
    // bash's $open, then each session a desk before this one would resume ($taken).
    const held = hostedSessions(all);
    for (const d of all) {
      items(alt(d.open_sessions, [])).forEach((session) => held.add(session));
    }
    const decide = (d: (typeof all)[number]): [RestoreAction, string] => {
      const t = d.terminal;
      const r = d.record;
      if (t === null || dot(t, "state") !== "live") {
        return ["gone", "terminal ended"];
      }
      const labels = dot(t, "labels");
      if (dot(labels, "bercail.role") !== "agent") {
        return ["skip", "not a desk"];
      }
      if (recovering(t)) {
        return ["wait", "hc is recovering it"];
      }
      if (!bare(t)) {
        return ["skip", "already running"];
      }
      if (r === null) {
        return ["skip", "no record: see the desk-restore skill"];
      }
      if (dot(r, "space") !== dot(labels, "bercail.space")) {
        return ["skip", "record is for another space"];
      }
      const session = alt(dot(r, "session"));
      if (session === "") {
        return ["skip", "no session yet"];
      }
      // Read here, where bash's jq stopped on a flag that is not text.
      const key = items(dot(r, "args")).some(apiKey);
      if (d.mtime < shutdown - RESTORE_WINDOW) {
        return ["skip", "closed before the shutdown"];
      }
      if (!truthy(d.cwd_exists)) {
        return ["skip", `folder is gone: ${jqText(dot(r, "cwd"))}`];
      }
      if (d.pi?.ok === false) {
        return ["skip", d.pi.note];
      }
      if (d.in_ps || held.has(session)) {
        return ["skip", "session is open elsewhere"];
      }
      // Written by the desk agent for another harness, the session is no Pi's to
      // resume. A record with none is from before records named it.
      const harness = alt(dot(r, "harness"), "pi");
      if (harness !== "pi") {
        return ["skip", `${HARNESS}${jqText(harness)}`];
      }
      return key ? ["skip", KEY] : ["resume", ""];
    };
    const out: Array<{ address: string; action: RestoreAction; why: string; record: unknown; pi: unknown }> = [];
    for (const d of all) {
      if (d.record !== null || dot(dot(d.terminal, "labels"), "bercail.role") === "agent") {
        const [action, why] = decide(d);
        out.push({ address: d.address, action, why, record: d.record, pi: d.pi });
        if (action === "resume" || why === KEY || why.startsWith(HARNESS)) {
          held.add(dot(d.record, "session"));
        }
      }
    }
    return out;
  });

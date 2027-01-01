// Cards through fizzy 4.1 and its --json envelope ({ok, data}, or ok false and an error).
import { Buffer, isUtf8 } from "node:buffer";
import { closeSync, openSync } from "node:fs";
import { basename, dirname, isAbsolute } from "node:path";
import { Console, Effect, FileSystem, Option } from "effect";
import type { Schema } from "effect";
import { Failed } from "./commands/failed.ts";
import { jqText } from "./desk/resume.ts";
import { nodeMessage, readText } from "./files.ts";
import { at, compact, isJsonObject, jqCompare, jqEqual, literalAt, numberAs, numbersOf, savedJson } from "./json.ts";
import { Env, Paths, Proc, Which } from "./platform/capabilities.ts";
import { UserConfig } from "./platform/config.ts";
import { variable } from "./platform/env.ts";
import { killOnSignal } from "./platform/signals.ts";
import type { State } from "./todo.ts";
import { given, reserveAdd, targetNames, TodoError } from "./todo.ts";

// A target as todoState has it, and where its fields are kept, for an error to name.
export interface Target {
  readonly name: string;
  readonly backend: "fizzy";
  readonly fields: Schema.JsonObject;
  readonly from: string;
}

const fail = (message: string) => Effect.fail(new TodoError({ message }));
const noWrite = (message: string) => Effect.fail(new TodoError({ message, noWrite: true }));
export const head = (text: string, bytes: number) => Buffer.from(text).subarray(0, bytes).toString();
const chomp = (text: string) => text.replace(/\n+$/, "");
// jq's tostring: a number as it was written, past 2^53 too.
export const asText = (object: Schema.JsonObject, key: string) => literalAt(object, key) ?? jqText(object[key]);
const fieldOf = ({ fields }: Target, key: string) =>
  given(fields[key]) === undefined ? "" : chomp(asText(fields, key));

const unknownCreate = "the card may exist; check Fizzy before adding it again";
const unknownClose = "outcome unknown; check the card in Fizzy before retrying";
const unknownSupersede = "outcome unknown; check the comment and card in Fizzy; do not repost or mark done to recover";
type Command = "board show" | "card list" | "card show" | "card create" | "card close" | "comment create";

// Find the executable here, but let Fizzy search for .fizzy.yaml from home.
export const fizzyCli = Effect.gen(function* () {
  const env = yield* (yield* Env).vars;
  const bin = (yield* variable("FIZZY_BIN")) ?? "fizzy";
  const { home: cwd, join } = yield* Paths;
  // With PATH absent (not empty), leave bare names to the system's default search.
  if (env.PATH === undefined && basename(bin) === bin) {
    return { bin, exe: bin, cwd };
  }
  const found = yield* (yield* Which).find(bin);
  const exe = Option.map(found, (path) => (isAbsolute(path) ? path : join(process.cwd(), path)));
  return { bin, exe: Option.getOrUndefined(exe), cwd };
});

// The envelope's data. When it fails, why in one line: Fizzy's error and hint,
// else the CLI's stderr, else its status. The answer is there once the CLI exits:
// a helper it left in its process group is killed, not waited for, and stderr is
// a file, which one outside the group can hold.
const ask = (account: string, command: Command, args: ReadonlyArray<string>, uncertain?: string) =>
  Effect.gen(function* () {
    const { bin, exe, cwd } = yield* fizzyCli;
    const cannotRun = `fizzy ${command} failed: cannot run ${bin}`;
    if (exe === undefined) {
      return yield* noWrite(cannotRun);
    }
    const argv = [...command.split(" "), ...args, "--profile", account, "--json"];
    const errors = yield* FileSystem.FileSystem.use((fs) => fs.makeTempFileScoped()).pipe(
      Effect.catch((error) => noWrite(`cannot make a temporary file: ${nodeMessage(error)}`)),
    );
    const stderrFd = yield* Effect.try(() => openSync(errors, "w")).pipe(Effect.catch(() => noWrite(cannotRun)));
    let group: number | undefined;
    const started = (pid: number) => void (group = pid);
    yield* killOnSignal(() => group);
    const options = { killGroup: true, killAfter: 1000, boundChild: true, keepOutputOnSignal: true, stderrFd, started };
    const create = command === "card create";
    const proc = yield* Proc;
    const ran = yield* proc.run(exe, argv, { ...options, cwd, stdoutEncoding: create ? "latin1" : "utf8" }).pipe(
      Effect.catch(() =>
        uncertain && group !== undefined ? fail(`fizzy ${command}: ${uncertain}`) : noWrite(cannotRun),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          group = undefined;
          closeSync(stderrFd);
        }),
      ),
    );
    // Never put a decoder's replacement characters into the ledger.
    const raw = create ? Buffer.from(ran.stdout, "latin1") : undefined;
    const answer = raw && !isUtf8(raw) ? undefined : yield* savedJson(raw?.toString() ?? ran.stdout);
    if (
      ran.exitCode === 0 &&
      isJsonObject(answer) &&
      // Create also checks the returned card number. Close and comment need explicit confirmation.
      (uncertain && !create ? answer.ok === true : answer.ok !== false) &&
      answer.data !== undefined
    ) {
      return answer.data;
    }
    // Fizzy also prints ok:false for network (6) and server (7) errors.
    // Only its usage, not found, auth, permission, rate and match refusals
    // rule out a write. A killed process or a lost reply cannot.
    const refused = at(answer, "ok") === false && [1, 2, 3, 4, 5, 8].includes(ran.exitCode);
    if (uncertain && !refused) {
      return yield* fail(`fizzy ${command}: ${uncertain}`);
    }
    const said = [given(at(at(answer, "error"), "message")) ?? at(answer, "error"), at(answer, "hint")]
      .flatMap((text) => (typeof text === "string" && text !== "" ? [text] : []))
      .join(". ");
    const stderr = yield* readText(errors).pipe(Effect.orElseSucceed(() => ""));
    const text = chomp(said) || chomp(stderr) || `exit ${ran.exitCode}`;
    const message = `fizzy ${command} failed: ${head(text, 300).replaceAll("\n", " ")}`;
    return yield* refused ? noWrite(message) : fail(message);
  }).pipe(Effect.scoped);

// One operation gets SECONDS in all, including both the comment and the close.
const timeout = (seconds: number, hint = "") =>
  Effect.timeoutOrElse({
    duration: seconds * 1000,
    orElse: () => fail(`fizzy did not answer within ${seconds}s${hint}`),
  });

// Read the board to prove the account can see it before saving the target.
export const boardTarget = (url: string, backend: string, seconds: number) =>
  Effect.gen(function* () {
    if (backend === "" && !/^https?:\/\/app\.fizzy\.do\//.test(url)) {
      return yield* fail(`no backend knows ${url}; name one with --backend (bercail has: fizzy)`);
    }
    if (backend !== "" && backend !== "fizzy") {
      return yield* fail(`unknown backend "${backend}"; bercail has: fizzy`);
    }
    const [, account, board] =
      /^https?:\/\/app\.fizzy\.do\/([A-Za-z0-9][A-Za-z0-9._~-]*)\/boards\/([A-Za-z0-9]+)(?:[/?#].*)?$/s.exec(url) ?? [];
    if (account === undefined || board === undefined) {
      return yield* fail(
        `${url} is not a Fizzy board: open the board and copy its URL, https://app.fizzy.do/<account>/boards/<board>`,
      );
    }
    const data = (yield* ask(account, "board show", [board]).pipe(timeout(seconds))) ?? {};
    if (!isJsonObject(data)) {
      // The old board lookup surfaced jq's diagnostic directly, without a prefix.
      const kind = Array.isArray(data) ? "array" : typeof data;
      yield* Console.error(`jq: error (at <stdin>:1): Cannot index ${kind} with string ("url")`);
      return yield* new Failed();
    }
    const name = given(data.name) === undefined ? board : asText(data, "name");
    const digits = literalAt(data, "url");
    return {
      backend: "fizzy",
      account,
      board,
      url: given(data.url) ?? url,
      label: `board "${name}"`,
      ...(digits === undefined ? null : numberAs("url", digits)),
    } as const;
  });

// A Fizzy card as a todo, the due date taken off the description's first line
// when that line is the date alone.
const fizzyTodo = (card: Schema.Json) => {
  const text = isJsonObject(card) ? (given(card.description) ?? "") : undefined;
  if (!isJsonObject(card) || typeof text !== "string") {
    return undefined;
  }
  const [, due = null, rest = text] = /^Due (\d{4}-\d{2}-\d{2})(?:\n\p{White_Space}*|$)([\s\S]*)$/u.exec(text) ?? [];
  return {
    id: asText(card, "number"),
    title: given(card.title) ?? "",
    notes: rest.replace(/\p{White_Space}+$/u, ""),
    due,
    done: card.closed === true,
    url: card.url ?? null,
  };
};

const numberOf = (card: Schema.Json) => at(card, "number") ?? null;

const fizzy = (target: Target) =>
  Effect.gen(function* () {
    const [account, board] = [fieldOf(target, "account"), fieldOf(target, "board")];
    if (!/^[A-Za-z0-9][A-Za-z0-9._~-]*$/.test(account) || !/^[A-Za-z0-9]+$/.test(board)) {
      return yield* fail(
        `set account and board for todo target ${target.name} (${target.from}): the two ids in its board's URL, https://app.fizzy.do/<account>/boards/<board>`,
      );
    }
    // The board's cards that are not closed: the open ones, and the ones Fizzy put
    // in Not Now when nobody touched them for a while. Those are not done.
    const open = Effect.gen(function* () {
      const cards = yield* ask(account, "card list", ["--board", board, "--all"]);
      const later = yield* ask(account, "card list", ["--board", board, "--indexed-by", "not_now", "--all"]);
      const all = [cards, later].every((data) => Array.isArray(data))
        ? [cards, later]
            .flat()
            .toSorted((a, b) => jqCompare(numberOf(a), numberOf(b)))
            .filter((card, i, sorted) => i === 0 || !jqEqual(numberOf(card), numberOf(sorted[i - 1] ?? null)))
            .filter((card) => at(card, "closed") !== true)
            .map(fizzyTodo)
        : [undefined];
      // Not a list: an empty one would make the board call every todo done.
      return all.every((todo) => todo !== undefined) ? all : yield* fail("fizzy card list did not return a list");
    });
    // ID: a card number, or its Fizzy URL in the target's account. A number names
    // a card in the whole account, so one on another board is refused: done there
    // would close it.
    const item = (id: string) =>
      Effect.gen(function* () {
        const word = id.replace(/\/$/, "");
        const [, theirs = account, number = word] =
          /^https?:\/\/app\.fizzy\.do\/([^/]+)\/cards\/([0-9]+)(?:[?#][\s\S]*)?$/.exec(word) ?? [];
        if (theirs !== account) {
          return yield* fail(
            `${id} is a card in account ${theirs}, not in ${target.name}'s (${account}); pass --target with the target of its board`,
          );
        }
        if (!/^[0-9]+$/.test(number)) {
          return yield* fail(`${id} is not a Fizzy card: pass its number or its URL`);
        }
        const card = yield* ask(account, "card show", [number]);
        if (at(at(card, "board"), "id") !== board) {
          return yield* fail(
            `card ${number} is on board "${jqText(given(at(at(card, "board"), "name")) ?? "?")}", not ${target.name}'s; pass --target with the target of its board`,
          );
        }
        return fizzyTodo(card) ?? (yield* fail(`fizzy card show did not return a card: ${head(compact(card), 200)}`));
      });
    const create = (title: string, notes: string, due: string) =>
      Effect.gen(function* () {
        const description = [due && `Due ${due}`, notes].filter(Boolean).join("\n\n");
        const args = ["--board", board, `--title=${title}`];
        if (description) {
          args.push(`--description=${description}`);
        }
        const { attempt, release } = yield* reserveAdd(target.name, account, board, title, description);
        const data = yield* ask(account, "card create", args, unknownCreate).pipe(
          Effect.tapError((error) => (error.noWrite ? release : Effect.void)),
        );
        const card = fizzyTodo(data);
        if (!isJsonObject(data) || !card || !/^\d+$/.test(card.id)) {
          return yield* fail(`fizzy card create: ${unknownCreate}`);
        }
        // The ledger keeps JSON numbers; the confirmation and job link need their text.
        return {
          id: card.id,
          due: card.due,
          release,
          ledger: { url: card.url, title: card.title, attempt, ...numbersOf(data, "url", "title") },
          url: literalAt(data, "url") ?? card.url,
          title: literalAt(data, "title") ?? card.title,
        };
      });
    const close = (id: string, note?: string) =>
      Effect.gen(function* () {
        if (note !== undefined) {
          yield* ask(account, "comment create", ["--card", id, `--body=${note}`], unknownSupersede);
        }
        yield* ask(
          account,
          "card close",
          [id],
          note === undefined ? unknownClose : `comment posted; ${unknownSupersede}`,
        );
      });
    return { open, item, create, close };
  });

export const targetOf = (state: State, name: string, use: "read" | "write") =>
  Effect.gen(function* () {
    const fields = Object.hasOwn(state.targets, name) ? state.targets[name] : undefined;
    if (!isJsonObject(fields)) {
      return yield* fail(
        `no todo target "${name}"; the targets are: ${targetNames(state).join(", ") || "none"} (bercail todo target list)`,
      );
    }
    const { file } = yield* UserConfig;
    const backend = jqText(given(fields.backend) ?? "");
    const old = fields.from === "config.toml";
    if (use === "read" && backend === "basecamp") {
      return yield* fail(
        old
          ? `Basecamp is no longer supported. Run bercail todo target add NAME <Fizzy board URL>, then remove [todo] and [todo.basecamp] from ${file}. To set a default, run bercail todo route --default NAME`
          : `todo target "${name}" uses Basecamp, which is no longer supported. Run bercail todo target add ${name} <Fizzy board URL> or bercail todo target rm ${name}`,
      );
    }
    if (backend !== "fizzy") {
      return yield* fail(
        old
          ? `unknown [todo] backend "${backend}" in ${file}; bercail has: fizzy`
          : `todo target "${name}" names backend "${backend}", which bercail does not have (it has: fizzy)`,
      );
    }
    const from = old ? `[todo.${backend}] in ${file}` : `${dirname(file)}/todo.json`;
    return { name, backend, fields, from } as const;
  });

const within = <A, R>(
  target: Target,
  seconds: number,
  run: (list: Effect.Success<ReturnType<typeof fizzy>>) => Effect.Effect<A, TodoError, R>,
  timeoutHint = "",
) => fizzy(target).pipe(Effect.flatMap(run), timeout(seconds, timeoutHint));

export const openTodos = (target: Target, seconds: number) => within(target, seconds, ({ open }) => open);
export const todoItem = (target: Target, seconds: number, id: string) =>
  within(target, seconds, ({ item }) => item(id));
export const createCard = (target: Target, seconds: number, title: string, notes: string, due: string) =>
  within(target, seconds, ({ create }) => create(title, notes, due), `; ${unknownCreate}`).pipe(
    Effect.onInterrupt(() => Console.error(`bercail todo: fizzy: ${unknownCreate}`)),
  );
export const closeCard = (target: Target, seconds: number, id: string, note?: string) => {
  const hint = note === undefined ? unknownClose : unknownSupersede;
  return within(target, seconds, ({ close }) => close(id, note), `; ${hint}`).pipe(
    Effect.onInterrupt(() => Console.error(`bercail todo: fizzy: ${hint}`)),
  );
};

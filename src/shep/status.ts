import { Buffer, isUtf8 } from "node:buffer";
import { Console, Effect, Option } from "effect";
import { isPlatformError } from "effect/PlatformError";
import { ExitWith } from "../commands/failed.ts";
import { at, hc, isArray, isObject, or, text } from "../notify/lookups.ts";
import { Proc, Which } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { bare, routineLoopStatus } from "../routineList.ts";
import { directory, problem, stateDir } from "./context.ts";

const backgroundSheps = Effect.gen(function* () {
  const terminals = at(yield* hc("ls", "--json", "--label", "bercail.shep=bg"), "terminals");
  const workers = isArray(terminals) ? terminals : isObject(terminals) ? Object.values(terminals) : undefined;
  let unreadable = workers === undefined;
  const rows: Array<string> = [];
  for (const worker of workers ?? []) {
    if (!isObject(worker) || typeof worker.state !== "string" || !worker.state.trim()) {
      unreadable = true;
      continue;
    }
    if (worker.state !== "live") {
      continue;
    }
    const { address } = worker;
    if (typeof address !== "string" || !address.trim()) {
      unreadable = true;
      continue;
    }
    // Compact rows omit labels. Keep the listed state even if the worker exits before get.
    const detail = isObject(worker.labels) ? worker : yield* hc("get", address, "--json");
    const labels = at(detail, "labels");
    const status = worker.status ?? at(detail, "status");
    const state = typeof status === "string" ? status : at(status, "state");
    const name = text(or(worker.name, address));
    const issue = text(or(at(labels, "bercail.issue"), "?"));
    const title = text(or(at(labels, "bercail.issue_title"), ""));
    rows.push(`- ${name} (${address}) ${text(or(state, "?"))}: ${issue} ${title}`);
  }
  const heading = unreadable ? "background Sheps: cannot read hc ls --json" : "background Sheps:";
  return rows.length || unreadable ? [heading, ...rows].join("\n") : "background Sheps: none";
});

// Bash's command substitution removes NULs and final newlines, not spaces.
const captured = (value: string) => bare(value.replaceAll("\0", ""));

const scan = Effect.fn(function* (dir: string, name: string, claims = false) {
  const args = [dir, "-maxdepth", "1", "-name", name];
  if (claims) {
    args.push("-print0");
  }
  const result = yield* (yield* Proc)
    .run("find", args, { stderrFd: 2, stdoutEncoding: "latin1", keepOutputOnSignal: true })
    .pipe(
      Effect.catch((error) => {
        const reason = error._tag === "ProcError" && isPlatformError(error.cause) ? error.cause.reason._tag : undefined;
        const missing = reason === "NotFound";
        const detail = missing
          ? "command not found"
          : reason === "PermissionDenied"
            ? "Permission denied"
            : "cannot execute";
        return Console.error(`find: ${detail}`).pipe(Effect.as({ exitCode: missing ? 127 : 126, stdout: "" }));
      }),
    );
  // A failed count stopped status under pipefail. The claims loop still read
  // every complete path from its process substitution, even when find failed.
  if (!claims && result.exitCode !== 0) {
    return yield* new ExitWith({ code: result.exitCode });
  }
  return result.stdout;
});

// Like wc -l, count newlines even inside an inbox or quarantine name.
const count = (dir: string, name: string) => scan(dir, name).pipe(Effect.map((out) => out.split("\n").length - 1));

// Node's ICU and Bash's system collation disagree even on follower IDs
// ending in .1:421 and .10:421. Compare whole rows as data, never shell text.
const collate = `last=
while IFS= read -r -d '' row; do
  [[ $row > $last ]] && last=$row
done
printf %s "$last"`;

const latest = Effect.fn(function* (rows: ReadonlyArray<string>) {
  if (rows.length < 2) {
    return rows[0] ?? "";
  }
  const locale = (yield* variable("LC_ALL")) ?? (yield* variable("LC_COLLATE")) ?? (yield* variable("LANG")) ?? "C";
  if (!/^(C|POSIX)([.@]|$)/.test(locale)) {
    const bash = Option.getOrElse(yield* (yield* Which).find("bash"), () => "/bin/bash");
    const result = yield* (yield* Proc)
      .run(bash, ["-p", "-c", collate], {
        stdin: Buffer.from(`${rows.join("\0")}\0`, "latin1"),
        stdoutEncoding: "latin1",
      })
      .pipe(Effect.option);
    if (Option.isSome(result) && result.value.exitCode === 0) {
      return result.value.stdout;
    }
  }
  return rows.reduce((last, row) => (row > last ? row : last));
});

const receipt = `select(.persisted_entry_id | type == "string" and length > 0)
  | [.persisted_at, (.event_id // .notice_id)] | @tsv`;
const deliveryError = '.delivery_error | type == "string" and length > 0';

const delivery = Effect.fn(function* (dir: string) {
  const exists = yield* directory(dir);
  const files = exists ? (yield* scan(dir, "*.json", true)).split("\0").slice(0, -1) : [];
  const jq = yield* (yield* Which).find("jq");
  const proc = yield* Proc;
  const rows: Array<string> = [];
  let uncertain = 0;
  for (const path of files) {
    const bytes = Buffer.from(path, "latin1");
    // Don't read a different receipt under a replacement character.
    if (Option.isNone(jq) || !isUtf8(bytes)) {
      continue;
    }
    const file = bytes.toString();
    const row = yield* proc.run(jq.value, ["-er", receipt, file], { stdoutEncoding: "latin1" }).pipe(Effect.option);
    if (Option.isSome(row) && row.value.exitCode === 0) {
      rows.push(captured(row.value.stdout));
      continue;
    }
    const error = yield* proc.run(jq.value, ["-e", deliveryError, file]).pipe(Effect.option);
    if (Option.isSome(error) && error.value.exitCode === 0) {
      uncertain++;
    }
  }
  const quarantined = exists ? yield* count(dir, "*.invalid") : 0;
  const last = Buffer.from(yield* latest(rows), "latin1").toString();
  return { pending: files.length - rows.length, uncertain, persisted: rows.length, last, quarantined };
});

// A reader can close after Node has buffered a write. Keep the listener
// until the write completes, including the error event after a failed callback.
const print = (line: string) =>
  Effect.callback<void, NodeJS.ErrnoException>((resume) => {
    const failed = (error: NodeJS.ErrnoException) => resume(Effect.fail(error));
    process.stdout.once("error", failed);
    process.stdout.write(`${line}\n`, (error) => {
      if (error) {
        return failed(error);
      }
      process.stdout.off("error", failed);
      resume(Effect.void);
    });
  }).pipe(
    Effect.catch((error) =>
      error.code === "EPIPE"
        ? Effect.fail(new ExitWith({ code: 141 }))
        : problem(`cannot write status: ${error.message}`),
    ),
  );

export const shepStatus = Effect.gen(function* () {
  const background = captured(yield* backgroundSheps);
  const state = yield* stateDir;
  yield* print(`pi sessions: ${state}/pi-sessions`);
  const inbox = `${state}/inbox`;
  const queued = (yield* directory(inbox)) ? yield* count(inbox, "*.json") : 0;
  const { pending, uncertain, persisted, last, quarantined } = yield* delivery(`${state}/delivered`);
  yield* print(
    `desk notices: ${queued} queued, ${pending} awaiting persistence (${uncertain} uncertain), ${persisted} persisted to session`,
  );
  if (last) {
    yield* print(`last persisted: ${last.slice(last.indexOf("\t") + 1)} at ${last.split("\t", 1)[0]}`);
  }
  yield* print(`quarantined: ${quarantined}\nPersistence is not handled, action-completed, or read by the person.`);
  // A tick may arrive while we count notices. A stopped loop is not a status failure.
  yield* print((yield* routineLoopStatus("shep")).line);
  yield* print(background);
});

// bercail desk restart DESK, desk restore [--dry-run], desk model DESK
// PROVIDER/MODEL[:thinking], desk prompt DESK and desk answer DESK yes|no
// --prompt ID [--reason TEXT] [--dry-run] (lib/desk.sh's, before the port).
// restart ends an idle desk's Pi and starts it again on its session in the
// same terminal. restore types the resume line into each desk a reboot left
// at a bare shell, or with --dry-run lists what it would do. model asks a live
// Pi desk to switch model through the bercail-desk extension, a request file it
// takes when idle, after tools or on a quota pause, never from chat. prompt and answer read
// and answer the confirm a desk's guard waits on, through a file its guard
// reads, never by typing into the desk.
import { randomBytes } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { constants } from "node:fs";
import { access, readdir } from "node:fs/promises";
import type { Schema } from "effect";
import { Clock, Console, Effect, FileSystem, Option, Random, Stdio, Stream } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bdChildEnv } from "../bd.ts";
import { deskJob } from "../desk/job.ts";
import { OptionalLocks } from "../git.ts";
import { makeDirectory, readText, realPath, remove, rename, writeText } from "../files.ts";
import { isPi } from "../dispatch/owner.ts";
import { at } from "../json.ts";
import { omarchyTheme } from "../omarchy.ts";
import { Env, Paths, Proc, Processes, Which } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { holdFlock } from "../platform/flock.ts";
import { whichFrom } from "../platform/which.ts";
import { CommandError, report, step } from "../reasons.ts";
import {
  alt,
  apiKey,
  atShell,
  deskGate,
  deskTranscript,
  hostedSessions,
  isFile,
  items,
  jq,
  jqLine,
  jqRead,
  jqText,
  nativeResume,
  parsed,
  piPick,
  plainPid,
  quoted,
  raw,
  rememberDesk,
  reportResume,
  restorePlan,
  resumeCommand,
  runs,
  same,
  samePid,
  sessionFile,
  text,
} from "../desk/resume.ts";
import type { RestoreFact } from "../desk/resume.ts";
import { die } from "./config.ts";
import { Failed, usage } from "./failed.ts";
import { commentTrail } from "./job.ts";

// bash's ^[^/[:space:]]+/[^[:space:]]+$, with any Unicode space a space, as the
// desk extension's parseModel reads it.
const SHAPE = /^[^/\s]+\/\S+$/u;
const THINKING = /:(off|minimal|low|medium|high|xhigh|max)$/;

// rm -f PATH: a file or a link goes and a missing one is fine; a folder, or a
// removal that fails, is false.
const removeFile = (path: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) =>
      fs.lstat(path).pipe(
        Effect.flatMap((info) =>
          info.type === "Directory" ? Effect.succeed(false) : fs.remove(path).pipe(Effect.as(true)),
        ),
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeed(true),
        ),
        Effect.orElseSucceed(() => false),
      ),
    ),
  );

const fileText = (path: string) => readText(path).pipe(Effect.orElseSucceed(() => ""));

const lookupTerminal = (desk: string) =>
  Effect.gen(function* () {
    const hc = (yield* variable("HC_BIN")) || "hc";
    const env = yield* (yield* Env).vars;
    const got = yield* (yield* Proc).run(hc, ["get", desk, "--json"], { env }).pipe(Effect.option);
    if (got._tag === "None" || got.value.exitCode !== 0) {
      return yield* die(`no live terminal ${desk} (hc ls lists them)`);
    }
    return yield* parsed(got.value.stdout);
  });

// hc runs the scratch wrapper, not Pi. Verify its child against the sibling's
// own session record, not just labels anyone can set on a terminal.
const siblingModel = (terminal: unknown, state: string, address: string, role: string) =>
  Effect.gen(function* () {
    const entry = yield* parsed(yield* fileText(`${state}/desk-siblings/${address}.json`));
    const pid = at(entry, "pid");
    const session = at(entry, "session");
    const ticks = at(entry, "start_ticks");
    const parent = at(terminal, "parent");
    const wrapper = at(terminal, "pid");
    if (
      at(entry, "address") !== address ||
      at(entry, "role") !== role ||
      typeof pid !== "number" ||
      !Number.isSafeInteger(pid) ||
      pid <= 0 ||
      typeof session !== "string" ||
      !session ||
      !ticks ||
      typeof parent !== "string" ||
      !ADDRESS.test(parent) ||
      typeof wrapper !== "number" ||
      wrapper <= 0 ||
      (yield* startTicks(String(pid))) !== ticks ||
      (yield* (yield* Processes).parent(pid).pipe(Effect.orElseSucceed(() => undefined))) !== wrapper
    ) {
      return undefined;
    }
    // npm Pi runs as node. Its process title alone cannot identify the program.
    if (!(yield* isPi(pid).pipe(Effect.orElseSucceed(() => false)))) {
      return yield* die(`${address}: sibling switches require a native Pi executable on Linux; nothing asked`);
    }
    const lead = yield* lookupTerminal(parent);
    const labels = at(terminal, "labels");
    const owner = at(lead, "labels");
    if (
      at(lead, "address") !== parent ||
      at(lead, "state") !== "live" ||
      at(owner, "bercail.role") !== "agent" ||
      !at(owner, "bercail.space") ||
      at(owner, "bercail.space") !== at(labels, "bercail.space") ||
      at(owner, "bercail.issue") !== at(labels, "bercail.issue")
    ) {
      return undefined;
    }
    return { address, pid, state, entry, binding: { session, start_ticks: ticks, role } };
  });

const live = (desk: string, action: "model" | "guard") =>
  Effect.gen(function* () {
    const terminal = yield* lookupTerminal(desk);
    const address = raw(at(terminal, "address"));
    const paths = yield* Paths;
    const state = paths.bstackState ?? paths.state;
    const labels = at(terminal, "labels");
    const role = at(labels, "bercail.role");
    const runningTerminal = at(terminal, "state") === "live" && ADDRESS.test(address);
    if (runningTerminal && action === "model" && typeof role === "string") {
      const sibling = /^bstack-(?:builder(?:-gpt|-fable)?|judge(?:-fable|-sol|-claude)?)$/.test(role)
        ? role.split("-")[1]
        : undefined;
      if (sibling) {
        const target = yield* siblingModel(terminal, state, address, sibling);
        return target ?? (yield* die(`cannot verify ${desk} as a running Pi ${sibling} of its desk; nothing asked`));
      }
    }
    if (!runningTerminal || role !== "agent") {
      const what = action === "model" ? "switches model" : "has a guard prompt";
      return yield* die(`${desk} is not a live desk; only a desk (label bercail.role=agent) ${what}`);
    }
    // Background Shep has no desk session. The launcher execs Pi, so hc's
    // terminal pid names the runtime report published by the desk extension.
    const background = action === "model" && at(labels, "bercail.shep") === "bg";
    const terminalPid = at(terminal, "pid");
    let record = `${state}/desk-sessions/${address}.json`;
    if (background) {
      if (typeof terminalPid !== "number" || !Number.isSafeInteger(terminalPid) || terminalPid <= 0) {
        return yield* die(`${desk} has no valid background Shep pid; nothing asked`);
      }
      record = `${state}/runtime/${terminalPid}.json`;
    }
    const entry = yield* parsed(yield* fileText(record));
    const pid = background || at(entry, "harness") === "pi" ? at(entry, "pid") : undefined;
    const ticks = at(entry, "start_ticks");
    const session = at(entry, "session");
    const digits = typeof pid === "number" || typeof pid === "string" ? String(pid) : "";
    const running =
      /^[0-9]+$/.test(digits) &&
      (yield* (yield* Processes).alive(Number(digits)).pipe(Effect.orElseSucceed(() => false)));
    if (
      background &&
      (!running || pid !== terminalPid || at(entry, "desk") !== address || typeof session !== "string" || !session)
    ) {
      return yield* die(`cannot verify ${desk} as a running background Shep; nothing asked`);
    }
    if (!running) {
      return yield* die(`${desk} has no running Pi desk agent (${record}); start it with bercail-desk-agent`);
    }
    if (background && !ticks) {
      // Bind by session alone only where start ticks are unsupported, not on a failed read.
      const unsupported = yield* (yield* Processes)
        .startTicks(Number(digits))
        .pipe(Effect.match({ onSuccess: () => false, onFailure: (error) => error._tag === "Unsupported" }));
      if (!unsupported || ticks !== undefined) {
        return yield* die(`cannot verify ${desk} as a running background Shep; nothing asked`);
      }
    }
    if (action === "model" && ticks && (yield* startTicks(digits)) !== ticks) {
      return yield* die(`${desk} has a stale Pi record; nothing asked`);
    }
    const binding = ticks || background ? { start_ticks: ticks, session } : {};
    return { address, pid: Number(digits), state, entry, binding };
  });

// _desk_model_check: dies unless Pi lists MODEL's provider/id, with the lead's
// extensions loaded: a provider can come from one (claude-bridge).
const check = (model: string) =>
  Effect.gen(function* () {
    const id = model.replace(THINKING, "");
    const lead = yield* parsed(yield* fileText(`${(yield* Paths).data}/pi/lead.json`));
    const argv = ["pi", "--offline", "--list-models", "--no-extensions"];
    if (Array.isArray(lead)) {
      lead.forEach((word, i) => {
        const ext = word === "-e" ? raw(lead[i + 1]) : "";
        if (ext !== "") {
          argv.push("-e", ext);
        }
      });
    }
    const vars = yield* (yield* Env).vars;
    const env = Object.fromEntries(
      Object.entries(vars).filter(([key]) => !/^ANTHROPIC_(API_KEY|BASE_URL|AUTH_TOKEN)$/.test(key)),
    );
    const listed = yield* (yield* Proc).run("pi", argv.slice(1), { env }).pipe(Effect.option);
    if (listed._tag === "None" || listed.value.exitCode !== 0) {
      return yield* die(`pi --list-models failed, so ${model} cannot be checked. Run ${argv.join(" ")} to see why.`);
    }
    // awk's NR > 1 && $1 "/" $2 == id.
    const found = listed.value.stdout
      .split("\n")
      .slice(1)
      .some((line) => {
        const [provider = "", name = ""] = line.replace(/^[ \t]+/, "").split(/[ \t]+/);
        return `${provider}/${name}` === id;
      });
    if (!found) {
      return yield* die(`Pi has no model ${id}. pi --list-models lists the ones you can use.`);
    }
  });

const deskArg = Argument.String("desk");
const modelArg = Argument.String("model").pipe(
  Argument.filter(
    (value) => SHAPE.test(value),
    () => "PROVIDER/MODEL[:thinking]",
  ),
  Argument.withDescription("PROVIDER/MODEL[:thinking] from pi --list-models"),
);

const model = Command.make("model", { desk: deskArg, model: modelArg }, ({ desk, model }) =>
  Effect.gen(function* () {
    // Whole seconds; bash's arithmetic took no other number. Before anything is asked.
    const given = (yield* variable("BERCAIL_DESK_MODEL_WAIT")) ?? "5";
    if (!/^[0-9]+$/.test(given)) {
      return yield* die(`BERCAIL_DESK_MODEL_WAIT is whole seconds, not ${given}`);
    }
    const wait = Number(given);
    const { address, pid, state, binding } = yield* live(desk, "model");
    yield* check(model);
    const dir = `${state}/desk-commands`;
    yield* makeDirectory(dir, { recursive: true, mode: 0o700 }).pipe(Effect.catch(() => die(`cannot create ${dir}`)));
    const seconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const id = `${seconds}-${process.pid}-${yield* Random.nextIntBetween(0, 32_767)}`;
    const reply = `${dir}/${address}.done.json`;
    // rm -f: a file or link goes, nothing there is fine, and anything else stops it.
    if (!(yield* removeFile(reply))) {
      return yield* die(`cannot remove ${reply}; nothing asked`);
    }
    // mktemp's private file beside the request, renamed into place whole.
    const suffix = (yield* Random.nextIntBetween(0, 36 ** 6, { halfOpen: true })).toString(36).padStart(6, "0");
    const request = `${dir}/.${address}.json.${suffix}`;
    const body = `${JSON.stringify({ id, pid, model, ...binding }, null, 2)}\n`;
    yield* writeText(request, body, { mode: 0o600, flag: "wx" }).pipe(
      Effect.catch(() => die(`cannot write to ${dir}`)),
    );
    yield* rename(request, `${dir}/${address}.json`).pipe(
      Effect.catch(() => remove(request).pipe(Effect.ignore, Effect.andThen(die(`cannot write to ${dir}`)))),
    );
    let answer: unknown;
    for (let i = 0; i < wait * 5 && answer === undefined; i++) {
      const done = yield* parsed(yield* fileText(reply));
      if (at(done, "id") === id) {
        answer = done;
      } else {
        yield* Effect.sleep("200 millis");
      }
    }
    if (answer === undefined) {
      return yield* report(
        new CommandError({
          reason: "unknown_outcome",
          message: `${address}: requested ${model}; switch unconfirmed`,
          retryable: false,
          next: [step(["hc", "get", address, "--json"], 'to check the current model in labels["bercail.model"]')],
          data: { desk: address, model, requestId: id },
        }),
      );
    } else if (at(answer, "status") === "switched") {
      const stopped = at(answer, "stopped");
      const suffix = stopped ? `; run stopped ${shown(raw(stopped))}` : "";
      yield* Console.log(
        `${address} switched to ${raw(at(answer, "model"))} (was ${raw(at(answer, "from"))})${suffix}`,
      );
      const warning = at(answer, "warning");
      if (typeof warning === "string") {
        yield* Console.error(`warning: ${shown(warning)}`);
      }
    } else {
      return yield* die(`${address} refused ${model}: ${raw(at(answer, "reason"))}`);
    }
  }),
).pipe(
  Command.withShortDescription("Switch models for a Pi desk, background Shep or native Linux Pi builder or judge"),
  Command.withDescription(
    `Switch at idle, after tool calls or during a quota pause. Builders and judges require native Pi on Linux.
For a background Shep, use the worker name or address from bercail shep bg.
The same outcomes and exit codes apply: 0 switched, 1 refused or unknown_outcome, 2 bad model format.
If the desk cannot save the switch for restart or restore, the command warns on stderr and still exits 0.
Without a matching reply the switch can still happen. Check the bercail.model label with hc get DESK --json.`,
  ),
);

const ANSWER_USAGE =
  "usage: bercail desk prompt DESK | desk answer DESK yes|no --prompt ID [--reason TEXT] [--dry-run]";

// _desk_shown: text as it may be shown, with no credential in a URL
// (scheme://user:pass@ becomes scheme://***@); cut, at most 500 characters
// (code points, as jq counts) for what is logged. jq's \s is Unicode's White_Space.
const CREDENTIAL = /([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/@\p{White_Space}]+@/gu;
const shown = (value: string, cut = false) => {
  const redacted = value.replaceAll(CREDENTIAL, "$1***@");
  const points = cut ? Array.from(redacted) : [];
  return (points.length > 500 ? `${points.slice(0, 500).join("")}…` : redacted).replace(/\n+$/, "");
};

// bash's [[:space:]] in a UTF-8 locale.
const SPACE = /[\t-\r \u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]/gu;

const object = (value: unknown): value is Schema.JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// _desk_pending: the prompt the guard of the desk at ADDRESS waits on, or
// nothing: only one written by that desk's own Pi, PID, counts.
const pendingPrompt = (state: string, address: string, pid: number) =>
  Effect.gen(function* () {
    const prompt = yield* parsed(yield* fileText(`${state}/desk-prompts/${address}.json`));
    return object(prompt) &&
      at(prompt, "address") === address &&
      at(prompt, "pid") === pid &&
      typeof at(prompt, "id") === "string"
      ? prompt
      : undefined;
  });

// git_backend_main: the main checkout of the repo DIR is in, by its real path, or nothing.
const mainCheckout = (dir: string) =>
  Effect.gen(function* () {
    const env = yield* (yield* Env).vars;
    const listed = yield* (yield* Proc).run("git", ["-C", dir, "worktree", "list", "--porcelain"], { env }).pipe(
      Effect.map((result) => result.stdout),
      Effect.orElseSucceed(() => ""),
    );
    const first =
      listed
        .split("\n")
        .find((line) => line.startsWith("worktree "))
        ?.slice("worktree ".length) ?? "";
    const fs = yield* FileSystem.FileSystem;
    const folder =
      first !== "" &&
      (yield* fs.stat(first).pipe(
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false),
      ));
    return folder ? yield* fs.realPath(first).pipe(Effect.option) : Option.none<string>();
  });

const prompt = Command.make("prompt", { desk: deskArg }, ({ desk }) =>
  Effect.gen(function* () {
    const { address, pid, state, entry } = yield* live(desk, "guard");
    const pending = yield* pendingPrompt(state, address, pid);
    if (pending === undefined) {
      return yield* die(`${desk} has no guard prompt waiting`);
    }
    // Its own keys keep their place; the record's issue and title come last.
    yield* Console.log(
      jqLine(
        Object.assign({}, pending, {
          command: shown(text(at(pending, "command"))),
          reason: shown(text(at(pending, "reason"))),
          issue: alt(at(entry, "issue")),
          issue_title: alt(at(entry, "issue_title")),
        }),
      ),
    );
  }),
).pipe(Command.withDescription("Print the guard prompt a desk waits on as JSON"));

// Answers the guard prompt a desk waits on through a file its guard reads, never
// by typing into it: ID must be the prompt read with desk prompt. One grammar, in
// this order, the one the guard reads too. One writer per desk at a time, under
// flock; the answer carries a nonce and the guard's receipt names it, so only the
// answer the guard took is logged on the desk's issue.
const answerArgs = {
  desk: deskArg,
  answer: Argument.Literals("answer", ["yes", "no"]),
  id: Flag.String("prompt").pipe(Flag.filter<string>(Boolean, () => "the prompt id")),
  why: Flag.String("reason").pipe(Flag.withDefault(undefined), Flag.withDescription("Required for no")),
  dry: Flag.Boolean("dry-run").pipe(Flag.withoutNegation, Flag.withDefault(false)),
};
const answer = Command.make("answer", answerArgs, ({ desk, answer, id, why, dry }) =>
  Effect.gen(function* () {
    if (answer === "no" && (why ?? "").replaceAll(SPACE, "") === "") {
      return yield* usage("error: a no needs --reason: the desk shows it to its agent");
    }
    // Effect allows options in any order. The guard's decision is for exactly this argv.
    const args = yield* (yield* Stdio.Stdio).args;
    const expected = ["desk", "answer", desk, answer, "--prompt", id];
    if (why !== undefined) {
      expected.push("--reason", why);
    }
    if (dry) {
      expected.push("--dry-run");
    }
    if (!ADDRESS.test(desk) || args.length !== expected.length || expected.some((word, i) => args[i] !== word)) {
      return yield* usage(`bercail desk answer: ${ANSWER_USAGE}`);
    }
    const reason = shown(why ?? "");
    const { address, pid, state, entry } = yield* live(desk, "guard");
    const pending = yield* pendingPrompt(state, address, pid);
    if (pending === undefined || raw(at(pending, "id")) !== id) {
      return yield* die(`the prompt you read is gone; bercail desk prompt ${desk} shows the one waiting now`);
    }
    const word = answer === "yes" ? "Yes" : "No";
    const tool = text(at(pending, "tool"));
    const issue = text(at(entry, "issue"));
    if (dry) {
      const title = text(at(entry, "issue_title"));
      const job = issue === "" ? "" : ` (${issue}${title === "" ? "" : `: ${title}`})`;
      yield* Console.log(
        `Answer ${word} to desk ${address}'s guard prompt${job}: ${shown(text(at(pending, "reason")))}`,
      );
      yield* Console.log(`Its ${tool}: ${shown(text(at(pending, "command")))}`);
      if (answer !== "yes") {
        yield* Console.log(`Why: ${reason}`);
      }
      return;
    }
    // Whole seconds; bash's arithmetic took no other number. Before anything is written.
    const given = (yield* variable("BERCAIL_DESK_ANSWER_WAIT")) ?? "5";
    if (!/^[0-9]+$/.test(given)) {
      return yield* die(`BERCAIL_DESK_ANSWER_WAIT is whole seconds, not ${given}`);
    }
    const flock = yield* (yield* Which).find("flock");
    if (Option.isNone(flock)) {
      return yield* die(
        "bercail desk answer needs flock, so two answers to one desk never cross (util-linux on Linux, brew install flock on macOS)",
      );
    }
    const dir = `${state}/desk-prompts`;
    yield* holdFlock(flock.value, `${dir}/${address}.answer.lock`, "-n").pipe(
      Effect.catchTags({
        FlockOpen: () => die(`cannot write to ${dir}`),
        FlockFailed: () =>
          die(
            `another answer to desk ${address} waits for its guard; bercail desk prompt ${desk} shows what waits now`,
          ),
      }),
    );
    const file = `${dir}/${address}.answer.json`;
    const nonce = randomBytes(16).toString("hex");
    const reply = `${dir}/${address}.done-${nonce}.json`;
    // mktemp's private file beside the answer, renamed into place whole.
    const suffix = (yield* Random.nextIntBetween(0, 36 ** 6, { halfOpen: true })).toString(36).padStart(6, "0");
    const tmp = `${dir}/.${address}.answer.${suffix}`;
    // Made empty first, so it is ours; then a failed write or rename removes it.
    yield* writeText(tmp, "", { mode: 0o600, flag: "wx" }).pipe(Effect.catch(() => die(`cannot write to ${dir}`)));
    yield* writeText(tmp, `${jqLine({ id, answer, reason, nonce })}\n`).pipe(
      Effect.andThen(rename(tmp, file)),
      Effect.catch(() => remove(tmp).pipe(Effect.ignore, Effect.andThen(die(`cannot write to ${dir}`)))),
    );
    // _desk_receipt: the guard's receipt for this writer's answer, or nothing yet.
    const receipt = Effect.map(Effect.flatMap(fileText(reply), parsed), (got) =>
      at(got, "id") === id && at(got, "nonce") === nonce ? got : undefined,
    );
    const poll = (times: number) =>
      Effect.gen(function* () {
        for (let i = 0; i < times; i++) {
          const got = yield* receipt;
          if (got !== undefined) {
            return got;
          }
          yield* Effect.sleep("200 millis");
        }
        return undefined;
      });
    let got = yield* poll(Number(given) * 5);
    if (got === undefined) {
      // Withdraw it: no other writer holds the lock, so a rename that works takes back
      // our own answer, which the guard never had.
      const withdrawn = `${dir}/.${address}.withdrawn.${nonce}`;
      if (Option.isSome(yield* rename(file, withdrawn).pipe(Effect.option))) {
        yield* remove(withdrawn).pipe(Effect.ignore);
        return yield* die(`desk ${address} did not take the answer: its prompt may have closed. Nothing was answered.`);
      }
      got = yield* poll(5);
      if (got === undefined) {
        return yield* die(
          `desk ${address} took the answer but did not say what became of it; the outcome is unknown: hc read ${address} shows it.`,
        );
      }
    }
    yield* removeFile(reply);
    if (raw(at(got, "status")) !== "taken") {
      return yield* die(`desk ${address} refused the answer: ${raw(alt(at(got, "why"), "no reason given"))}`);
    }
    const command = shown(text(at(pending, "command")), true);
    yield* Console.log(`${address} answered ${word}: ${command}`);
    if (issue === "") {
      yield* Console.error(`warning: desk ${address} has no issue in its record, so the answer is logged nowhere`);
      return;
    }
    const line = `bercail desk answer: answered ${word} to desk ${address}'s guard prompt "${shown(text(at(pending, "reason")), true)}" (its ${tool}: ${command})${reason === "" ? "" : `: ${shown(reason, true)}`}`;
    const cwd = text(at(entry, "cwd"));
    const main = yield* mainCheckout(cwd);
    if (Option.isNone(main)) {
      return yield* die(
        `answered, but ${cwd} is no git checkout, so nothing went on ${issue}; log it there by hand: ${line}`,
      );
    }
    if (issue.startsWith("trail:")) {
      yield* commentTrail(Option.some(main.value), issue, Effect.succeed(line)).pipe(
        Effect.catch(() =>
          die(
            `answered, but bercail could not comment on ${issue} in ${main.value}; log it by hand: printf '%s' ${quoted(line)} | bercail job comment ${issue} --repo ${main.value}`,
          ),
        ),
      );
      return;
    }
    const env = { ...bdChildEnv(yield* (yield* Env).vars), PWD: main.value };
    const commented = yield* (yield* Proc)
      .run("bd", ["comment", issue, line], { cwd: main.value, env, silent: true })
      .pipe(Effect.option);
    if (Option.isNone(commented) || commented.value.exitCode !== 0) {
      return yield* die(
        `answered, but bd could not comment on ${issue} in ${main.value}; log it by hand: (cd ${main.value} && bd comment ${issue} ${quoted(line)})`,
      );
    }
  }).pipe(Effect.scoped),
).pipe(Command.withDescription("Answer the guard in this order: DESK yes|no --prompt ID [--reason TEXT] [--dry-run]"));

// Field 22 of /proc/PID/stat, the Pi's start time in clock ticks, or nothing:
// PID as hc wrote it, digits only (bash's ^[0-9]+$), which must name a process.
const startTicks = (pid: string) =>
  /^(0|[1-9][0-9]*)$/.test(pid)
    ? Processes.pipe(
        Effect.flatMap((processes) => processes.startTicks(Number(pid))),
        Effect.map((ticks) => ticks ?? ""),
        Effect.orElseSucceed(() => ""),
      )
    : Effect.succeed("");

// A file's bytes: "absent" when nothing is there (a dangling link too),
// undefined when it is there and cannot be read.
const fileBytes = (path: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) => fs.readFile(path)),
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed("absent" as const),
    ),
    Effect.orElseSucceed(() => undefined),
  );

// Bytes as jq reads them, readFileString's UTF-8: jqRead's reading, or "absent" or undefined as they were.
const jqBytes = (bytes: Effect.Success<ReturnType<typeof fileBytes>>) =>
  typeof bytes === "object" ? jqRead(new TextDecoder().decode(bytes)) : bytes;

// A file the refusal reads, as jq reads it: "absent" when nothing is there
// (a dangling link too), else jqRead's reading, undefined when it is there
// and cannot be read.
const jqFile = (path: string) => fileBytes(path).pipe(Effect.map(jqBytes));

// An optional file's value: null when it is absent or holds nothing,
// undefined when jq would not read it as one JSON text, which is never read as
// no file.
// MAX_ARG_STRLEN: the longest one argument Linux passes to a program, its NUL included.
const ARG_MAX = 128 * 1024;

// An hc terminal's address, as hc writes one.
const ADDRESS = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;

// A read's size as one argument: jq -c's line, or its tokens when longer.
const argBytes = (read: { readonly value: unknown; readonly tokens: string }) =>
  Math.max(Buffer.byteLength(jqLine(read.value)), Buffer.byteLength(read.tokens));

const optional = (read: Effect.Success<ReturnType<typeof jqFile>>) =>
  read === "absent" || read === null ? null : read?.value;

// The *.json names in folder DIR, hidden ones aside, as bash's glob found
// them: none when DIR is no folder, undefined when it is one that cannot be
// listed and searched, or a name in it is not UTF-8. By their bytes: such a
// name would read as another's (U+FFFD), and the file never opened could be
// the one that counts.
const jsonNamesIn = (dir: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const folder = yield* fs.stat(dir).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(false),
      ),
      Effect.orElseSucceed(() => undefined),
    );
    if (folder !== true) {
      return folder === false ? [] : undefined;
    }
    const listed = yield* Effect.tryPromise(() => readdir(dir, { encoding: "buffer" })).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    const names = listed?.every((bytes) => isUtf8(bytes)) ? listed.map((bytes) => bytes.toString()) : undefined;
    const open = yield* Effect.tryPromise(() => access(dir, constants.R_OK | constants.X_OK)).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    return names === undefined || !open
      ? undefined
      : names.filter((n) => n.endsWith(".json") && !n.startsWith(".")).toSorted();
  });

// The follow-ups that wait in DIR for a desk's Pi: those it delivers as
// "queued", none when there is no DIR, or -1 when they cannot be read: a
// folder it cannot list and search, a file it listed but cannot open (a
// dangling link, gone since) or jq would not read as one JSON text, a value
// that is not an object.
const queuedIn = (dir: string) =>
  Effect.gen(function* () {
    const names = yield* jsonNamesIn(dir);
    if (names === undefined) {
      return -1;
    }
    let queued = 0;
    for (const name of names) {
      const read = yield* jqFile(`${dir}/${name}`);
      if (read === "absent" || read === undefined || (read !== null && read.value !== null && !object(read.value))) {
        return -1;
      }
      queued += at(read?.value, "delivery") === "queued" ? 1 : 0;
    }
    return queued;
  });

// _desk_restart_refusal: why the desk in TERMINAL (hc get) may not be restarted
// now, or nothing: it must be idle and run the Pi its record names (by start
// time too, when the record has it), with no follow-up or model switch waiting
// for that Pi, and, where its desk extension says so (runtime/PID.json), no
// unsent text or queued messages in its last second. An older extension says
// nothing. A flag that is not text fails it, as it failed bash's jq. A model
// switch or runtime report jq would not read as one JSON text is refused:
// bash stopped on two, and read one cut off as none. PID: the terminal's, from pidOf.
const refusal = (state: string, terminal: unknown, pid: string) =>
  Effect.gen(function* () {
    // Text, as hc writes it: a number could round to another desk's files.
    const named = at(terminal, "address");
    if (typeof named !== "string") {
      return "its desk record does not name the Pi running there";
    }
    const address = named;
    const ticks = yield* startTicks(pid);
    const recordRead = yield* jqFile(`${state}/desk-sessions/${address}.json`);
    const found = optional(recordRead);
    const r = object(found) ? found : null;
    const q = yield* queuedIn(`${state}/desk-follow-ups/${address}`);
    const switchRead = yield* jqFile(`${state}/desk-commands/${address}.json`);
    const switched = optional(switchRead);
    const m = object(switched) ? switched : null;
    const reportRead = yield* jqFile(`${state}/runtime/${pid}.json`);
    const reported = optional(reportRead);
    const rt =
      object(reported) && jqText(at(reported, "pid")) === pid && at(reported, "start_ticks") === ticks
        ? reported
        : null;
    // Bash passed each of these to jq as one argument (--argjson): past Linux's
    // limit for one, jq never ran and nothing was ended. Measured as jq -c writes
    // it, or by its tokens when they are longer.
    const passed = [r === null ? null : recordRead, m === null ? null : switchRead, rt === null ? null : reportRead];
    if (passed.some((read) => typeof read === "object" && read !== null && argBytes(read) >= ARG_MAX)) {
      return "its desk record, model switch or runtime report is too long to check; restart it by hand";
    }
    const labels = at(terminal, "labels");
    const s = alt(at(at(terminal, "status"), "state"), "unknown");
    const later = `bercail desk restart ${jqText(at(terminal, "address"))} once it is idle`;
    const args = at(r, "args");
    const why = () => {
      if (at(terminal, "state") !== "live" || at(labels, "bercail.role") !== "agent") {
        return "it is not a live desk (label bercail.role=agent)";
      }
      if (at(labels, "bercail.shep") === "bg") {
        return "it is a background Shep: let it report, then start a new one with bercail shep bg";
      }
      if (at(terminal, "keep") !== true) {
        return "hc does not keep it, so ending its Pi would end the desk";
      }
      if (s === "error") {
        return `it stopped with an error; inspect it with hc read ${address}`;
      }
      if (s !== "idle" && s !== "done") {
        return `it is ${jqText(s)}; ${later}`;
      }
      if (
        at(r, "harness") !== "pi" ||
        !samePid(r, terminal) ||
        // The session and space as Pi's extension writes them, text: a number would
        // be compared as a double, and could take another session's transcript or
        // another space's desk for this one.
        typeof at(r, "session") !== "string" ||
        at(r, "session") === "" ||
        typeof at(r, "space") !== "string" ||
        at(r, "space") !== at(labels, "bercail.space") ||
        ticks === "" ||
        (alt(at(r, "start_ticks")) !== "" && at(r, "start_ticks") !== ticks)
      ) {
        return "its desk record does not name the Pi running there";
      }
      if (items(args).some(apiKey)) {
        return "its flags hold an API key, which the resume line would pass to hc; restart it by hand";
      }
      if (q < 0) {
        return "its follow-ups cannot be read";
      }
      if (q > 0) {
        return `a follow-up waits for its Pi; ${later}`;
      }
      if (switched === undefined) {
        return "its model switch cannot be read";
      }
      if (same(at(m, "pid"), at(terminal, "pid"))) {
        return `a model switch waits for its Pi; ${later}`;
      }
      if (reported === undefined) {
        return "its runtime report cannot be read";
      }
      if (at(rt, "draft") === true) {
        return "its editor holds text not sent yet";
      }
      if (at(rt, "pending") === true || at(rt, "idle") === false) {
        return `Pi has messages queued; ${later}`;
      }
      return undefined;
    };
    return yield* jq(why).pipe(Effect.map((reason) => (reason === undefined ? undefined : raw(reason))));
  });

// hc ARGS's exit status, its output's bytes and their reading by jqRead, or
// no status when it could not run or ran past WAIT seconds, when it is killed
// with its group.
const hcAsk = (args: ReadonlyArray<string>, wait: number) =>
  Effect.gen(function* () {
    const hc = (yield* variable("HC_BIN")) || "hc";
    const env = yield* (yield* Env).vars;
    const got = yield* (yield* Proc)
      .run(hc, args, { env, timeout: wait * 1000, killGroup: true, stdoutEncoding: "latin1" })
      .pipe(Effect.option);
    const bytes = Buffer.from(Option.isSome(got) ? got.value.stdout : "", "latin1");
    return {
      code: Option.isSome(got) ? got.value.exitCode : undefined,
      bytes,
      read: jqRead(new TextDecoder().decode(bytes)),
    };
  });

// [[ -d PATH ]].
const isFolder = (path: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) => fs.stat(path)),
    Effect.map((info) => info.type === "Directory"),
    Effect.orElseSucceed(() => false),
  );

// given_shell: hc gave the desk its shell in place, a live terminal at its own interactive shell.
const givenShell = (terminal: unknown) =>
  at(terminal, "state") === "live" &&
  (at(terminal, "reason") ?? null) === null &&
  (at(terminal, "pid") ?? null) !== null &&
  atShell(terminal);

// hc get's text, read whole as jq reads it. Text jq stops on stopped bash
// under set -e, with nothing more said; no text at all, which bash carried on
// with until it found no record, stops here too.
const whole = (read: ReturnType<typeof jqRead>) =>
  read === undefined || read === null ? Effect.fail(new Failed()) : Effect.succeed(read);

// The terminal's pid as written, never as a number: _desk_start_ticks took
// only digits, so 42.0, 4.2e1 and "42" name no Pi.
const pidOf = (read: { readonly pid?: string | undefined }) => read.pid ?? "";

// Whole seconds from NAME, else FALLBACK, up to 999999 and written as
// decimal: bash's arithmetic read 08 as octal and stopped, and a number past a
// double's range is no time limit at all.
const seconds = (name: string, fallback: string) =>
  Effect.gen(function* () {
    const given = (yield* variable(name)) ?? fallback;
    if (!/^(0|[1-9][0-9]{0,5})$/.test(given)) {
      return yield* die(`${name} is whole seconds from 0 to 999999, not ${given}`);
    }
    return Number(given);
  });

// The resume line is written in bash's quoting (printf %q). bash reads it as
// written. Another shell (zsh, fish, ksh, dash) gets it only when every word is
// plain ASCII from a set no shell quotes or expands: no space, backslash, quote
// or $, and no %, ~ or = to start it (fish reads %self as its pid, zsh =cmd as a
// path). A deliberately narrow gate: a word such as café, which every shell
// passes as it is, still keeps the line from that shell.
const PLAIN = /^[A-Za-z0-9_/.,:@+-][A-Za-z0-9_/.,:@+=%~-]*$/;
const plainWords = (line: string) =>
  line
    .split(" && ")
    .flatMap((part) => part.split(" "))
    .every((word) => PLAIN.test(word));
// The program ARGV starts, by its file's name: -bash, a login bash, is bash.
const program = (argv: unknown) =>
  Array.isArray(argv) && typeof argv[0] === "string" ? (argv[0].replace(/^-/, "").split("/").at(-1) ?? "") : "";
// A foreground bash, by both its name and its argv.
const isBash = (terminal: unknown) => {
  const fg = at(terminal, "foreground");
  return at(fg, "name") === "bash" && program(at(fg, "argv")) === "bash";
};
const shellReads = (line: string, terminal: unknown) => isBash(terminal) || plainWords(line);
// Why a line that is not all plain words is not typed into SHELL.
const notPlain = (shell: string) =>
  `its shell (${shell === "" ? "unknown" : shell}) is not bash, and its resume line is not all plain ASCII words`;

// hc send ADDRESS LINE, killed with its group past WAIT seconds, hc's stderr
// shown: whether it typed the line.
const hcSend = (address: string, line: string, wait: number) =>
  Effect.gen(function* () {
    const hc = (yield* variable("HC_BIN")) || "hc";
    const env = yield* (yield* Env).vars;
    const sent = yield* (yield* Proc)
      .run(hc, ["send", address, line], { env, timeout: wait * 1000, killGroup: true })
      .pipe(Effect.option);
    if (Option.isSome(sent) && sent.value.stderr !== "") {
      yield* Console.error(sent.value.stderr.replace(/\n$/, ""));
    }
    return Option.isSome(sent) && sent.value.exitCode === 0;
  });

// A process with the file open may just be waiting (MODE ends in *). Ask
// lslocks for an actual holder, not the pid of the flock child that exited.
const lockHolder = (file: string) =>
  Effect.gen(function* () {
    const result = yield* (yield* Proc).run("lslocks", ["-J", "-u", "-o", "PID,COMMAND,PATH,TYPE,MODE"], {
      timeout: 1000,
    });
    const locks = result.exitCode === 0 ? at(yield* parsed(result.stdout), "locks") : undefined;
    if (!Array.isArray(locks)) {
      return undefined;
    }
    const path = yield* realPath(file);
    const held: unknown = locks.find(
      (row) =>
        at(row, "path") === path && at(row, "type") === "FLOCK" && ["READ", "WRITE"].includes(text(at(row, "mode"))),
    );
    const pid = at(held, "pid");
    const command = text(at(held, "command"));
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) {
      return undefined;
    }
    // Both verbs can show up as node. Recognize bin/bercail's argument tail
    // without printing arbitrary process arguments.
    const proc = (yield* variable("BERCAIL_PROC_DIR")) ?? "/proc";
    const line = yield* fileText(`${proc}/${pid}/cmdline`);
    if (line.endsWith("\0desk\0restore\0") || line.endsWith("\0desk\0restore\0--\0")) {
      return `desk restore (pid ${pid})`;
    }
    const desk = line.split("\0").at(-2);
    if (
      desk &&
      ADDRESS.test(desk) &&
      (line.endsWith(`\0desk\0restart\0${desk}\0`) || line.endsWith(`\0desk\0restart\0--\0${desk}\0`))
    ) {
      return `desk restart ${desk} (pid ${pid})`;
    }
    return /^[\w.+-]+$/.test(command) ? `${command} (pid ${pid})` : `pid ${pid}`;
  }).pipe(Effect.orElseSucceed(() => undefined));

// Restarts of different desks can overlap. Give the first one time to finish
// before the second checks its desk again. A restore still refuses at once.
const RESTART_LOCK_WAIT = 6;
const restoreLock = (restartName?: string) =>
  Effect.gen(function* () {
    const restoring = restartName === undefined;
    const prefix = restoring ? "" : `${restartName} is not restarted: `;
    const flock = yield* (yield* Which).find("flock");
    if (Option.isNone(flock)) {
      return yield* die(
        restoring
          ? `bercail desk restore needs flock, so a restore and a restart never type into one desk at once ${FLOCK_FIX}`
          : `${prefix}bercail desk restart needs flock, so a restart and a restore never type into one desk at once ${FLOCK_FIX}`,
      );
    }
    const dir = (yield* variable("XDG_RUNTIME_DIR")) ?? (yield* variable("TMPDIR")) ?? "/tmp";
    const file = `${dir}/bercail-desk-restore.lock`;
    const lock = restoring ? holdFlock(flock.value, file, "-n") : holdFlock(flock.value, file, "-x", RESTART_LOCK_WAIT);
    const result = yield* Effect.result(lock);
    if (result._tag === "Success") {
      return;
    }
    const error = result.failure;
    if (error._tag === "FlockOpen" || !error.busy) {
      return yield* die(`${prefix}${error.message}`);
    }
    if (restoring) {
      yield* Console.error("warning: another desk restore is running");
      return yield* new Failed();
    }
    const holder = yield* lockHolder(file);
    return yield* die(
      holder === undefined
        ? `${prefix}could not take ${file} within ${RESTART_LOCK_WAIT}s; holder unknown; try again`
        : `${prefix}${holder} holds ${file}; try again when it ends`,
    );
  });

// Where flock comes from.
const FLOCK_FIX = "(util-linux on Linux, brew install flock on macOS)";

// Ends an idle desk's Pi and starts Pi again on its session in the same
// terminal, so it loads the code bercail update installed. SIGKILL, not TERM:
// Pi takes TERM as a quit and exits 0, which finishes the terminal; a death by
// signal makes hc give a kept terminal a shell in place, its labels kept, and
// that shell gets the restore's resume line. Done only once the new Pi's desk
// extension wrote the record for that session file; the restore's lock is held
// till then, so a restore and a restart never both type into a shell.

const restart = Command.make("restart", { desk: deskArg }, ({ desk }) =>
  Effect.gen(function* () {
    // How long it waits for hc to give the desk its shell, then for the new Pi;
    // and how long one hc get may take: a core that stops answering must not
    // hold up bercail update. Before anything is asked.
    const wait = yield* seconds("BERCAIL_DESK_RESTART_WAIT", "60");
    const hcWait = yield* seconds("BERCAIL_DESK_RESTART_HC_WAIT", "10");
    const paths = yield* Paths;
    const state = paths.bstackState ?? paths.state;
    // _desk_restart_get: hc get's text, whether it answered or not, as $( ) keeps it, read by jqRead.
    const get = (name: string) =>
      hcAsk(["get", name, "--json"], hcWait).pipe(Effect.map(({ code, read }) => ({ answered: code === 0, read })));
    const first = yield* get(desk);
    if (!first.answered) {
      return yield* die(`no live terminal ${desk} (hc ls lists them)`);
    }
    let look = yield* whole(first.read);
    let terminal = look.value;
    // The address names the record, the follow-ups and the terminal hc is asked
    // for: text, as hc writes it, never a number a double could round to another desk's.
    const address = at(terminal, "address");
    if (typeof address !== "string" || !ADDRESS.test(address)) {
      return yield* new Failed();
    }
    const labels = at(terminal, "labels");
    const issue = alt(at(labels, "bercail.issue"));
    const title = alt(at(labels, "bercail.issue_title"));
    if (!same(issue, "") && !same(title, "") && typeof title !== "string") {
      return yield* new Failed();
    }
    const name = raw(
      `desk ${jqText(at(terminal, "address"))}${same(issue, "") ? "" : ` (${jqText(issue)}${same(title, "") ? "" : `: ${jqText(title)}`})`}`,
    );
    let why = yield* refusal(state, terminal, pidOf(look));
    if (why !== undefined) {
      return yield* die(`${name} is not restarted: ${why}`);
    }
    const pid = pidOf(look);
    const file = `${state}/desk-sessions/${address}.json`;
    // Its tokens too, which the second look compares: jq -c's line, as bash did, never a double's.
    const kept = jqRead(yield* fileText(file));
    if (kept === null || kept === undefined) {
      return yield* die(`${name} is not restarted: cannot read ${file}`);
    }
    const record = kept.value;
    const session = raw(at(record, "session"));
    // The folder and the pi are paths the resume line runs in and runs: text, never
    // a number made into one.
    // One name for the folder: the one checked here is the one the resume line
    // goes to, so a name $( ) would change (a line break at its end) is refused.
    const cwd = at(record, "cwd");
    if (
      typeof cwd !== "string" ||
      raw(cwd) !== cwd ||
      ((at(record, "pi") ?? "") !== "" && typeof at(record, "pi") !== "string")
    ) {
      return yield* die(`${name} is not restarted: its desk record does not name the Pi running there`);
    }
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* isFolder(cwd))) {
      return yield* die(`${name} is not restarted: its folder ${cwd} is gone`);
    }
    // The pi the desk ran, not the new shell's: its rc files may put another first.
    // Its record names it; for a record from before that, the PATH its Pi started
    // with finds it, from its folder.
    let pi = text(at(record, "pi"));
    if (pi === "") {
      const proc = (yield* variable("BERCAIL_PROC_DIR")) ?? "/proc";
      const environ = yield* fs.readFile(`${proc}/${pid}/environ`).pipe(Effect.option);
      const path = Option.isSome(environ)
        ? (Buffer.from(environ.value)
            .toString()
            .replaceAll("\0", "\n")
            .split("\n")
            .find((line) => line.startsWith("PATH="))
            ?.slice("PATH=".length) ?? "")
        : "";
      // type -P pi on that PATH, from the desk's folder: a relative entry is its folder's.
      const lookup = whichFrom({
        dirs: path.split(":").map((dir) => dir || "."),
        names: (command) => [command],
        join: (dir, file) => `${dir.startsWith("/") ? "" : `${cwd}/`}${dir}${dir.endsWith("/") ? "" : "/"}${file}`,
        hasFolder: () => false,
        runs,
      });
      pi =
        path === ""
          ? ""
          : Option.getOrElse(yield* Which.use((which) => which.find("pi")).pipe(Effect.provide(lookup)), () => "");
    }
    const pick = yield* piPick(cwd, pi, "its record names no pi, and the PATH its Pi started with finds none");
    if (!pick.ok) {
      return yield* die(`${name} is not restarted: ${pick.note}`);
    }
    if (pick.note !== "") {
      yield* Console.error(`warning: ${name}: ${pick.note}`);
    }
    const command = yield* resumeCommand(record, pick.pi, "restart").pipe(
      Effect.catchTag("Unbuildable", (unbuildable) => die(unbuildable.why)),
    );
    // hc send takes the line as one argument: past Linux's limit for one
    // (MAX_ARG_STRLEN, 128 KiB with its NUL) the send fails, and it must fail
    // here, before the kill, not after it, as it did in bash.
    if (Buffer.byteLength(command) >= ARG_MAX) {
      return yield* die(`${name} is not restarted: its resume line is too long to type; restart it by hand`);
    }
    // The shell hc gives back once the Pi ends is the one it started the
    // terminal with: a line it would read otherwise is refused before the kill.
    const unread = (look: unknown) =>
      plainWords(command) || program(at(look, "argv")) === "bash"
        ? undefined
        : `${notPlain(program(at(look, "argv")))}; restart it by hand`;
    if (unread(terminal) !== undefined) {
      return yield* die(`${name} is not restarted: ${unread(terminal)}`);
    }
    // The restore types into bare desk shells too: one at a time.
    yield* restoreLock(name);
    // Again, just before the kill: the same Pi on the same session, still idle.
    const again = yield* get(address);
    if (!again.answered) {
      return yield* die(`hc did not answer; ${name} is left alone`);
    }
    look = yield* whole(again.read);
    terminal = look.value;
    // The same desk: its files were checked by the first look's address.
    if (at(terminal, "address") !== address) {
      return yield* new Failed();
    }
    why = yield* refusal(state, terminal, pidOf(look));
    if (why === undefined && (pidOf(look) !== pid || jqRead(yield* fileText(file))?.tokens !== kept.tokens)) {
      why = "its Pi or session changed since bercail first looked";
    }
    why ??= unread(terminal);
    if (why !== undefined) {
      return yield* die(`${name} is not restarted: ${why}`);
    }
    const killed = yield* Effect.sync(() => {
      try {
        return process.kill(Number(pid), "SIGKILL");
      } catch {
        return false;
      }
    });
    if (!killed) {
      return yield* die(`could not end ${name}'s Pi (pid ${pid})`);
    }
    let last: unknown = terminal;
    for (let i = 0; i < wait * 5; i++) {
      const got = yield* get(address);
      last = got.read?.value;
      if (got.answered && last !== undefined && (at(last, "state") !== "live" || givenShell(last))) {
        break;
      }
      yield* Effect.sleep("200 millis");
    }
    if (last === undefined || !givenShell(last)) {
      return yield* die(
        `${name}'s Pi ended, but hc gave it no shell; start it again: Ctrl+Shift+A in its space, then /resume session ${session}`,
      );
    }
    // The shell it was given, read again: one that would read the line otherwise gets none.
    if (!shellReads(command, last)) {
      return yield* die(
        `${name}'s Pi ended, but ${notPlain(program(at(at(last, "foreground"), "argv")))}; start it again: /resume session ${session}`,
      );
    }
    if (!(yield* hcSend(address, command, wait))) {
      return yield* die(
        `${name} is at a shell, but bercail could not type its resume line; start it again: /resume session ${session}`,
      );
    }
    // A session Pi never wrote (no message yet) has nothing to reopen, so another file for it is fine.
    const written = Option.isSome(yield* sessionFile(record).pipe(Effect.orElseSucceed(() => Option.none())));
    let opened = false;
    for (let i = 0; i < wait * 5 && !opened; i++) {
      const n = jqRead(yield* fileText(file)) ?? undefined;
      const got = n === undefined ? undefined : yield* get(address);
      const t = got?.answered === true ? (got.read ?? undefined) : undefined;
      opened =
        n !== undefined &&
        t !== undefined &&
        samePid(n.value, t.value) &&
        !same(at(n.value, "pid"), at(record, "pid")) &&
        at(t.value, "state") === "live" &&
        samePid(at(t.value, "foreground"), t.value) &&
        alt(at(n.value, "start_ticks")) !== "" &&
        at(n.value, "session") === at(record, "session") &&
        (!written || at(n.value, "session_file") === at(record, "session_file"));
      if (!opened) {
        yield* Effect.sleep("200 millis");
      }
    }
    if (!opened) {
      return yield* die(`${name} got its resume line, but no new Pi opened its session; hc read ${address} shows why`);
    }
    yield* Console.log(`${name} restarted on session ${session}`);
  }).pipe(Effect.scoped),
).pipe(
  Command.withShortDescription("Restart an idle desk's Pi on its session, in its terminal"),
  Command.withDescription(
    `Restart Pi in the same terminal on the same session. The desk must be idle.
If it stopped with an error, inspect it with hc read DESK instead.
Wait up to 6s for another restart or restore to release the lock.
Restart and restore keep your model and thinking level, not a temporary stand-in.`,
  ),
);

// --- desk restore ---

// How long one hc call of the restore may take: a core that stops answering must not hold it.
const RESTORE_HC_WAIT = 10;
// How long a restore waits for hc to finish giving lost terminals their shells.
const RECOVERY_WAIT = 120;

// What stops a pass before it lists or types anything: hc that does not
// answer is never "gone", and a file that cannot be read is never "none".
const leftAlone = (why: string) =>
  Console.error(`warning: ${why}: desks left alone`).pipe(Effect.andThen(Effect.fail(new Failed())));

// $( )'s text of LINES: joined, with no line breaks at the end.
const joined = (lines: Array<string>) => lines.join("\n").replace(/\n+$/, "");

// A line break or NUL, which bash's line reads and $( ) would have split or dropped.
const BROKEN = /[\n\0]/;

// Each TEXT fits in one argument: bash passed it to jq as one.
const fits = (...texts: Array<string>) => texts.every((text) => Buffer.byteLength(text) < ARG_MAX);

// Every text in VALUE, its keys too, is well-formed Unicode: no lone surrogate.
const wellFormed = (value: unknown): boolean =>
  typeof value === "string"
    ? value.isWellFormed()
    : typeof value !== "object" ||
      value === null ||
      Object.entries(value).every(([k, v]) => k.isWellFormed() && wellFormed(v));

// A file's bytes or hc's answer, read as the restore names desks, sessions,
// spaces, folders and pis by: jqRead's reading, undefined when the bytes are
// not UTF-8 or a text in them is no Unicode (a lone surrogate, as \udc00).
// jq reads either as U+FFFD, so one transcript's id written by two writers (a
// claim's \udc00, a record's U+FFFD) was one session to bash and two to the port.
const sound = (bytes: Uint8Array | "absent" | undefined) => {
  if (typeof bytes !== "object") {
    return bytes;
  }
  const read = isUtf8(bytes) ? jqRead(new TextDecoder().decode(bytes)) : undefined;
  return read === undefined || read === null || wellFormed(read.value) ? read : undefined;
};

// The bytes jq 1.8 writes for a number written LITERAL, decNumber's
// scientific string: 1e2 as 1E+2, 1.0 as 1.0.
const decNumberBytes = (literal: string) => {
  const [, sign = "", whole = "", fraction = "", exponent = "0"] =
    /^(-?)([0-9]*)(?:\.([0-9]*))?(?:[eE]([-+]?[0-9]+))?$/.exec(literal) ?? [];
  const digits = `${whole}${fraction}`.replace(/^0+(?=.)/, "").length;
  const e = Number(exponent) - fraction.length;
  const adjusted = e + digits - 1;
  if (e <= 0 && adjusted >= -6) {
    return sign.length + (e === 0 ? digits : digits > -e ? digits + 1 : 2 - e);
  }
  return sign.length + digits + (digits > 1 ? 1 : 0) + 2 + String(Math.abs(adjusted)).length;
};

// The bytes of jq -c's line of {KEYS} from the object TEXT holds, or more:
// each number the longer of as jq 1.8 writes it, from its text (1.0 stays
// 1.0, where JSON.parse keeps 1), and as JSON.stringify does.
const keptBytes = (text: string, keys: ReadonlyArray<string>) => {
  const sizes = new WeakMap<WeakKey, Map<string, number>>();
  const top: unknown = JSON.parse(
    text,
    function (this: WeakKey, key: string, value: unknown, context?: { source?: string }) {
      let size: number;
      if (typeof value === "object" && value !== null) {
        const parts = [...(sizes.get(value) ?? new Map<string, number>())];
        const inner = Array.isArray(value)
          ? parts.map(([, bytes]) => bytes)
          : parts.map(([k, bytes]) => Buffer.byteLength(jqLine(k)) + 1 + bytes);
        size = 2 + inner.reduce((sum, bytes) => sum + bytes, 0) + Math.max(0, inner.length - 1);
      } else {
        const source = typeof value === "number" ? context?.source : undefined;
        size = Math.max(Buffer.byteLength(jqLine(value)), source === undefined ? 0 : decNumberBytes(source));
      }
      sizes.set(this, (sizes.get(this) ?? new Map<string, number>()).set(key, size));
      return value;
    },
  );
  const kept = typeof top === "object" && top !== null ? sizes.get(top) : undefined;
  const inner = keys.map((key) => Buffer.byteLength(jqLine(key)) + 1 + (kept?.get(key) ?? "null".length));
  return 2 + inner.reduce((sum, bytes) => sum + bytes, 0) + inner.length - 1;
};

// hc ls's entry: a state, and when it is live an address hc would write.
const listed = (terminal: unknown) => {
  const [state, address] = [at(terminal, "state"), at(terminal, "address")];
  return typeof state === "string" && (state !== "live" || (typeof address === "string" && ADDRESS.test(address)));
};

// _desk_shutdown_time: when the machine last went down, in Unix seconds: the
// previous boot's last journal line; with no journal, this boot's start, then
// now. Both are later than the shutdown, so they err toward leaving a desk alone.
const shutdownTime = Effect.gen(function* () {
  const env = yield* (yield* Env).vars;
  const journal = yield* (yield* Proc)
    .run("journalctl", ["-b", "-1", "-n", "1", "-o", "short-unix", "--no-pager", "-q"], { env })
    .pipe(
      Effect.map((got) => got.stdout),
      Effect.orElseSucceed(() => ""),
    );
  // cut -d. -f1, then $( ).
  const last = joined(journal.split("\n").map((line) => line.split(".")[0] ?? ""));
  if (/^[0-9]+$/.test(last)) {
    return Number(last);
  }
  const stat = yield* fileText("/proc/stat");
  // awk '/^btime/ { print $2 }'.
  const btime = joined(
    stat
      .split("\n")
      .filter((line) => line.startsWith("btime"))
      .map((line) => line.split(/[ \t]+/)[1] ?? ""),
  );
  return /^[0-9]+$/.test(btime) ? Number(btime) : Math.floor((yield* Clock.currentTimeMillis) / 1000);
});

// _desk_claim_sessions: the sessions live Pis claim in
// $XDG_RUNTIME_DIR/bercail/open-sessions/PID.json. A claim counts while its
// pid, written as digits, runs with the start ticks it wrote; one that names
// no pid or ticks names no process. One that cannot be read stops the restore,
// and so does a live one with no list of sessions: the extension writes one,
// [] for an ephemeral Pi. A claim's file name is only its path, as bash's glob
// gave it to jq, so a line break in it changes nothing.
const claimedSessions = Effect.gen(function* () {
  const runtime = (yield* variable("XDG_RUNTIME_DIR")) ?? "";
  const dir = `${runtime}/bercail/open-sessions`;
  const names = runtime === "" ? [] : yield* jsonNamesIn(dir);
  if (names === undefined) {
    return yield* leftAlone(`cannot read ${dir}`);
  }
  const sessions: Array<string> = [];
  for (const name of names) {
    const file = `${dir}/${name}`;
    const read = (yield* isFile(file)) ? sound(yield* fileBytes(file)) : "absent";
    if (read === undefined || (read !== "absent" && read !== null && read.value !== null && !object(read.value))) {
      return yield* leftAlone(`cannot read ${file}`);
    }
    if (read === "absent" || read === null || !object(read.value)) {
      continue;
    }
    const ticks = alt(at(read.value, "start_ticks"));
    if (alt(at(read.value, "pid")) === "" || ticks === "") {
      continue;
    }
    if (!/^[0-9]+$/.test(read.pid ?? "") || typeof ticks !== "string") {
      return yield* leftAlone(`cannot read ${file}`);
    }
    if ((yield* startTicks(read.pid ?? "")) === ticks) {
      const claimed = at(read.value, "sessions");
      const named = items(claimed).filter((s): s is string => typeof s === "string" && s !== "");
      // bash read them a line at a time: one over two lines was two sessions.
      if (!Array.isArray(claimed) || named.some((session) => BROKEN.test(session))) {
        return yield* leftAlone(`cannot read ${file}`);
      }
      sessions.push(...named);
    }
  }
  // jq -s 'unique''s list, as jq writes it, which bash passed jq as one argument.
  if (!fits(JSON.stringify([...new Set(sessions)], null, 2).replaceAll("\u007f", String.raw`\u007f`))) {
    return yield* leftAlone("the live claims are too long to check");
  }
  return sessions;
});

// ps -eo args=, a line to each process. A ps that cannot say is never "no
// process has it": the pass stops.
const processList = Effect.gen(function* () {
  const env = yield* (yield* Env).vars;
  const ps = yield* (yield* Proc).run("ps", ["-eo", "args="], { env }).pipe(Effect.option);
  if (Option.isNone(ps) || ps.value.exitCode !== 0) {
    return yield* leftAlone("ps did not answer");
  }
  return ps.value.stdout.split("\n");
});

// grep -qF: SESSION found in any process's arguments.
const inPs = (processes: ReadonlyArray<string>, session: string) =>
  session !== "" && processes.some((line) => line.includes(session));

// A record's fields the restore names a session, a space, a folder or a pi
// by: text or nothing, never a number a double could make another's.
const TEXT_FIELDS = ["address", "session", "space", "cwd", "pi"];

// What bash's gather kept of hc get's answer.
const KEPT = ["state", "reason", "reported", "pid", "foreground", "labels", "records"];

// hc get's answer for the terminal at ASKED, listed or named by a record: an
// object with a text state that names ASKED as its address. hc takes a name
// for an address, so a record named for one could reach another desk's
// terminal; an answer that names none proves no terminal, as hc names it in each.
// Where at_shell compares its pids (it is not recovering), the terminal's is
// plain digits and its foreground's plain digits or none, which jq's == and
// samePid read alike.
const answered = (shown: unknown, asked: string) => {
  if (!object(shown) || typeof at(shown, "state") !== "string") {
    return false;
  }
  if (at(shown, "address") !== asked) {
    return false;
  }
  const foreground = at(shown, "foreground") ?? null;
  if ((at(shown, "reason") ?? null) !== null || foreground === null) {
    return true;
  }
  return (at(shown, "pid") ?? null) !== null && plainPid(shown) && plainPid(foreground);
};

// How many of BYTES $( ) keeps: all but the line breaks at their end.
const untrailed = (bytes: Uint8Array) => {
  let end = bytes.length;
  while (bytes[end - 1] === 0x0a) {
    end -= 1;
  }
  return end;
};

// hc get ADDRESS, as the restore reads it: the terminal, null when hc has none
// (exit 3), or the pass stops. SECOND: the look just before a line is typed,
// whose whole answer bash passed jq as one argument, its trailing line breaks
// cut by $( ); the gather passed the fields it kept.
const getTerminal = (address: string, second = false) =>
  Effect.gen(function* () {
    const got = yield* hcAsk(["get", address, "--json"], RESTORE_HC_WAIT);
    const reply = got.code === 0 ? sound(got.bytes) : undefined;
    const shown = typeof reply === "object" ? reply?.value : undefined;
    if (got.code !== 3 && (got.code !== 0 || !answered(shown, address))) {
      return yield* leftAlone("hc did not answer");
    }
    const terminal = got.code === 0 ? shown : null;
    if (
      terminal !== null &&
      (keptBytes(new TextDecoder().decode(got.bytes), KEPT) >= ARG_MAX || (second && untrailed(got.bytes) >= ARG_MAX))
    ) {
      return yield* leftAlone(`hc's answer for ${address} is too long to check`);
    }
    return terminal;
  });

// The record at ADDRESS in DIR, read whole, as jq reads it: none when there is
// none or it holds nothing, else it and its mtime (Unix seconds). One that
// cannot be read, or that bash could not have passed jq whole, stops the pass.
// Each field as the record writes it: text by then. The folder and the pi as
// $( ) gave them to bash, and the session as its line read did. A record names
// its desk, as the desk agent writes it and checks it on a resume: this
// address, and a space.
const recordAt = (dir: string, address: string) =>
  Effect.gen(function* () {
    const file = `${dir}/${address}.json`;
    const bytes = (yield* isFile(file)) ? yield* fileBytes(file) : "absent";
    const read = sound(bytes);
    const record = read === "absent" || read === null ? null : read?.value;
    if (record === null) {
      return undefined;
    }
    const fs = yield* FileSystem.FileSystem;
    const mtime = Option.flatMap(yield* fs.stat(file).pipe(Effect.option), (info) => info.mtime);
    const field = (key: string) => String(alt(at(record, key)));
    if (
      !object(record) ||
      !TEXT_FIELDS.every((key) => typeof alt(at(record, key)) === "string") ||
      field("address") !== address ||
      field("space") === "" ||
      Option.isNone(mtime) ||
      [field("cwd"), field("pi")].some((name) => raw(name) !== name) ||
      BROKEN.test(field("session"))
    ) {
      return yield* leftAlone(`cannot read ${file}`);
    }
    // $(<FILE): its text as written, the line breaks at its end aside.
    if (untrailed(typeof bytes === "object" ? bytes : new Uint8Array()) >= ARG_MAX) {
      return yield* leftAlone(`${file} is too long to check`);
    }
    return { record, field, mtime: Math.floor(mtime.value.getTime() / 1000) };
  });

// The fields of a record that the plan, the pi pick and the resume line read.
// The rest may move while a desk waits, and change nothing typed: the old Pi's
// pid, start_ticks and follow_up, the issue and title that only name the desk
// in what the restore prints, and the mtime the heartbeat touches.
const IDENTITY = ["address", "space", "harness", "session", "session_file", "cwd", "pi", "args"];

// _desk_gather: facts for restorePlan on every live terminal hc lists and
// every record, by address. A terminal that is not a desk is not acted on; its
// records still count. A record is read whole, as jq reads it, or the restore
// stops; one that holds nothing is none.
// So does anything bash could not have passed jq whole: a fact past Linux's
// limit for one argument, or text a line read or $( ) would have cut.
const gather = Effect.gen(function* () {
  const paths = yield* Paths;
  const dir = `${paths.bstackState ?? paths.state}/desk-sessions`;
  const ls = yield* hcAsk(["ls", "--json"], RESTORE_HC_WAIT);
  const answer = ls.read?.value;
  const terminals = object(answer) ? at(answer, "terminals") : undefined;
  if (ls.code !== 0 || !Array.isArray(terminals) || !terminals.every(listed)) {
    return yield* leftAlone("hc did not answer");
  }
  const live = new Set<string>();
  for (const terminal of terminals) {
    const address = at(terminal, "address");
    if (at(terminal, "state") === "live" && typeof address === "string") {
      live.add(address);
    }
  }
  const addresses = new Set(live);
  const names = yield* jsonNamesIn(dir);
  if (names === undefined) {
    return yield* leftAlone(`cannot read ${dir}`);
  }
  for (const name of names) {
    if (yield* isFile(`${dir}/${name}`)) {
      if (BROKEN.test(name)) {
        return yield* leftAlone(`cannot read ${dir}`);
      }
      addresses.add(name.slice(0, -".json".length));
    }
  }
  const processes = yield* processList;
  // Bash passed the claims with each fact, so read them only when there is one.
  const claims = addresses.size > 0 ? yield* claimedSessions : [];
  const facts: Array<RestoreFact> = [];
  for (const address of addresses) {
    const terminal = yield* getTerminal(address);
    const read = yield* recordAt(dir, address);
    if (read === undefined) {
      facts.push({
        address,
        record: null,
        mtime: 0,
        terminal,
        cwd_exists: false,
        pi: null,
        in_ps: false,
        open_sessions: claims,
      });
      continue;
    }
    const { record, field, mtime } = read;
    // The pi it names, which bash passed jq as one argument too.
    const cwd = field("cwd");
    const pick = (yield* isFolder(cwd)) ? yield* piPick(cwd, field("pi")) : undefined;
    const pi = pick === undefined ? null : { use: pick.pi, note: pick.note, ok: pick.ok };
    if (Buffer.byteLength(jqLine(pi)) - (pick?.extraBytes ?? 0) >= ARG_MAX) {
      return yield* leftAlone(`${dir}/${address}.json is too long to check`);
    }
    facts.push({
      address,
      record,
      mtime,
      terminal,
      cwd_exists: pick !== undefined,
      pi,
      in_ps: inPs(processes, field("session")),
      open_sessions: claims,
    });
  }
  // jq's sort_by: by the addresses' UTF-8 bytes.
  return facts.toSorted((a, b) => Buffer.compare(Buffer.from(a.address), Buffer.from(b.address)));
});

// bash's printf '%-6s': the address, padded to six bytes.
const column = (address: string) => address + " ".repeat(Math.max(0, 6 - Buffer.byteLength(address)));

// The plan's jq stopped on a value in hc's answer or a record.
const cannotRead = () => leftAlone("hc's answer or a desk record cannot be read");

// _desk_restore_pass: one look at every desk, a line for each that is resumed,
// waits for hc, or stays a shell and why. LIVE types the resume lines, and
// removes the record of a terminal that ended; else it lists what it would do.
// Every line is built before any is typed: a desk whose line cannot be (its
// transcript now holds another session, its flags would pass an API key, the
// line is too long for hc to take) is skipped, and its session stays held, so
// no desk after it is resumed onto it. Just before a line is typed, hc is asked
// for its terminal again, ps, the live claims, its folder and its pi are read
// again, and the plan made anew for it, with each session hc has shown open in
// a terminal this pass: a shell that got busy or went is skipped, one hc
// recovers again waits, one whose folder or pi is gone is skipped, and one
// whose session is open elsewhere is skipped. Then its record, read again,
// must hold what the plan and line read (IDENTITY), and the line, built again
// on the pi picked now, must be the one built first; else the desk is skipped,
// its session still held. The line goes to the address hc's answer named,
// never another name. TYPED: the terminals an earlier pass typed into, which
// are never typed into again: the shell may still be loading its rc files, and
// a second line would land in the agent's input. SENT: the sessions this
// restore typed, open elsewhere for every desk after, before their Pi says so.
// Nothing is typed from DEADLINE (ms) on.
const restorePass = (live: boolean, typed: Set<string>, sent: Set<string>, deadline = Number.POSITIVE_INFINITY) =>
  Effect.gen(function* () {
    const paths = yield* Paths;
    const dir = `${paths.bstackState ?? paths.state}/desk-sessions`;
    const facts = yield* gather;
    const shutdown = yield* shutdownTime;
    const plan = yield* restorePlan(
      facts.map((d) => ({ ...d, open_sessions: [...(d.open_sessions ?? []), ...sent] })),
      shutdown,
    ).pipe(Effect.catch(cannotRead));
    // The sessions hc has shown open in a terminal this pass: at the gather,
    // then at each second look.
    const hosted = yield* jq(() => hostedSessions(facts)).pipe(Effect.catch(cannotRead));
    // A resume row's line on PI for the shell in TERMINAL, or why it has none.
    const build = (row: (typeof plan)[number], terminal: unknown, pi = row.pi) =>
      resumeCommand(row.record, raw(at(pi, "use"))).pipe(
        Effect.map((line) =>
          Buffer.byteLength(line) >= ARG_MAX
            ? { line: "", why: "its resume line is too long to type; start it by hand" }
            : !shellReads(line, terminal)
              ? {
                  line: "",
                  why: `${notPlain(jqText(at(at(terminal, "foreground"), "name")))}; start it by hand`,
                }
              : { line, why: "" },
        ),
        Effect.catchTag("Unbuildable", (unbuildable) => Effect.succeed({ line: "", why: unbuildable.why })),
      );
    // Each row with the line it types, none for a desk it does not.
    const rows: Array<(typeof plan)[number] & { readonly line: string }> = [];
    for (const row of plan) {
      if (typed.has(row.address)) {
        continue;
      }
      if (row.action !== "resume") {
        rows.push({ ...row, line: "" });
        continue;
      }
      const built = yield* build(row, facts.find((d) => d.address === row.address)?.terminal);
      rows.push(built.why === "" ? { ...row, line: built.line } : { ...row, ...built, action: "skip" });
    }
    let resumed = 0;
    let waiting = 0;
    for (const row of rows) {
      const address = column(raw(row.address));
      // The desk's issue as "id: title", or the bare id, so an address reads as a job.
      const issue = alt(at(row.record, "issue"));
      const title = alt(at(row.record, "issue_title"));
      const named = raw(issue !== "" && title !== "" ? `${jqText(issue)}: ${jqText(title)}` : issue);
      const tag = named === "" ? "" : `  (${named})`;
      let { action, why } = row;
      if (action === "resume") {
        const note = raw(at(row.pi, "note"));
        if (note !== "") {
          yield* Console.log(`${address} ${note}`);
        }
        const what = raw(
          [named, jqText(at(row.record, "session")), jqText(at(row.record, "cwd"))].filter((v) => v !== "").join("  "),
        );
        if (!live) {
          yield* Console.log(`${address} would resume  ${what}`);
          resumed += 1;
          continue;
        }
        const fact = facts.find((d) => d.address === row.address);
        const terminal = yield* getTerminal(row.address, true);
        const reread = yield* recordAt(dir, row.address);
        const record = reread?.record ?? null;
        // The processes and live claims again, and every session hc has shown
        // open this pass: a Pi that opened this session since the gather holds it.
        const processes = yield* processList;
        const claimed = yield* claimedSessions;
        // Its folder and pi again, as the gather picked them.
        const cwd = String(alt(at(row.record, "cwd")));
        const pick = (yield* isFolder(cwd)) ? yield* piPick(cwd, String(alt(at(row.record, "pi")))) : undefined;
        const pi = pick === undefined ? null : { use: pick.pi, note: pick.note, ok: pick.ok };
        // The record's age as read now: one older than the window by now stays a shell.
        // A record gone has its own skip below; its gathered age stands until then.
        const mtime = reread?.mtime ?? fact?.mtime ?? 0;
        const look = fact === undefined ? undefined : { ...fact, terminal, mtime, cwd_exists: pick !== undefined, pi };
        const [now] =
          look === undefined
            ? []
            : yield* restorePlan(
                [
                  {
                    ...look,
                    in_ps: inPs(processes, String(alt(at(look.record, "session")))),
                    open_sessions: [...claimed, ...hosted, ...sent],
                  },
                ],
                shutdown,
              ).pipe(Effect.catch(cannotRead));
        if (now === undefined || look === undefined) {
          return yield* cannotRead();
        }
        // Whatever this desk does, what its terminal has open, by its record
        // now, is open elsewhere for the desks after it.
        for (const session of yield* jq(() => hostedSessions([{ terminal, record }])).pipe(Effect.catch(cannotRead))) {
          hosted.add(session);
        }
        ({ action, why } = now);
        // The record the line was built from: another session, folder, pi or
        // flags there now, or none, is a desk bercail has not checked.
        if (action === "resume" && !IDENTITY.every((key) => same(at(record, key), at(row.record, key)))) {
          action = "skip";
          why = "its record changed since bercail first looked";
        }
        if (action === "resume") {
          // The line again, as it was built: a transcript that now holds
          // another session, or a lead changed since, is not what was checked.
          const again = yield* build(row, terminal, pi);
          if (again.why !== "" || again.line !== row.line) {
            action = "skip";
            why = again.why || "its resume line changed since bercail first looked";
          }
        }
        if (action === "resume") {
          if ((yield* Clock.currentTimeMillis) >= deadline) {
            yield* Console.error("warning: hc is still recovering desks");
            return yield* new Failed();
          }
          // The address hc's answer named: getTerminal took no other.
          if (!(yield* hcSend(row.address, row.line, RESTORE_HC_WAIT))) {
            yield* Console.log(`${address} could not type into it`);
            return yield* new Failed();
          }
          typed.add(row.address);
          sent.add(String(alt(at(row.record, "session"))));
          yield* Console.log(`${address} resumed  ${what}`);
          resumed += 1;
          continue;
        }
      } else if (action === "gone") {
        if (live) {
          yield* removeFile(`${dir}/${row.address}.json`);
        }
        continue;
      }
      if (action === "wait") {
        waiting += 1;
        yield* Console.log(`${address} waiting: ${raw(why)}${tag}`);
      } else {
        yield* Console.log(`${address} skip: ${raw(why)}${tag}`);
      }
    }
    return { resumed, waiting };
  });

// Only omitting --dry-run should start a live restore, not --dry-run=false.
const dryRun = Flag.Boolean("dry-run").pipe(
  Flag.withoutNegation,
  Flag.filter(Boolean, () => "true (omit --dry-run to restore)"),
  Flag.withDefault(false),
  Flag.withDescription("List what would happen without resuming any desks"),
);

// _desk_restore and cmd_desk: passes until no desk waits for hc, or until hc
// has had two minutes to recover them, after which nothing is typed. Still
// waiting then, or a line that did not go, is a failure. One restore or restart
// types into desk shells at a time, and with no flock to keep the other out,
// neither does.
const restore = Command.make("restore", { dry: dryRun }, ({ dry }) =>
  Effect.gen(function* () {
    if (dry) {
      const pass = yield* restorePass(false, new Set(), new Set());
      yield* Console.log(`${pass.resumed} would come back`);
      return;
    }
    // Whole seconds between passes, before anything is asked.
    const poll = yield* seconds("DESK_RESTORE_POLL", "5");
    yield* restoreLock();
    const deadline = (yield* Clock.currentTimeMillis) + RECOVERY_WAIT * 1000;
    const typed = new Set<string>();
    const sent = new Set<string>();
    let total = 0;
    for (;;) {
      const pass = yield* restorePass(true, typed, sent, deadline);
      total += pass.resumed;
      if (pass.waiting === 0) {
        break;
      }
      const left = deadline - (yield* Clock.currentTimeMillis);
      if (left <= 0) {
        yield* Console.error("warning: hc is still recovering desks");
        return yield* new Failed();
      }
      // Never past the deadline: a pass there types nothing.
      yield* Effect.sleep(Math.min(poll * 1000, left));
    }
    yield* Console.log(`${total} came back`);
  }).pipe(Effect.scoped),
).pipe(Command.withDescription("Bring back the desks a reboot left at a bare shell"));

// WORDS on stdout, a NUL after each, for bash's mapfile -d ''.
const words = (all: ReadonlyArray<string>) =>
  Stdio.Stdio.use((stdio) =>
    Stream.run(Stream.make(Buffer.from(all.map((word) => `${word}\0`).join(""))), stdio.stdout({ endOnDone: false })),
  );

// Pi flags and the resume token go on stdin, not the helper's command line.
const input = (encoding: "utf8" | "latin1" = "utf8") =>
  Stdio.Stdio.use((stdio) => Stream.runCollect(stdio.stdin)).pipe(
    Effect.map((chunks) => Buffer.concat(chunks).toString(encoding)),
    Effect.flatMap((body) =>
      body.endsWith("\0") ? Effect.succeed(body.slice(0, -1).split("\0")) : Effect.fail(new Failed()),
    ),
  );
const gate = Command.make("gate", {}, () => input().pipe(Effect.flatMap(deskGate), Effect.flatMap(words)));
const theme = Command.make("theme", {}, () =>
  input().pipe(
    Effect.flatMap(([dir]) => omarchyTheme(dir)),
    Effect.flatMap(Console.log),
  ),
);
const remember = Command.make("remember", {}, () => input().pipe(Effect.flatMap(rememberDesk), Effect.flatMap(words)));
const signed = Command.make("report-resume", {}, () =>
  input("latin1").pipe(Effect.flatMap(reportResume), Effect.flatMap(Console.log)),
);

// For bin/bercail-desk-agent --resume: what it starts, or, on exit 1, why it
// starts nothing and the folder for its shell: the desk's, once it got there.
const resumePlan = Command.make("resume-plan", { desk: deskArg }, ({ desk }) =>
  nativeResume(desk).pipe(
    Effect.flatMap(words),
    Effect.catchTag("Unbuildable", ({ why }) =>
      Effect.try(() => process.cwd()).pipe(
        Effect.orElseSucceed(() => "."),
        Effect.flatMap((folder) => words([why, folder])),
        Effect.andThen(Effect.fail(new Failed())),
      ),
    ),
  ),
).pipe(Command.withDescription("What Herdr's resume of a desk starts"));

// For lib/routine/cleanup.sh: a desk's session and its file, or nothing.
const transcript = Command.make("transcript", { desk: Argument.String("desk-json") }, ({ desk }) =>
  deskTranscript(jqRead(desk)?.value).pipe(Effect.flatMap(words)),
).pipe(Command.withDescription("The session file a desk's record names"));

// The viewer may be in a different checkout. Bound the whole read, including
// helpers holding a child's output pipe, before printing any of the snapshot.
const address = deskArg.pipe(
  Argument.filter(
    (value) => ADDRESS.test(value),
    () => "a terminal address",
  ),
);
const job = Command.make("job", { desk: address }, ({ desk }) =>
  deskJob(desk).pipe(
    Effect.provideService(OptionalLocks, false),
    Effect.updateService(Env, (env) => ({
      ...env,
      vars: env.vars.pipe(
        Effect.map((vars) => Object.fromEntries(Object.entries(vars).filter(([k]) => !k.startsWith("GIT_")))),
      ),
    })),
    Effect.updateService(Proc, (proc) =>
      Proc.of({
        ...proc,
        run: (cmd, args, options) =>
          proc.run(cmd, args, {
            maxBuffer: 8 * 1024 * 1024,
            ...options,
            killGroup: true,
            boundChild: true,
          }),
      }),
    ),
    Effect.timeout("5 seconds"),
    Effect.catch((error) => {
      if (error._tag === "ExitWith") {
        return Effect.fail(new Failed());
      }
      return die(
        error._tag === "TimeoutError" ? `reading ${desk}'s job took over five seconds; refresh it` : error.message,
      );
    }),
    Effect.flatMap((snapshot) => Console.log(JSON.stringify(snapshot))),
  ),
).pipe(Command.withDescription("Read a local desk's job, latest report and staged changes as JSON"));

export const deskCommand = Command.make("desk", {}, () =>
  usage(
    `error: usage: bercail desk job DESK | desk restart DESK | desk restore [--dry-run] | desk model DESK PROVIDER/MODEL[:thinking] | ${ANSWER_USAGE.slice("usage: bercail ".length)}`,
  ),
).pipe(
  Command.withDescription("bercail's desks: job, restart, restore, model, prompt, answer"),
  Command.withSubcommands([
    job,
    restart,
    restore,
    model,
    prompt,
    answer,
    resumePlan,
    transcript,
    gate,
    theme,
    remember,
    signed,
  ]),
);

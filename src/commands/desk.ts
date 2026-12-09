// bercail desk model DESK PROVIDER/MODEL[:thinking] (lib/desk.sh's _desk_model,
// before the port): asks a live Pi desk to switch model through the
// bercail-desk extension, a request file it takes when it is idle, never a
// chat message. Waits a moment for the answer; a busy desk switches when its
// run ends. bin/bercail passes the words after --; the other desk verbs are bash's.
import { Clock, Console, Effect, FileSystem, Random } from "effect";
import { Argument, Command } from "effect/cli";
import { makeDirectory, readText, remove, rename, writeText } from "../files.ts";
import { at, parseJson } from "../json.ts";
import { Env, Paths, Proc, Processes } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { die } from "./config.ts";

// bash's ^[^/[:space:]]+/[^[:space:]]+$, with any Unicode space a space, as the
// desk extension's parseModel reads it.
const SHAPE = /^[^/\s]+\/\S+$/u;
const THINKING = /:(off|minimal|low|medium|high|xhigh|max)$/;

// What jq reads in text: a JSON value, or nothing where jq fails.
const parsed = (text: string) => parseJson(text).pipe(Effect.orElseSucceed(() => undefined));

// jq -r's text for one value, as $( ) keeps it.
const raw = (value: unknown) =>
  (typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2)).replace(/\n+$/, "");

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

// _desk_live: DESK's address and the pid of its running Pi desk agent, or dies.
const live = (desk: string) =>
  Effect.gen(function* () {
    const hc = (yield* variable("HC_BIN")) || "hc";
    const env = yield* (yield* Env).vars;
    const got = yield* (yield* Proc).run(hc, ["get", desk, "--json"], { env }).pipe(Effect.option);
    if (got._tag === "None" || got.value.exitCode !== 0) {
      return yield* die(`no live terminal ${desk} (hc ls lists them)`);
    }
    const terminal = yield* parsed(got.value.stdout);
    if (at(terminal, "state") !== "live" || at(at(terminal, "labels"), "bercail.role") !== "agent") {
      return yield* die(`${desk} is not a live desk; only a desk (label bercail.role=agent) switches model`);
    }
    const address = raw(at(terminal, "address"));
    const paths = yield* Paths;
    const state = paths.bstackState ?? paths.state;
    const record = `${state}/desk-sessions/${address}.json`;
    const entry = yield* parsed(yield* fileText(record));
    const pid = at(entry, "harness") === "pi" ? at(entry, "pid") : undefined;
    const digits = typeof pid === "number" || typeof pid === "string" ? String(pid) : "";
    const running =
      /^[0-9]+$/.test(digits) &&
      (yield* (yield* Processes).alive(Number(digits)).pipe(Effect.orElseSucceed(() => false)));
    if (!running) {
      return yield* die(`${desk} has no running Pi desk agent (${record}); start it with bercail-desk-agent`);
    }
    return { address, pid: Number(digits), state };
  });

// _desk_model_check: dies unless Pi lists MODEL's provider/id, with the lead's
// extensions loaded: a provider can come from one (claude-bridge).
const check = (model: string) =>
  Effect.gen(function* () {
    const id = model.replace(THINKING, "");
    const lead = yield* parsed(yield* fileText(`${(yield* Paths).data}/pi/lead.json`));
    const argv = ["pi", "--offline", "--list-models"];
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

const model = Command.make("model", { words: Argument.String("word").pipe(Argument.variadic()) }, ({ words }) =>
  Effect.gen(function* () {
    const [desk, model] = words;
    if (words.length !== 2 || desk === undefined || model === undefined) {
      return yield* die("usage: bercail desk model DESK PROVIDER/MODEL[:thinking]");
    }
    if (!SHAPE.test(model)) {
      return yield* die(
        `bercail desk model takes PROVIDER/MODEL[:thinking], as pi --list-models names it (claude-bridge/claude-opus-5-5:high), not ${model}`,
      );
    }
    // Whole seconds; bash's arithmetic took no other number. Before anything is asked.
    const given = (yield* variable("BERCAIL_DESK_MODEL_WAIT")) ?? "5";
    if (!/^[0-9]+$/.test(given)) {
      return yield* die(`BERCAIL_DESK_MODEL_WAIT is whole seconds, not ${given}`);
    }
    const wait = Number(given);
    const { address, pid, state } = yield* live(desk);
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
    const body = `${JSON.stringify({ id, pid, model }, null, 2)}\n`;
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
      yield* Console.log(`${address} is busy: it switches to ${model} when its current run ends`);
    } else if (at(answer, "status") === "switched") {
      yield* Console.log(`${address} switched to ${raw(at(answer, "model"))} (was ${raw(at(answer, "from"))})`);
    } else {
      return yield* die(`${address} refused ${model}: ${raw(at(answer, "reason"))}`);
    }
  }),
).pipe(Command.withDescription("Switch a live Pi desk's model: DESK PROVIDER/MODEL[:thinking]"));

export const deskCommand = Command.make("desk", {}, () =>
  die("usage: bercail desk model DESK PROVIDER/MODEL[:thinking]"),
).pipe(Command.withDescription("bercail's desks: model"), Command.withSubcommands([model]));

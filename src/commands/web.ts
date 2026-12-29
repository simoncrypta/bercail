// bercail web: the web holder (bstack/pi/web-holder.ts), kept as the hidden hc terminal bercail-web.
import { connect } from "node:net";
import { Console, Effect, Option, Schedule, Schema } from "effect";
import { Command } from "effect/cli";
import { bin } from "../dispatch/host.ts";
import { runner } from "../exec.ts";
import { exists, makeDirectory, readText, remove } from "../files.ts";
import { jsonOf } from "../json.ts";
import { Paths } from "../platform/capabilities.ts";
import { text, UserConfig } from "../platform/config.ts";
import { holdFlock } from "../platform/flock.ts";
import { failAs, usage } from "./failed.ts";

class WebError extends Schema.TaggedError<WebError>()("WebError", { message: Schema.String }) {}
const fail = (message: string) => Effect.fail(new WebError({ message }));

const NAME = "bercail-web";
const run = runner(/^(NODE_OPTIONS|BERCAIL_ROOT)$/, {}, 1024 * 1024);

// Set both core limits and drop preloads and the desk's op shim in the terminal's own environment.
const START = `ulimit -c 0 || exit 1
unset NODE_OPTIONS
set -f
IFS=:
path=
for dir in $PATH; do
  case "$dir" in */pi/op-shim|*/pi/op-shim/|'') continue ;; esac
  path=\${path:+$path:}$dir
done
export PATH=$path
exec "$@"`;

const folder = Effect.map(Paths, (paths) => paths.join(paths.state, "web"));
const Status = Schema.Struct({
  quota: Schema.String,
  why: Schema.String,
  reading: Schema.Finite,
  waiting: Schema.Finite,
  stale: Schema.Boolean,
});

// Only a missing socket or a refused connection means the old holder is gone.
const holder = Effect.gen(function* () {
  const socket = `${yield* folder}/holder.sock`;
  const silent = new WebError({ message: `the web holder did not answer: check hc read ${NAME}` });
  const said = yield* Effect.callback<string | undefined, WebError>((resume) => {
    const asked = connect(socket);
    let got = "";
    asked.setEncoding("utf8");
    asked.on("data", (chunk: string) => {
      got += chunk;
    });
    asked.on("error", (error: NodeJS.ErrnoException) => {
      resume(error.code === "ENOENT" || error.code === "ECONNREFUSED" ? Effect.undefined : Effect.fail(silent));
    });
    asked.on("close", () => resume(Effect.succeed(got)));
    asked.write('{"op":"status"}\n');
    return Effect.sync(() => asked.destroy());
  }).pipe(Effect.timeoutOrElse({ duration: "2 seconds", orElse: () => Effect.fail(silent) }));
  if (said === undefined) {
    return undefined;
  }
  const status = yield* jsonOf(said);
  return Schema.is(Status)(status) ? status : yield* silent;
});

const until = <A extends typeof Status.Type | undefined>(
  ready: (status: typeof Status.Type | undefined) => status is A,
  otherwise: string,
) =>
  holder.pipe(
    Effect.filterOrFail(ready, () => new WebError({ message: otherwise })),
    Effect.retry(Schedule.spaced("100 millis")),
    Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => fail(otherwise) }),
  );

const line = ({ quota, why }: typeof Status.Type) => `Searches use ${quota}${why && `: ${why}`}.`;

// The marker also stands during approval. Prefer the live reason: the marker assumes a crash.
export const webNotice = Effect.gen(function* () {
  const dir = yield* folder;
  const stopped = yield* readText(`${dir}/key-stopped`).pipe(Effect.orElseSucceed(() => ""));
  const now = (yield* exists(`${dir}/holder.sock`)) ? yield* holder : undefined;
  if (now) {
    return now.why && (stopped || now.why.endsWith("; run bercail web restart"))
      ? `Web search: ${now.quota}: ${now.why}`
      : undefined;
  }
  return stopped ? `Web search: no holder running: ${stopped.trim()}; run bercail web restart` : undefined;
}).pipe(Effect.orElseSucceed(() => "Web search: check the holder with bercail web status"));

// The holder runs where the desks and the 1Password prompt are.
const here = Effect.gen(function* () {
  const user = yield* UserConfig;
  if (user.unreadable) {
    return yield* fail(`cannot read ${user.file}`);
  }
  const rows = Option.getOrElse(user.records, () => []);
  const backend = text(rows, ["herdr"], "backend");
  return backend ? yield* fail(`desks run on ${backend} ([herdr] backend): run it there`) : rows;
});

// The name and marker belong to the same holder from the stale check through stop or replacement.
const lock = Effect.gen(function* () {
  const dir = yield* folder;
  yield* makeDirectory(dir, { recursive: true, mode: 0o700 });
  yield* holdFlock("flock", `${dir}/command.lock`, "-n").pipe(
    Effect.catchIf(
      (e) => e._tag === "FlockFailed" && e.busy,
      () => fail("another web command is running; try again"),
    ),
  );
});

const end = Effect.gen(function* () {
  // It fails when there is none; the wait below is what counts.
  yield* run(yield* bin("hc"), ["kill", NAME], undefined, 30_000).pipe(Effect.ignore);
  yield* until((s) => s === undefined, `the web holder is still running: end it with hc kill ${NAME}`);
  yield* run(yield* bin("hc"), ["rm", NAME], undefined, 30_000).pipe(Effect.ignore);
});

const restart = Command.make("restart", {}, () =>
  Effect.gen(function* () {
    const paths = yield* Paths;
    const ref = text(yield* here, ["bstack"], "exa_key_ref")?.trim() ?? "";
    // Not shown: it may be the key itself.
    if (ref && !ref.startsWith("op://")) {
      return yield* fail("[bstack] exa_key_ref is not an op:// reference; never put the key itself there");
    }
    const file = paths.join(paths.data, "pi/web-holder.ts");
    if (!(yield* exists(file))) {
      return yield* fail(`no web holder at ${file}: run bercail update`);
    }
    // The program itself: node can be a mise shim, which picks a version by folder.
    const node = yield* run("node", ["-p", "process.execPath"], paths.home, 30_000);
    yield* lock;
    yield* end;
    const marker = `${yield* folder}/key-stopped`;
    if (yield* exists(marker)) {
      yield* remove(marker);
    }
    const args = ["run", "--bg", "--no-parent", "--no-notify", "--name", NAME, "--label", "bercail.role=web"];
    const program = ["/bin/sh", "-c", START, "sh", node, "--disable-sigusr1", file, ...(ref ? [ref] : [])];
    yield* run(yield* bin("hc"), [...args, "--cwd", paths.home, "--", ...program], undefined, 30_000);
    const now = yield* until((s) => s !== undefined, `the web holder did not start: hc read ${NAME}`);
    yield* Console.log(line(now));
    if (now.why === "waiting for 1Password's approval") {
      yield* Console.log("Approve 1Password's prompt on this machine within 60 seconds, then run bercail web status.");
    }
  }).pipe(Effect.scoped, failAs("bercail web restart")),
).pipe(Command.withDescription("Start the web holder afresh, and let it ask 1Password for your Exa key once"));

const status = Command.make("status", {}, () =>
  Effect.gen(function* () {
    yield* here;
    const now = yield* holder;
    if (now !== undefined) {
      return yield* Console.log(`${line(now)}\nQuestions: ${now.reading} being read, ${now.waiting} waiting.`);
    }
    const why = yield* readText(`${yield* folder}/key-stopped`).pipe(Effect.orElseSucceed(() => ""));
    yield* Console.log(`No web holder is running${why && ` (${why.trim()})`}. Start one with bercail web restart.`);
  }).pipe(failAs("bercail web status")),
).pipe(Command.withDescription("Which Exa quota the web holder uses, and why"));

// A new holder may need a new approval. Leave it running on unrelated updates.
const refresh = Command.make("refresh", {}, () =>
  Effect.gen(function* () {
    yield* lock;
    if ((yield* holder)?.stale) {
      yield* end;
      yield* Console.log("ended the web holder, whose code changed; start the new one with bercail web restart");
    }
  }).pipe(Effect.scoped, failAs("bercail web refresh")),
).pipe(Command.withDescription("End a web holder that runs older code, as bercail update does"));

export const webCommand = Command.make("web", {}, () => usage("bercail web: usage: bercail web status | restart")).pipe(
  Command.withDescription("The web holder, which keeps your Exa key for the web reader"),
  Command.withSubcommands([status, restart, refresh]),
);

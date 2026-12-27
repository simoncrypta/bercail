// Pi's own files that bstack's deploy edits beside the person's settings. jq does
// the edits, over stdin: a number keeps its digits, and a key never reaches argv.
import { Buffer } from "node:buffer";
import { Console, Effect, FileSystem } from "effect";
import { BRIDGE, catalog } from "./bstack.ts";
import { Failed } from "./commands/failed.ts";
import { Env, Paths, Proc } from "./platform/capabilities.ts";
import { copier, kind } from "./skillCopy.ts";

const refuse = (line: string) => Console.error(`warning: ${line}`).pipe(Effect.andThen(Effect.fail(new Failed())));

// jq says on stderr what it cannot do.
const jq = Effect.fn(function* (args: ReadonlyArray<string>, input: string) {
  const { exitCode, stdout } = yield* (yield* Proc).run("jq", args, { stdin: Buffer.from(input), stderrFd: 2 });
  return exitCode === 0 ? stdout : yield* new Failed();
});

// FILE as jq prints its one JSON object, {} when it is missing or empty. A file
// that is anything else needs a hand edit. Only the ownership record can start over.
const readObject = Effect.fn(function* (file: string, warning: string | null) {
  const size = yield* (yield* FileSystem.FileSystem).stat(file).pipe(
    Effect.map((info) => Number(info.size)),
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed(0),
    ),
  );
  if (size === 0) {
    return "{}\n";
  }
  const one = 'select(length == 1 and (.[0] | type) == "object") | .[0]';
  const { exitCode, stdout } = yield* (yield* Proc).run("jq", ["-e", "-s", one, file], { keepOutputOnSignal: true });
  if (exitCode === 0) {
    return stdout;
  }
  return warning === null ? yield* new Failed() : yield* refuse(`${file} ${warning}`);
});

const install = Effect.fn(function* (file: string, text: string, dryRun: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const source = `${yield* fs.makeTempDirectoryScoped()}/new.json`;
  yield* fs.writeFileString(source, text);
  yield* (yield* copier(dryRun)).copy(source, file);
}, Effect.scoped);

// The models Pi's own catalog lists, without models.json: Pi run on a scratch
// agent dir that holds only its catalog cache, which Pi ignores when its bundled
// catalog is newer. The dummy key makes Pi list openai's models. Offline, so
// nothing is sent.
const ownModels = Effect.fn(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  const own = yield* fs.makeTempDirectoryScoped();
  const store = `${dir}/models-store.json`;
  if ((yield* kind(store)) === "File") {
    yield* fs.copyFile(store, `${own}/models-store.json`);
  }
  const env = { ...(yield* (yield* Env).vars), OPENAI_API_KEY: "bercail-catalog-check", PI_CODING_AGENT_DIR: own };
  const { exitCode, stdout } = yield* (yield* Proc).run("pi", ["--offline", "--list-models"], {
    env,
    keepOutputOnSignal: true,
  });
  return catalog(exitCode, stdout).rows.map((row) => row.id.replaceAll("\0", ""));
}, Effect.scoped);

const MERGE_MODELS = `
  ($listed | split("\\n")) as $listed
  | reduce ($ours[0].providers | to_entries[] | .key as $p | .value.models[] | [$p, .]) as [$p, $m] (.;
    if $listed | index("\\($p)/\\($m.id)") then
      if any(.providers[$p].models[]?; . == $m) then
        .providers[$p].models -= [$m]
        | if .providers[$p].models == [] then del(.providers[$p].models) else . end
        | if .providers[$p] == {} then del(.providers[$p]) else . end
        | if .providers == {} then del(.providers) else . end
      else . end
    elif any(.providers[$p].models[]?; .id == $m.id) then .
    else .providers[$p].models += [$m] end)`;

// A model Pi's catalog lacks (OURS, bstack/pi-models.json) goes into Pi's models.json,
// the one place Pi reads a model's limits from, so a family can resolve to it. It
// leaves once Pi's own catalog lists it, and so does an entry equal to it. Another
// entry with that id stays, and so does the rest of the file.
export const mergeModels = Effect.fn(function* (dir: string, ours: string, dryRun: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const file = `${dir}/models.json`;
  const byHand = "is not one JSON object; add the models in bercail's bstack/pi-models.json to it by hand";
  const current = yield* readObject(file, byHand);
  // A model is added when the catalog cannot be read: the family needs it.
  const listed = yield* ownModels(dir).pipe(
    Effect.catch((error) => Console.error(`error: ${error.message}`).pipe(Effect.as([]))),
  );
  const result = yield* jq(["--arg", "listed", listed.join("\n"), "--slurpfile", "ours", ours, MERGE_MODELS], current);
  if (result === current) {
    return;
  }
  // A link points into the person's dotfiles, which are theirs to change.
  if ((yield* kind(file, false)) === "SymbolicLink") {
    return yield* refuse(
      `${file} is a link; bstack did not change it. Its models for Pi are in bercail's bstack/pi-models.json`,
    );
  }
  if (result !== "{}\n") {
    return yield* install(file, result, dryRun);
  }
  yield* Console.log(`→ remove: ${file} (Pi's catalog lists its models)`);
  yield* dryRun ? Console.log(`→ [dry-run] rm -f ${file}`) : fs.remove(file, { force: true });
});

// Pi reads compaction per model only from its settings.json, so each
// claude-bridge model gets RESERVE there, beside the bridge package. A larger
// reserve already set stays; other keys are kept.
export const reserveBridge = Effect.fn(function* (dir: string, reserve: number, dryRun: boolean) {
  const list = ["--offline", "-ne", "-e", BRIDGE, "--list-models"];
  const run = yield* (yield* Proc).run("pi", list, { stdoutEncoding: "latin1", keepOutputOnSignal: true });
  // Any row counts, with or without the columns status reads. Buffer keeps a BOM.
  const rows = Buffer.from(run.stdout, "latin1").toString("utf8").split("\n");
  const models = rows.flatMap((line) => {
    const [provider, id = ""] = line.split(/[ \t]+/).filter(Boolean);
    return provider === "claude-bridge" ? [`${provider}/${id}`.replaceAll("\0", "")] : [];
  });
  if (models.length === 0) {
    return;
  }
  const file = `${dir}/settings.json`;
  const byHand = `is not a JSON object; set compaction.modelOverrides reserveTokens to ${reserve} for claude-bridge models by hand`;
  const current = yield* readObject(file, byHand);
  const raise = `reduce $ARGS.positional[] as $m (.;
    .compaction.modelOverrides[$m].reserveTokens |= ([. // 0, $r] | max))`;
  const result = yield* jq(["--argjson", "r", `${reserve}`, raise, "--args", ...models], current);
  yield* install(file, result, dryRun);
});

// Pi keys the layout's Alt+Up/Down take before Pi sees them.
const PI_KEYS =
  '{"app.message.dequeue":"alt+q","app.models.reorderUp":"shift+up","app.models.reorderDown":"shift+down"}';

// A key is ours only when absent or still as we added it to this file. Even a
// binding equal to our default is the person's if we never recorded adding it.
const MERGE_KEYS = String.raw`
  . as [$cur, $prior]
  | ($prior[$file] // {}) as $was
  | ($was.keys // {}) as $added
  | ($ours | with_entries(.key as $k | select(
      ($cur | has($k) | not) or ($added | has($k) and .[$k] == $cur[$k])))) as $mine
  | {file: ($cur + $mine),
     record: ($prior + {($file): {created: (($was.created // false) or ($exists | not)), keys: $mine}}),
     kept: [$ours | keys_unsorted[] as $k | select($mine | has($k) | not)
       | "keeping your Pi key \($k) = \($cur[$k] | tojson) in \($file) (bercail sets \($ours[$k] | tojson))"]}`;

export const deployKeys = Effect.fn(function* (dir: string, dryRun: boolean) {
  const state = (yield* Paths).bstackState;
  // Check the logical PWD before pwd -L can fall back to the physical one.
  // They name different entries in the uninstall record.
  const relative = !dir.startsWith("/");
  const pwd = relative ? (yield* (yield* Env).vars).PWD : undefined;
  if (state === undefined || state.includes("\uFFFD") || pwd?.includes("\uFFFD")) {
    return yield* refuse("check PWD and XDG_STATE_HOME for non-UTF-8 bytes before deploying Pi keys");
  }
  if (relative) {
    const { stdout, exitCode } = yield* (yield* Proc).run("pwd", ["-L"], { stderrFd: 2 });
    if (exitCode !== 0 || !stdout.startsWith("/") || stdout.includes("\uFFFD")) {
      return yield* refuse("could not find the absolute Pi folder; set PI_CODING_AGENT_DIR to an absolute path");
    }
    dir = `${stdout.slice(0, -1)}/${dir}`;
  }
  const file = `${dir}/keybindings.json`;
  const record = `${state}/pi-keybindings.json`;
  const current = yield* readObject(file, `is not one JSON object; set these Pi keys there by hand: ${PI_KEYS}`);
  const exists = (yield* kind(file)) !== undefined;
  const prior = yield* readObject(record, null).pipe(Effect.orElseSucceed(() => "{}\n"));
  const result = yield* jq(
    ["-s", "--argjson", "ours", PI_KEYS, "--arg", "file", file, "--argjson", "exists", `${exists}`, MERGE_KEYS],
    current + prior,
  );
  const keys = yield* jq([".file"], result);
  if (keys === current) {
    yield* Console.log(`→ unchanged: ${file}`);
  } else {
    yield* install(file, keys, dryRun);
  }
  // The record copy is quiet, and a failure doesn't hide the keys we kept.
  yield* install(record, yield* jq([".record"], result), dryRun).pipe(
    Effect.updateService(Console.Console, (current) => Object.assign({}, current, { log: () => undefined })),
    Effect.catch((error) => Console.error(`error: ${error.message}`)),
  );
  const kept = yield* jq(["-r", ".kept[]"], result);
  for (const line of kept.split("\n").slice(0, -1)) {
    yield* Console.log(`→ ${line}`);
  }
});

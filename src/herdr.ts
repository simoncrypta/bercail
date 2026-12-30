// The Herdr app's spaces and the desk hc runs in one, asked for as Herdr's layout
// helper does (config/worktrunk/herdr-layout.sh), with its programs.
import { basename, dirname } from "node:path";
import { Console, Effect } from "effect";
import { realPath } from "./files.ts";
import { heedSigint } from "./git.ts";
import { at, jsonOf } from "./json.ts";
import { Env, Paths, Proc } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";
import { isFile } from "./repo.ts";
import { atLeast, versionIn } from "./versions.ts";

const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);
const text = (value: unknown) => (typeof value === "string" ? value : "");

// A program's exit status, 127 when it cannot start, and its stdout. Its stderr goes
// to bercail's, but for a lookup's.
const ask =
  (name: string, fallback: string, lookup: boolean) =>
  (args: ReadonlyArray<string>, extra = {}) =>
    Effect.gen(function* () {
      // BERCAIL_ROOT is this program's own: a desk hc starts from here must not get it.
      const { BERCAIL_ROOT: _, ...env } = yield* (yield* Env).vars;
      const options = { env: { ...env, ...extra }, keepOutputOnSignal: true, stderrFd: lookup ? undefined : 2 };
      return yield* (yield* Proc).run(env[name] || fallback, args, options).pipe(
        Effect.orElseSucceed(() => ({ exitCode: 127, stdout: "" })),
        Effect.flatMap(heedSigint),
      );
    });
export const hc = ask("HC_BIN", "hc", false);
export const hcQuiet = ask("HC_BIN", "hc", true);

// Doctor and install read bercail's keys on stdin. Each live value stands
// alone: a jq error ends only that value's lines, as in the Bash bootstrap.
const KEY_CONFLICTS = `.[0] as $ours | $live[] | try (
  ($ours[$s] // {}) as $new | (.[$s] // {}) as $mine | (.terminal // {}) as $term
  | $new | to_entries[] | .key as $k | .value as $v
  | if ($term | has($k)) then "key \\($k): the terminal section binds it to \\($term[$k]) (bercail: \\($v))"
    elif ($mine | has($k) | not) then "key \\($k): not in \\($s) (bercail: \\($v))"
    elif $mine[$k] != $v then "key \\($k): yours is \\($mine[$k]) (bercail: \\($v))"
    else empty end) catch empty`;

export const keyConflicts = Effect.fn(function* (jq: string, keys: string, section: string, ours: Uint8Array) {
  const { stdout } = yield* (yield* Proc)
    .run(jq, ["-r", "-s", "--arg", "s", section, "--slurpfile", "live", keys, KEY_CONFLICTS], { stdin: ours })
    .pipe(Effect.orElseSucceed(() => ({ stdout: "" })));
  return stdout
    .split("\n")
    .slice(0, -1)
    .map((line) => line.replaceAll("\0", ""));
});

// The first herdr-core that resumes a kept program by itself: desks and the routine
// loop. A feature's threshold, not lib/deps.json's pin.
export const HERDR_RESUME_MIN = "0.1.23";

// Whether the running core, here ("") or on MACHINE, resumes kept programs itself:
// no when its version cannot be told. hc server status names this core's version,
// which may be older than this hc's; hc machine ls the one MACHINE's core said when
// it connected.
export const coreResumes = (machine: string) =>
  Effect.gen(function* () {
    const said = yield* hcQuiet(machine === "" ? ["server", "status", "--json"] : ["machine", "ls", "--json"]);
    const json = said.exitCode === 0 ? yield* jsonOf(said.stdout) : undefined;
    const core =
      machine === ""
        ? json
        : list(at(json, "machines")).find((m) => at(m, "name") === machine && at(m, "state") === "connected");
    const version = versionIn(text(at(core, "version")));
    return version !== undefined && atLeast(version, HERDR_RESUME_MIN);
  });

// Whether bercail's Herdr helper is installed. Bash asks the app nothing without it.
export const hasHelper = Effect.gen(function* () {
  const helper = (yield* variable("BERCAIL_HERDR_LAYOUT")) ?? (yield* Paths).worktrunkHelper;
  return helper !== undefined && (yield* isFile(helper));
});

export const herdr = ask("HERDR_APP_BIN", "herdr-app", false);
export const herdrQuiet = ask("HERDR_APP_BIN", "herdr-app", true);

const spaces = Effect.gen(function* () {
  const { exitCode, stdout } = yield* herdrQuiet(["ls"]);
  const all = at(yield* jsonOf(stdout), "spaces");
  return { all: list(all), ok: exitCode === 0 && Array.isArray(all) };
});

// The space the person is looking at, or "".
export const focusedSpace = herdrQuiet(["status"]).pipe(
  Effect.flatMap(({ stdout }) => jsonOf(stdout)),
  Effect.map((said) => text(at(said, "space"))),
);

export const keepFocus = (keep: string) =>
  Effect.gen(function* () {
    if (keep && (yield* focusedSpace) !== keep) {
      yield* herdrQuiet(["do", "space.select", "--id", keep]);
    }
  });

// FOLDER's real path. A removed checkout resolves through its parent.
export const resolved = (folder: string) =>
  realPath(folder).pipe(
    Effect.catch(() => Effect.map(realPath(dirname(folder)), (dir) => `${dir}/${basename(folder)}`)),
    Effect.orElseSucceed(() => folder),
  );

// The first space on FOLDER, or "". Close needs to distinguish a failed listing
// from a space that is already gone.
export const spaceOn = (folder: string) =>
  Effect.gen(function* () {
    const want = yield* resolved(folder);
    const { all, ok } = yield* spaces;
    const id = text(
      at(
        all.find((space) => at(space, "folder") === want),
        "id",
      ),
    );
    return { id, ok };
  });

export const spaceTabs = (id: string) =>
  Effect.map(spaces, ({ all }) => {
    const space = all.find((one) => at(one, "id") === id);
    return list(at(space, "tabs"));
  });

// The space's first terminal, its desk's parent, or "".
export const spaceShell = (id: string) =>
  Effect.map(spaceTabs(id), ([tab]) => text(at(list(at(tab, "terminals"))[0], "terminal")));

// The space's live desk, or "" for none, and also when hc cannot say which: a failed
// lookup, a desk with no address, or two.
export const spaceDesk = (id: string) =>
  Effect.gen(function* () {
    const args = ["ls", "--json", "--label", "bercail.role=agent", "--label", `bercail.space=${id}`];
    const said = yield* hcQuiet(args);
    const terminals = said.exitCode === 0 ? at(yield* jsonOf(said.stdout), "terminals") : undefined;
    const desks = list(terminals).flatMap((t) => (at(t, "state") === "live" ? [text(at(t, "address"))] : []));
    if (!Array.isArray(terminals) || !desks.every((desk) => /^[A-Za-z0-9_-]+$/.test(desk))) {
      return "";
    }
    if (desks.length > 1) {
      yield* Console.error(`Space ${id} has ambiguous desks`);
      return "";
    }
    return desks[0] ?? "";
  });

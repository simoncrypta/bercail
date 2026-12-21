import { dirname } from "node:path";
import { Console, Effect, FileSystem } from "effect";
import { ExitWith, usage } from "../commands/failed.ts";
import { descState } from "../describe.ts";
import { RunError } from "../exec.ts";
import { isTrail } from "../jobs/trails.ts";
import { isJsonObject, jsonOf } from "../json.ts";
import { writeWhole } from "../notify/inbox.ts";
import { Env, Paths, Proc } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { mainCheckout } from "../repo.ts";

export interface Desk {
  address: string;
  name: string | null;
  cwd: string | null;
  turn: number | null;
  repo: string;
  state: string;
  issue: string | null;
  title: string | null;
  space: string | null;
  model: string | null;
  bg: boolean;
  stale_code: boolean;
  missing_folder?: string;
}

export interface Handoff {
  path: string;
  repo: string;
  issue: string;
  branch: string | null;
  space: string | null;
  desk: string | null;
  model: string | null;
  label: string | null;
}

// For status only. Dispatch checks every live candidate for ownership.
export type Records = ReadonlyMap<string, Handoff>;
export interface Issue {
  id: string;
  title: string | null;
  status: string;
  phase?: string | null;
  waiting?: ReadonlyArray<string>;
}
export interface Repo {
  path: string;
  backend: string | null;
  from?: ReadonlyArray<string>;
  policy?: string | null;
  open?: number | null;
  beads?: boolean;
  entire?: boolean;
  issues?: ReadonlyArray<Issue> | null;
  review?: ReadonlyArray<string> | false | null;
}

export const short = (path: string, home: string) =>
  path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
export const flat = (text: string) => text.replaceAll(/[\p{White_Space}\p{Cc}]+/gu, " ").replaceAll(/^ | $/g, "");
export const cut = (text: string, n: number) => {
  const chars = Array.from(text);
  return chars.length > n
    ? `${chars
        .slice(0, n - 1)
        .join("")
        .replace(/ +$/, "")}…`
    : text;
};
export const who = (d: Desk) => (d.bg ? `background Shep ${d.name ?? d.address}` : `desk ${d.address}`);
// A missing checkout can't identify its repo. Only use a matching handoff for display.
export const deskRepo = (d: Desk, records: Records) => {
  if (!d.repo && d.missing_folder && d.issue && d.space) {
    for (const row of records.values()) {
      if (row.issue === d.issue && row.desk === d.address && row.space === d.space && row.path === d.missing_folder) {
        return row.repo;
      }
    }
  }
  return d.repo;
};
export const deskStatus = (d: Desk) => {
  const note = d.missing_folder ? ", orphaned session" : d.stale_code ? ", may run stale code" : "";
  return `${who(d)} ${d.state}${note}`;
};
export const deskNotice = (d: Desk, home: string) => {
  if (d.missing_folder) {
    return `${who(d)} has an orphaned session: folder ${short(d.missing_folder, home)} is missing`;
  }
  if (!d.stale_code) {
    return undefined;
  }
  const restart = d.bg
    ? "let it report, then start a new one with bercail shep bg"
    : `bercail desk restart ${d.address} once it is idle`;
  return `${who(d)} may run bercail code older than what is installed; restart it: ${restart}`;
};
export const state = Effect.map(Paths, (p) => p.bstackState ?? p.state);
export const stateDir = Effect.map(state, (dir) => `${dir}/shep`);
export const self = Effect.gen(function* () {
  const root = yield* variable("BERCAIL_ROOT");
  return (yield* variable("BERCAIL_SELF")) ?? (root ? `${root}/bin/bercail` : "bercail");
});
export const queueWait = variable("BERCAIL_SHEP_QUEUE_WAIT").pipe(Effect.map((v) => Number(v ?? 6)));
export const atomic = (path: string, text: string) =>
  Effect.gen(function* () {
    const dir = dirname(path);
    yield* (yield* FileSystem.FileSystem).makeDirectory(dir, { recursive: true });
    yield* writeWhole(dir, ".shep-", path, text);
  });
export const problem = (message: string) =>
  Console.error(`bercail shep: ${message}`).pipe(Effect.andThen(Effect.fail(new ExitWith({ code: 1 }))));
export const badUsage = (message: string) => usage(`bercail shep: ${message}`);
export const validId = (id: string) =>
  /^[A-Za-z0-9._-]+$/.test(id) || isTrail(id)
    ? Effect.void
    : problem(`issue id '${id}' is neither a beads id nor a trail (trail:N)`);

export const directory = (path: string) =>
  FileSystem.FileSystem.use((fs) => fs.stat(path)).pipe(
    Effect.map((s) => s.type === "Directory"),
    Effect.orElseSucceed(() => false),
  );
// Only fall back when the recorded worktree has gone, not when it changed repos.
export const mainOf = (path: string, fallback = "") =>
  Effect.gen(function* () {
    if (yield* directory(path)) {
      return yield* mainCheckout(path);
    }
    return fallback && (yield* directory(fallback)) ? yield* mainCheckout(fallback) : undefined;
  });

// Bound the whole group, including helpers that inherited the output pipe.
export const run = (
  command: string,
  args: ReadonlyArray<string>,
  cwd: string | undefined,
  timeout: number,
  stdin?: string,
) =>
  Effect.gen(function* () {
    const vars = yield* (yield* Env).vars;
    // A named checkout wins over inherited addressing. Keep who writes.
    const env =
      command === "bd"
        ? Object.fromEntries(Object.entries(vars).filter(([k]) => k === "BEADS_ACTOR" || !/^(BD_|BEADS_|GIT_)/.test(k)))
        : vars;
    const result = yield* (yield* Proc)
      .run(command, args, {
        env,
        cwd,
        timeout,
        killGroup: true,
        boundChild: true,
        keepOutputOnSignal: true,
        keepOutputOnTimeout: true,
        stdin: stdin === undefined ? undefined : new TextEncoder().encode(stdin),
      })
      .pipe(Effect.mapError(() => new RunError({ message: `could not run ${command}`, status: 127 })));
    if (result.exitCode !== 0) {
      return yield* new RunError({
        message: `${command} exited ${result.exitCode}`,
        status: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
      });
    }
    return result.stdout.replace(/\n+$/, "");
  });
export const bd = (args: ReadonlyArray<string>, cwd: string, seconds = 2, stdin?: string) =>
  run("bd", args, cwd, seconds * 1000, stdin);

// Missing is distinct from unreadable: cleanup must never confuse the two.
export const bdIssue = (cwd: string, id: string, seconds = 2, tries = 1) =>
  Effect.gen(function* () {
    for (let attempt = 1; ; attempt++) {
      const result = yield* bd(["show", id, "--json"], cwd, seconds).pipe(Effect.result);
      let rc = 2;
      let why = "bd answered with no JSON";
      if (result._tag === "Success") {
        const raw = yield* jsonOf(result.success);
        if (raw !== undefined) {
          const one: unknown = Array.isArray(raw) ? raw[0] : raw;
          return isJsonObject(one) && one.id ? one : undefined;
        }
      } else {
        const e = result.failure;
        rc = e.status ?? 2;
        const raw = yield* jsonOf(e.stdout ?? "");
        const error = isJsonObject(raw) && typeof raw.error === "string" ? raw.error : "";
        if (rc === 1 && error.startsWith("no issues found")) {
          return undefined;
        }
        if (rc === 1 && error.includes("workspace gate busy") && attempt < tries) {
          yield* Effect.sleep(500);
          continue;
        }
        const detail = e.stderr?.replace(/\n+$/, "");
        why =
          rc === 124
            ? `no answer within ${seconds} seconds${detail ? `: ${detail}` : ""}`
            : error || detail || `status ${rc}`;
      }
      yield* Console.error(`bd show ${id} in ${cwd} failed: ${why}`);
      return yield* new ExitWith({ code: rc === 1 ? 2 : rc });
    }
  });

// The board and brief report probe results, not their tools' diagnostics.
export const quiet = Effect.updateService(Console.Console, (current) =>
  Object.assign({}, current, { error: () => undefined }),
);

export const described = (root: string, skipIds: boolean) =>
  Effect.gen(function* () {
    const read = yield* descState(root, skipIds);
    if ("error" in read) {
      return { ok: false, why: "describe check did not run" };
    }
    const { fails } = read.state;
    return {
      ok: !fails.length,
      why: (fails[0] ?? "").replaceAll(`${root}/`, "") + (fails.length > 1 ? ` (+${fails.length - 1} more)` : ""),
    };
  });

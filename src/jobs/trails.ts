// Trails as jobs: in an Entire repo the job is a trail, named trail:<n> wherever
// a beads id goes. The trail holds the ask; this machine keeps the rest, which
// the trail cannot hold (`entire trail update` has no metadata flag): the job
// record (desk, session, pid), the same fields as beads' bercail_task, and the
// job's comments (the handoff, todo links, the desk's report). Entire refuses
// trail comments from an agent session, so reports stay here.
//
// Entire has no dependency field: a line "Blocked by: #12, #15" in a trail's
// body names the trails of its project that must close or merge first.
import { resolve } from "node:path";
import { Clock, Effect, Option, Schema } from "effect";
import { runner } from "../exec.ts";
import { realPath } from "../files.ts";
import { decodeFields, decodeRecord, loose, nullable, parseJson } from "../json.ts";
import { variable } from "../platform/env.ts";

// unknown: Entire answered, and the repo has no such trail. Without it, the read may have failed.
export class JobError extends Schema.TaggedError<JobError>()("JobError", {
  message: Schema.String,
  unknown: Schema.optional(Schema.Boolean),
}) {}

const field = Schema.optional(Schema.Unknown);

// A trail as entire prints it. The fields bercail passes on keep their type;
// a body that is not text fails, as the old split did, rather than read as none.
export const Trail = Schema.Struct({
  number: field,
  id: field,
  url: field,
  title: field,
  status: field,
  phase: field,
  priority: field,
  type: field,
  body: nullable(Schema.String),
  repoIds: field,
  changes: field,
});
export type Trail = typeof Trail.Type;

// One change of a trail.
export const Change = Schema.Struct({
  repository: field,
  repositoryId: field,
  number: field,
  branch: field,
  base: field,
  status: field,
  url: field,
  mergeability: loose(Schema.Struct({ head_sha: field })),
});
export type Change = typeof Change.Type;

const TrailPage = Schema.Struct({ items: field, nextPageToken: field });
const RepoView = Schema.Struct({ repoId: field, id: field });

export const TRAIL = /^trail:([1-9][0-9]{0,8})$/;
export const isTrail = (id: string): boolean => TRAIL.test(id);
// The project trail's number, from trail:<n>.
export const trailNumber = (id: string): Effect.Effect<string, JobError> => {
  const match = TRAIL.exec(id);
  return match
    ? Effect.succeed(match[1])
    : Effect.fail(
        new JobError({ message: `${id} is not a trail job; a trail is trail:<n>, its project trail number` }),
      );
};

// execFileSync gave jobs 8 MiB of output.
const exec = runner(/^GIT_/, { GIT_TERMINAL_PROMPT: "0" }, 8 * 1024 * 1024);
export const run = (command: string, args: ReadonlyArray<string>, cwd: string, timeout = 20_000, stdin?: string) =>
  exec(command, args, cwd, timeout, stdin);

// The main checkout of the repo DIR is in: one repo, one key, from any worktree.
export const mainOf = (dir: string) =>
  Effect.gen(function* () {
    const first = (yield* run("git", ["worktree", "list", "--porcelain"], yield* realPath(dir))).split("\n")[0];
    return yield* realPath(first.slice("worktree ".length));
  });

// The repo's main checkout, from --repo or here.
export const repoOf = (repo: Option.Option<string>) => {
  const dir = Option.getOrElse(repo, () => process.cwd());
  return mainOf(resolve(dir)).pipe(
    Effect.mapError(() => new JobError({ message: `${dir} is not a git checkout; pass the trail's repo with --repo` })),
  );
};

// The checks every op on one trail runs first: the repo, then the id.
export const forTrail = (repo: Option.Option<string>, id: string) =>
  Effect.gen(function* () {
    const main = yield* repoOf(repo);
    yield* trailNumber(id);
    return main;
  });

const entireBin = Effect.map(variable("ENTIRE_BIN"), (bin) => bin || "entire");

// entire, from the repo's main checkout so it finds the repo from origin. Its
// own message on failure: offline, logged out, or no such trail.
export const entire = (repo: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    return yield* parseJson(yield* run(yield* entireBin, args, repo));
  }).pipe(
    Effect.mapError((error) => {
      const why = (error._tag === "RunError" ? error.stderr || error.message : error.message).trim().split("\n")[0];
      return new JobError({
        message: `entire ${args.slice(0, 3).join(" ")} failed in ${repo}: ${why} (trails need the network and the person's Entire login)`,
        unknown: /^project trail #\d+ not found\b/.test(why),
      });
    }),
  );

// Keep Entire's refusal. An unreadable answer on success is not a failed merge.
export const entireMerge = (repo: string, target: string) =>
  Effect.gen(function* () {
    return yield* run(yield* entireBin, ["trail", "merge", target, "--json"], repo);
  }).pipe(
    Effect.mapError(
      (error) =>
        new JobError({
          message: `entire trail merge ${target} failed in ${repo}, and nothing was closed:\n${(error.stderr || error.stdout || error.message).trim()}`,
        }),
    ),
  );

// The Entire project of the repo's origin: et/<project> for an Entire remote
// (entire://host/et/<project>/<repo>), gh/<owner> for GitHub.
export const trailProject = (repo: string) =>
  Effect.gen(function* () {
    const url = yield* run("git", ["remote", "get-url", "origin"], repo);
    const hosted = /^entire:\/\/[^/]+\/([^/]+)\/([^/]+)\/[^/]+?(?:\.git)?\/?$/.exec(url);
    if (hosted) {
      return `${hosted[1]}/${hosted[2]}`;
    }
    const github = /github\.com[:/]([^/]+)\/[^/]+?(?:\.git)?\/?$/.exec(url);
    if (github) {
      return `gh/${github[1]}`;
    }
    return yield* new JobError({
      message: `origin of ${repo} (${url}) is neither Entire nor GitHub; no trail project`,
    });
  });

// A project trail by its own number or by one of its changes (<repo>/<n>).
export const showSelector = (repo: string, ref: string) =>
  entire(repo, ["trail", "show", ref, "--json"]).pipe(
    Effect.flatMap(decodeFields(Trail, `entire trail show ${ref} for ${repo} returned a trail bercail cannot read`)),
  );

export const trailShow = (repo: string, id: string) =>
  Effect.gen(function* () {
    const n = yield* trailNumber(id);
    const trail = yield* showSelector(repo, n);
    if (String(trail.number) !== n) {
      return yield* new JobError({ message: `entire trail show ${n} for ${repo} did not return trail ${n}` });
    }
    return trail;
  });

// The open trails of this repo, or with `project` every trail of its project,
// in one list call (and its pages): the board never reads a trail at a time.
// --repo keeps out the trails of the project's other repos; the project list,
// read only for blockers, has the closed ones too. Only the text board can
// show a partial list. It gives both reads the same deadline.
export const repoTrails = (repo: string, project = false, deadline?: number) =>
  Effect.gen(function* () {
    const name = yield* trailProject(repo);
    const scope = project
      ? []
      : ["--repo", yield* run("git", ["remote", "get-url", "origin"], repo), "--status", "open"];
    const items: Array<Trail> = [];
    let token = "";
    for (let page = 0; page < 20; page++) {
      const read = entire(repo, [
        "trail",
        "list",
        "--project",
        name,
        ...scope,
        "--limit",
        "100",
        "--json",
        ...(token ? ["--page-token", token] : []),
      ]).pipe(Effect.flatMap(decodeFields(TrailPage, `entire trail list for ${repo} returned no items array`)));
      // Without the first repo page there is no snapshot to keep.
      const remaining =
        deadline !== undefined && (project || page > 0) ? deadline - (yield* Clock.currentTimeMillis) : undefined;
      if (remaining !== undefined && remaining <= 0) {
        break;
      }
      const out =
        remaining === undefined
          ? yield* read
          : yield* read.pipe(Effect.timeoutOrElse({ duration: remaining, orElse: () => Effect.succeed(null) }));
      if (out === null) {
        break;
      }
      // An answer of another shape is not an empty list.
      if (!Array.isArray(out.items)) {
        return yield* new JobError({ message: `entire trail list for ${repo} returned no items array` });
      }
      items.push(
        ...(yield* Effect.forEach(
          out.items,
          decodeRecord(Trail, `entire trail list for ${repo} returned a trail bercail cannot read`),
        )),
      );
      if (out.nextPageToken === undefined || out.nextPageToken === null) {
        return { items, cut: false };
      }
      if (typeof out.nextPageToken !== "string" || !out.nextPageToken) {
        return yield* new JobError({ message: `entire trail list for ${repo} returned a page token that is not one` });
      }
      token = out.nextPageToken;
    }
    if (deadline === undefined) {
      return yield* new JobError({ message: `more than 2000 trails in ${name}; the list is cut` });
    }
    return { items, cut: true };
  });

// A line that ends in "Blocked by: #12, #15" after other words: Entire once
// stored an updated body as one line (bercail-oas5), and a blocker still counts.
// Only Shep's capitalized marker, so prose like "not blocked by: #4" is no blocker.
const trailingBlockers = /\sBlocked by\s*:\s*#[1-9][0-9]{0,8}(?:\s*,\s*#[1-9][0-9]{0,8})*\s*$/;

// The trail numbers a body's "Blocked by:" lines name, and the first line that
// is not a list of #N.
export function blockedBy(body: string) {
  const numbers: Array<string> = [];
  let malformed: string | null = null;
  const lines = body.split("\n").map((l) => (/^\s*blocked by\s*:/i.test(l) ? l : trailingBlockers.exec(l)?.[0]));
  for (const line of lines.filter((l) => l !== undefined)) {
    const items = line
      .replace(/^\s*blocked by\s*:/i, "")
      .split(",")
      .map((item) => item.trim());
    if (items.every((item) => /^#[1-9][0-9]{0,8}$/.test(item))) {
      numbers.push(...items.map((item) => item.slice(1)));
    } else {
      malformed ??= line.trim();
    }
  }
  return { numbers: [...new Set(numbers)], malformed };
}

// One project list covers every blocker missing from the repo pages. Return
// whether it was cut: a blocker we didn't reach might still exist.
export const knowBlockers = (
  repo: string,
  trails: ReadonlyArray<Trail>,
  known: Map<string, Trail>,
  deadline?: number,
) =>
  Effect.gen(function* () {
    if (trails.every((t) => blockedBy(t.body || "").numbers.every((n) => known.has(n)))) {
      return false;
    }
    const { items, cut } = yield* repoTrails(repo, true, deadline);
    for (const t of items) {
      if (!known.has(String(t.number))) {
        known.set(String(t.number), t);
      }
    }
    return cut;
  });

// What a trail still waits on: each blocker that is neither closed nor merged
// (phase complete), or that `known` (after knowBlockers) does not have, and a
// line that cannot be read. Empty is ready.
export function waitingOn(trail: Trail, known: ReadonlyMap<string, Trail>, blockersCut = false): Array<string> {
  const { numbers, malformed } = blockedBy(trail.body || "");
  const waiting: Array<string> = [];
  for (const n of numbers) {
    const blocker = known.get(n);
    if (!blocker) {
      waiting.push(`#${n} (${blockersCut ? "not checked" : "no such trail"})`);
    } else if (blocker.status !== "closed" && blocker.phase !== "complete") {
      waiting.push(`#${n}`);
    }
  }
  if (malformed) {
    waiting.push(`an unreadable line: ${malformed} (write it as Blocked by: #12, #15)`);
  }
  return waiting;
}

// The trail, if it is one of this checkout's repo: the same number in another
// repo of the project is another job.
export const ownTrail = (repo: string, id: string) =>
  Effect.gen(function* () {
    const trail = yield* trailShow(repo, id);
    const view = yield* entire(repo, ["repo", "view", "--json"]).pipe(
      Effect.flatMap(decodeFields(RepoView, `entire repo view for ${repo} returned no repo`)),
    );
    const repoId = view.repoId ?? view.id;
    if (typeof repoId !== "string" || !repoId) {
      return yield* new JobError({ message: `entire repo view for ${repo} returned no repo id` });
    }
    if (!Array.isArray(trail.repoIds)) {
      return yield* new JobError({ message: `entire trail show for ${id} did not say which repos it belongs to` });
    }
    if (!trail.repoIds.includes(repoId)) {
      return yield* new JobError({
        message: `${id} is not a trail of ${repo}; use the checkout of the repo it belongs to`,
        unknown: true,
      });
    }
    return { ...trail, repoId };
  });

// What one trail waits on, read only when its body names blockers: the repo's
// open trails first, the project's only for a blocker they lack.
export const trailWaits = (repo: string, trail: Trail) =>
  Effect.gen(function* () {
    const { numbers, malformed } = blockedBy(trail.body || "");
    if (!numbers.length && !malformed) {
      return [];
    }
    const known = new Map((yield* repoTrails(repo)).items.map((t) => [String(t.number), t]));
    yield* knowBlockers(repo, [trail], known);
    return waitingOn(trail, known);
  });

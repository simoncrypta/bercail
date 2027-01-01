// What this machine keeps of a trail job: its record and its comments.
import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import type { Option } from "effect";
import { Clock, Effect } from "effect";
import { exists, makeDirectory, readDirectory, readJson, readText, rename, sourceExists, writeText } from "../files.ts";
import { isJsonObject, parseJson } from "../json.ts";
import { Paths } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { forTrail, JobError, ownTrail, run, trailNumber } from "./trails.ts";

// ~/.local/state/bercail/jobs/<repo-key>/: the repo's folder name and a hash
// of its main checkout's path, so two clones never share records.
export const jobDir = (repo: string) =>
  Effect.map(Paths, (paths) =>
    join(paths.state, "jobs", `${basename(repo)}-${createHash("sha256").update(repo).digest("hex").slice(0, 12)}`),
  );
const recordFile = (repo: string, id: string) =>
  Effect.gen(function* () {
    return join(yield* jobDir(repo), `${yield* trailNumber(id)}.json`);
  });
const commentsFile = (repo: string, id: string) =>
  Effect.gen(function* () {
    return join(yield* jobDir(repo), `${yield* trailNumber(id)}.comments.jsonl`);
  });

// The job record: bercail_task's fields, or null before the first dispatch.
export const readRecord = (repo: string, id: string) =>
  Effect.gen(function* () {
    const file = yield* recordFile(repo, id);
    if (!(yield* sourceExists(file))) {
      return null;
    }
    const record = yield* readJson(file);
    if (!isJsonObject(record)) {
      return yield* new JobError({ message: `the job record in ${file} is not an object` });
    }
    return record;
  });

// Replace the record whole, by rename, so a reader never sees half of it.
// Dispatch holds the repo's lock around its read and write.
export const writeRecord = (repo: string, id: string, record: unknown) =>
  Effect.gen(function* () {
    const file = yield* recordFile(repo, id);
    yield* makeDirectory(yield* jobDir(repo), { recursive: true, mode: 0o700 });
    yield* writeText(`${file}.tmp`, JSON.stringify(record) + "\n", { mode: 0o600 });
    yield* rename(`${file}.tmp`, file);
  });

// Every record of the repo, as {id, record}.
export const records = (repo: string) =>
  Effect.gen(function* () {
    const dir = yield* jobDir(repo);
    if (!(yield* exists(dir))) {
      return [];
    }
    return yield* Effect.forEach(
      (yield* readDirectory(dir)).filter((f) => /^[1-9][0-9]*\.json$/.test(f)),
      (f) => Effect.map(readJson(join(dir, f)), (record) => ({ id: `trail:${f.slice(0, -5)}`, record })),
    );
  });

// Comments as bd prints them: {text, author, created_at}, oldest first.
export const comments = (repo: string, id: string) =>
  Effect.gen(function* () {
    const file = yield* commentsFile(repo, id);
    if (!(yield* exists(file))) {
      return [];
    }
    return yield* Effect.forEach((yield* readText(file)).split("\n").filter(Boolean), parseJson);
  });

// One line, appended: a comment never rewrites another. The author is bd's:
// BEADS_ACTOR (an agent's role and terminal), else git's user.name, else USER.
const addComment = (repo: string, id: string, text: string) =>
  Effect.gen(function* () {
    if (!text.trim()) {
      return yield* new JobError({ message: "the comment is empty; pass its text on stdin" });
    }
    const user = (yield* variable("USER")) || "?";
    const author =
      (yield* variable("BEADS_ACTOR")) ||
      (yield* run("git", ["config", "user.name"], repo).pipe(Effect.orElseSucceed(() => ""))) ||
      user;
    const comment = {
      text: text.replace(/\s+$/, ""),
      author,
      created_at: new Date(yield* Clock.currentTimeMillis).toISOString(),
    };
    yield* makeDirectory(yield* jobDir(repo), { recursive: true, mode: 0o700 });
    yield* writeText(yield* commentsFile(repo, id), JSON.stringify(comment) + "\n", { mode: 0o600, flag: "a" });
    return comment;
  });

// job comment, and desk answer's note on a trail: TEXT is read once the trail is the repo's.
export const commentTrail = <E, R>(repo: Option.Option<string>, id: string, text: Effect.Effect<string, E, R>) =>
  Effect.gen(function* () {
    const main = yield* forTrail(repo, id);
    // The trail must be this repo's: a comment never points at a trail that is not.
    yield* ownTrail(main, id);
    yield* addComment(main, id, yield* text);
    return main;
  });

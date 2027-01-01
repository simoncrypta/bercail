// The entire-dispatch routine's query, run = "entire-dispatch"
// (docs/routines.md#the-entire-dispatch-routine): a cloud dispatch of the last
// day's work in Shep's repos on Entire, written to routines/<name>/<date>.md,
// and one finding that names the file. Never --local: that spends the local
// agent's tokens. A dry run dispatches nothing and writes nothing.
import { closeSync, openSync } from "node:fs";
import { Effect, FileSystem } from "effect";
import { git } from "./git.ts";
import { byBytes, compact, isJsonObject, jsonOf, messageOf } from "./json.ts";
import { writeWhole } from "./notify/inbox.ts";
import { Proc } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";
import { entireSettings, originUrl } from "./repo.ts";
import { failed, localStamp, out, routineFiles } from "./routineList.ts";
import { now } from "./routineRun.ts";
import { repoList } from "./shep/sources.ts";

const lastLine = (text: string) => text.replace(/\n$/, "").split("\n").at(-1) ?? "";
const because = (stderr: string) => lastLine(stderr) && `: ${lastLine(stderr)}`;

const tempFile = Effect.gen(function* () {
  const path = yield* (yield* FileSystem.FileSystem).makeTempFileScoped();
  const open = Effect.sync(() => openSync(path, "w"));
  return { path, fd: yield* Effect.acquireRelease(open, (fd) => Effect.sync(() => closeSync(fd))) };
});

// Its output goes to files: a pipe stays open as long as a process entire leaves
// running holds it, and the run would wait for that one too.
const entire = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { readFileString } = yield* FileSystem.FileSystem;
    const [stdout, stderr] = [yield* tempFile, yield* tempFile];
    const fds = { stdoutFd: stdout.fd, stderrFd: stderr.fd };
    const { exitCode } = yield* (yield* Proc).run("entire", args, { ...fds, keepOutputOnSignal: true });
    return { exitCode, stdout: yield* readFileString(stdout.path), stderr: yield* readFileString(stderr.path) };
  }).pipe(
    Effect.scoped,
    Effect.catch((error) =>
      Effect.succeed({ exitCode: 127, stdout: "", stderr: `could not run entire: ${messageOf(error.cause ?? error)}` }),
    ),
  );

// The repo's slug on Entire, gh/<owner>/<repo> or et/<project>/<repo>: its
// origin is on Entire, or on GitHub with Entire capturing the checkout.
const slugOf = (main: string) =>
  Effect.gen(function* () {
    const url = ((yield* originUrl(main)) ?? "").replace(/\/$/, "").replace(/\.git$/, "");
    const hosted = /^entire:\/\/[^/]+\/((?:et|gh)\/[^/]+\/[^/]+)$/.exec(url);
    if (hosted) {
      return hosted[1];
    }
    const github = /^(?:https:\/\/|ssh:\/\/git@|git@)github\.com[:/]([^/]+\/[^/]+)$/.exec(url);
    return github && (yield* entireSettings(main))?.on ? `gh/${github[1]}` : undefined;
  });

// The jurisdictions entire repo view places a repo in, or none for its null.
const placesOf = (slug: string, view: string) =>
  Effect.gen(function* () {
    const read = yield* jsonOf(view);
    if (read === null) {
      return undefined;
    }
    const placements = isJsonObject(read) ? (read.placements ?? []) : undefined;
    if (!Array.isArray(placements) || !placements.every(isJsonObject)) {
      return yield* failed(`entire repo view /${slug} --json printed something other than JSON`);
    }
    const places = placements.flatMap(({ jurisdiction }) => (typeof jurisdiction === "string" ? [jurisdiction] : []));
    return [...new Set(places)].sort(byBytes);
  });

export const routineEntireDispatch = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = `${(yield* routineFiles()).dir}/${name}`;
    const dry = (yield* variable("BERCAIL_ROUTINE_DRY_RUN")) === "1";

    // Each of Shep's repos on Entire once, in Shep's order, with no places when
    // Entire did not show it. Two clones of a repo are one repo, and both count
    // for its commits.
    const repos: Array<{ slug: string; places: ReadonlyArray<string> | undefined }> = [];
    const clones: Array<{ slug: string; main: string }> = [];
    let why = "";
    for (const { path: main } of yield* repoList()) {
      const slug = yield* slugOf(main);
      if (slug === undefined) {
        continue;
      }
      clones.push({ slug, main });
      if (repos.some((repo) => repo.slug === slug)) {
        continue;
      }
      const view = yield* entire(["repo", "view", `/${slug}`, "--json"]);
      if (view.exitCode === 0) {
        repos.push({ slug, places: yield* placesOf(slug, view.stdout) });
      } else {
        repos.push({ slug, places: undefined });
        why = lastLine(view.stderr);
      }
    }
    if (repos.length === 0) {
      return yield* failed(
        "none of Shep's repos is on Entire (bercail shep repos): an origin on Entire, or on GitHub with Entire enabled",
      );
    }

    // A dispatch covers at most 5 repos, in one jurisdiction: the one most of them
    // are in, the first one Shep's order meets on a tie. The rest are left out.
    const within = (place: string) => repos.filter(({ places }) => places?.includes(place));
    const [jurisdiction] = [...new Set(repos.flatMap(({ places }) => places ?? []))].sort(
      (a, b) => within(b).length - within(a).length,
    );
    const there = jurisdiction === undefined ? [] : within(jurisdiction);
    const picked = there.slice(0, 5);
    const left = repos
      .flatMap((repo) => {
        const { slug, places } = repo;
        if (picked.includes(repo)) {
          return [];
        }
        if (places === undefined) {
          return `${slug} (Entire did not show it)`;
        }
        return `${slug} (${there.includes(repo) ? "past 5" : `in ${places.join(", ")}, not ${jurisdiction ?? null}`})`;
      })
      .join(", ");
    if (picked.length === 0) {
      return yield* failed(`Entire did not show any of Shep's repos on it: ${left}${why && `; it said: ${why}`}`);
    }

    if (!dry) {
      const file = `${dir}/left-out`;
      yield* fs.makeDirectory(dir, { recursive: true }).pipe(
        Effect.andThen(
          left === "" ? fs.remove(file, { force: true }) : writeWhole(dir, "left-out.", file, `${left}\n`),
        ),
        Effect.mapError(() => failed(`could not write ${file}`)),
      );
    }

    // Quiet when none of their checkouts has a commit in the window, on any
    // branch. --since-as-filter: --since stops at the first older commit, and
    // would miss a recent one behind a backdated tip.
    let active = false;
    for (const { slug, main } of clones) {
      if (!picked.some((repo) => repo.slug === slug)) {
        continue;
      }
      const recent = ["log", "--all", "--since-as-filter=24.hours.ago", "-1", "--format=%H"];
      const log = yield* git(["-C", main, ...recent], { quiet: true });
      if (log.exitCode !== 0) {
        return yield* failed(`git log failed in ${main}${because(log.stderr)}`);
      }
      active ||= log.stdout !== "";
    }
    if (!active) {
      return;
    }

    const day = localStamp(yield* now).slice(0, 10);
    const file = `${dir}/${day}.md`;
    const slugs = picked.map(({ slug }) => slug);
    if (!dry) {
      const scope = ["--repos", slugs.join(","), "--jurisdiction", jurisdiction];
      const ran = yield* entire(["dispatch", ...scope, "--since", "1d", "--voice", "neutral"]);
      if (ran.exitCode !== 0) {
        return yield* failed(`entire dispatch failed (status ${ran.exitCode})${because(ran.stderr)}`);
      }
      if (ran.stdout === "") {
        return yield* failed("entire dispatch printed nothing");
      }
      yield* writeWhole(dir, `${day}.md.`, file, ran.stdout).pipe(
        Effect.mapError(() => failed(`could not write ${file}`)),
      );
    }
    const title = `Entire dispatch for ${day}, ${slugs.length} repos: ${file}`;
    const detail = `${slugs.join(", ")}${left && `; left out ${left}`}`;
    yield* out(`${compact({ key: `entire-dispatch:${day}`, title, detail })}\n`);
  });

import { Buffer } from "node:buffer";
import { Console, Effect, Schema } from "effect";
import { Argument, Command } from "effect/cli";
import { writeText } from "../files.ts";
import { at, compact, isJsonObject, savedJson } from "../json.ts";
import type { ProcOptions } from "../platform/capabilities.ts";
import { Env, Proc } from "../platform/capabilities.ts";
import { saved } from "../reviewCard.ts";
import { GatheredPr, reviewOid } from "../reviewFlags.ts";
import { ExitWith, Failed } from "./failed.ts";

const fields = "number,title,body,url,author,isDraft,baseRefName,headRefName,headRefOid,baseRefOid";
const gathered = Schema.is(GatheredPr);
const scratch = { mode: 0o600, flag: "wx" } as const;

// Origin has no linked issues or rollup. Keep native fields alongside the
// GitHub names used by discovery, the intent notes and the saved review.
const originView = (pr: Schema.JsonObject) => {
  const { author, files } = pr;
  return Object.assign(pr, {
    isCrossRepository: false,
    closingIssuesReferences: [],
    statusCheckRollup: [],
    author: isJsonObject(author)
      ? Object.assign(author, { login: author.login ?? author.displayName ?? author.id ?? "" })
      : { login: author ?? "" },
    files: Array.isArray(files)
      ? files.map((f: Schema.Json) =>
          isJsonObject(f) ? Object.assign(f, { changeType: f.changeKind ?? "modified" }) : f,
        )
      : [],
  });
};

// gh (bounded, as bash's _git_backend_bounded: 124 on its deadline) or origin.
// EXTRA: a folder to run in, or where its output goes.
export const forgeRunner = (
  origin: boolean,
  seconds: number,
  extra?: Pick<ProcOptions, "cwd" | "stdoutFd" | "stderrFd" | "killAfter">,
) =>
  Effect.gen(function* () {
    const proc = yield* Proc;
    const env = yield* (yield* Env).vars;
    return (...args: Array<string>) =>
      proc
        .run(origin ? "origin" : "gh", args, {
          env,
          stdoutEncoding: "latin1",
          keepOutputOnSignal: true,
          ...extra,
          ...(origin
            ? null
            : { timeout: seconds * 1000, killGroup: true, boundChild: true, keepOutputOnTimeout: true }),
        })
        .pipe(
          // Keep the BOM and all original formatting of GitHub JSON.
          Effect.map(({ stdout, stderr, exitCode }) => ({
            stdout: Buffer.from(stdout, "latin1").toString(),
            stderr,
            exitCode,
          })),
          Effect.orElseSucceed(() => ({ stdout: "", stderr: "", exitCode: 1 })),
        );
  });

const repoName = (origin: boolean, slug: string) => (origin ? slug.slice(slug.indexOf("/") + 1) : slug);

const failed = (message = "", code = 1) => Effect.fail({ message, code });

// The entry and the remaining views save the same inputs, but only the entry
// prefixes a failure with the requested PR and repository.
export const forgeView = (origin: boolean, slug: string, dir: string, seconds: number, n: number) =>
  Effect.gen(function* () {
    if (n <= 0) {
      return yield* failed();
    }
    const extra = origin ? "files" : "isCrossRepository,closingIssuesReferences,files,statusCheckRollup";
    const run = yield* forgeRunner(origin, seconds);
    const repo = repoName(origin, slug);
    const keys = `${fields},${extra}`;
    const { stdout, stderr, exitCode } = yield* run("pr", "view", String(n), "-R", repo, "--json", keys);
    if (exitCode !== 0) {
      return yield* failed(stderr.replace(/\n+$/, ""), exitCode);
    }
    const raw = yield* savedJson(stdout);
    const pr = origin && isJsonObject(raw) ? originView(raw) : raw;
    if (
      !gathered(pr) ||
      pr.number !== n ||
      !reviewOid.test(pr.headRefOid) ||
      (pr.baseRefOid && !reviewOid.test(pr.baseRefOid))
    ) {
      return yield* failed(`invalid PR data for #${n}`);
    }
    yield* writeText(`${dir}/pr-${n}.json`, origin ? `${compact(pr)}\n` : stdout, scratch).pipe(
      Effect.catch(() => failed()),
    );
  });

export const reviewForge = Command.make(
  "forge",
  {
    phase: Argument.String("phase"),
    backend: Argument.String("backend"),
    slug: Argument.String("slug"),
    dir: Argument.String("dir"),
    seconds: Argument.Int("seconds"),
    numbers: Argument.Int("pr").pipe(Argument.variadic()),
  },
  ({ phase, backend, slug, dir, seconds, numbers }) =>
    Effect.gen(function* () {
      const origin = backend === "origin";
      const repo = repoName(origin, slug);
      const run = yield* forgeRunner(origin, seconds);
      const view = (n: number) =>
        forgeView(origin, slug, dir, seconds, n).pipe(
          Effect.catch(({ message, code }) =>
            Effect.andThen(
              message ? Console.error(message) : Effect.void,
              Effect.fail(code === 124 ? new ExitWith({ code }) : new Failed()),
            ),
          ),
        );
      const checks = (n: number) =>
        Effect.gen(function* () {
          const keys = origin ? "name,status,conclusion,detailsUrl" : "name,bucket,state,workflow,link";
          // Pending and failing checks can return JSON on a nonzero exit.
          const { stdout } = yield* run("pr", "checks", String(n), "-R", repo, "--json", keys);
          yield* writeText(`${dir}/checks-${n}.json`, stdout, scratch);
        });
      const issues = (n: number) =>
        Effect.gen(function* () {
          const pr = yield* saved(`${dir}/pr-${n}.json`, GatheredPr);
          if (pr?.number !== n) {
            return yield* new Failed();
          }
          let lines = "";
          for (const ref of origin ? [] : (pr.closingIssuesReferences ?? [])) {
            const url = at(ref, "url");
            if (typeof url !== "string" || !url || url.startsWith("-") || /[\r\n\0]/.test(url)) {
              continue;
            }
            const { stdout } = yield* run("issue", "view", url, "--json", "number,title,body,url");
            const issue = yield* savedJson(stdout);
            if (issue !== undefined) {
              lines += `${compact(issue)}\n`;
            }
          }
          yield* writeText(`${dir}/issues-${n}.jsonl`, lines, scratch);
        });
      if (!numbers.length || numbers.some((n) => n <= 0) || (phase !== "views" && phase !== "details")) {
        return yield* new Failed();
      }
      const reads = phase === "views" ? numbers.map(view) : numbers.flatMap((n) => [checks(n), issues(n)]);
      yield* Effect.all(reads, { concurrency: "unbounded", discard: true });
    }).pipe(Effect.catchTag("FileError", () => Effect.fail(new Failed()))),
);

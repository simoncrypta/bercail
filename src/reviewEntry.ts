// review-pr's starting PR, from a URL or an open branch. Close takes the same URLs.
import { Buffer } from "node:buffer";
import { Console, Effect, FileSystem, Option } from "effect";
import { die } from "./commands/config.ts";
import { ExitWith, usage } from "./commands/failed.ts";
import { forgeDetails, forgeRunner, forgeView, forgeViews } from "./commands/reviewForge.ts";
import { gatherGit } from "./commands/reviewGit.ts";
import { makeDirectory, nodeMessage, realPath, writeText } from "./files.ts";
import { gitOk } from "./git.ts";
import { Env, Paths, Proc, Which } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";
import { gitBackend } from "./repo.ts";
import { closeReview } from "./reviewClose.ts";
import { withReviewLock } from "./reviewLock.ts";
import { cloneSource, findSource } from "./reviewSource.ts";
import { discoverStack } from "./reviewStack.ts";

const isUrl = /^https?:\/\//;

const parseUrl = (url: string) =>
  Effect.gen(function* () {
    const cursor =
      /^https?:\/\/review\.cursor\.com\/pr\/([^/]+)\/([^/]+)\/([0-9]+)/.exec(url) ??
      /^https?:\/\/cursor\.com\/codebase\/([^/]+)\/([^/]+)\/pull\/([0-9]+)/.exec(url);
    if (cursor) {
      return { host: "origin.cursor.com", owner: cursor[1], repo: cursor[2], n: cursor[3], origin: true };
    }
    const pr = /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/([0-9]+)/.exec(url);
    if (!pr) {
      return yield* die(`not a pull request URL: ${url || "(none)"} (https://github.com/OWNER/REPO/pull/N)`);
    }
    return { host: pr[1], owner: pr[2], repo: pr[3], n: pr[4], origin: false };
  });

const branchPr = (branch: string, seconds: number) =>
  Effect.gen(function* () {
    if (!(yield* gitOk(["rev-parse", "--is-inside-work-tree"], { quiet: true }))) {
      return yield* die("pass a PR url, or run review-pr from a checkout of the repo");
    }
    const backend = yield* gitBackend(process.cwd());
    if (backend === 130) {
      return yield* new ExitWith({ code: 130 });
    }
    if (backend === "entire") {
      return yield* die(
        "review-pr reviews GitHub and Origin PRs; a repo hosted on Entire has trails (entire trail show)",
      );
    }
    const run = yield* forgeRunner(backend === "origin", seconds, { stderrFd: 2 });
    const listed = yield* run(
      "pr",
      "list",
      "--head",
      branch,
      "--state",
      "open",
      "--limit",
      "20",
      "--json",
      "number,url",
    );
    if (listed.exitCode !== 0) {
      const bin = backend === "origin" ? "origin" : "gh";
      if (Option.isNone(yield* (yield* Which).find(bin))) {
        yield* Console.error(`${bin}: command not found`);
      }
      return yield* die(`gh pr list --head ${branch} failed`);
    }
    // Keep jq's diagnostics and exit status for a malformed forge reply.
    const stdin = Buffer.from(`${listed.stdout.replace(/\n+$/, "")}\n`);
    const env = yield* (yield* Env).vars;
    const jq = (filter: string) =>
      Effect.gen(function* () {
        const result = yield* (yield* Proc).run("jq", ["-r", filter], { stdin, env, stderrFd: 2 });
        if (result.exitCode !== 0) {
          return yield* new ExitWith({ code: result.exitCode });
        }
        return result.stdout.replaceAll("\0", "").replace(/\n+$/, "");
      });
    const count = yield* jq("length");
    if (/^[0-9]+$/.test(count) && Number(count) > 1) {
      return yield* die(`ambiguous: ${count} open PRs have head ${branch}; pass the PR url`);
    }
    if (count !== "1") {
      return yield* die(`no open PR for branch ${branch}`);
    }
    return { backend, url: yield* jq(".[0].url") };
  });

export const entryArgs = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const invalid = usage("error: usage: bercail review-pr <PR url or branch> [--no-run]");
    let url = "";
    let branch = "";
    let run = true;
    for (const arg of args) {
      if (arg === "--no-run") {
        run = false;
      } else if (isUrl.test(arg)) {
        url = arg;
      } else if (arg.startsWith("-")) {
        return yield* invalid;
      } else {
        branch = arg;
      }
    }
    if (!url && !branch) {
      return yield* invalid;
    }
    return { url, branch, run };
  });

type EntryArgs = Effect.Success<ReturnType<typeof entryArgs>>;

const resolveEntry = ({ url, branch, run }: EntryArgs, seconds: number) =>
  Effect.gen(function* () {
    const which = yield* Which;
    for (const bin of ["jq", "git"]) {
      if (Option.isNone(yield* which.find(bin))) {
        return yield* die(`review-pr needs ${bin} on PATH`);
      }
    }
    const entry = branch ? yield* branchPr(branch, seconds) : { backend: "gh", url };
    const { host, owner, repo, n, origin } = yield* parseUrl(entry.url);
    // Only gather drops the leading zeros: the forge names its scratch files by number.
    return {
      url: entry.url,
      backend: origin ? "origin" : entry.backend,
      host,
      owner,
      repo,
      n: n.replace(/^0+(?=\d)/, ""),
      run,
    };
  });

const invalidNumber = (n: string) => `PR number ${n} is too large; check the pull request URL`;

export const reviewEntry = (args: EntryArgs, seconds: number, transfer: number, dir: string) =>
  Effect.gen(function* () {
    const entry = yield* resolveEntry(args, seconds);
    const { host, owner, repo, n } = entry;
    const slug = `${host}/${owner}/${repo}`;
    const found = yield* findSource(host, owner, repo);
    const backend = found && entry.backend !== "origin" ? yield* gitBackend(found) : entry.backend;
    if (backend === 130) {
      return yield* new ExitWith({ code: 130 });
    }
    const bin = backend === "origin" ? "origin" : "gh";
    if (Option.isNone(yield* (yield* Which).find(bin))) {
      return yield* die(`review-pr needs ${bin} on PATH`);
    }
    // Don't leave a clone behind for a PR we can't read.
    const viewError = (message: string) => die(`PR view ${n} -R ${slug}: ${message}`);
    if (!Number.isSafeInteger(Number(n))) {
      return yield* viewError(invalidNumber(n));
    }
    const view = forgeView(backend === "origin", slug, dir, seconds, Number(n));
    yield* Effect.catch(view, ({ message }) => viewError(message));
    const clone = cloneSource(host, owner, repo, backend, transfer);
    const source = found || (yield* Effect.catch(clone, () => die(`no checkout for ${slug}`)));
    const paths = yield* Paths;
    const folder = `${paths.bstackState ?? paths.state}/reviews/${slug}`;
    const lock = backend !== "origin" && source !== "";
    const file = `${dir}/pr-${n}.json`;
    const discover = discoverStack(slug, file, source, `${folder}/gt-sync`, backend, seconds, transfer).pipe(
      Effect.catch(() => die(`could not discover the ${lock ? `${backend} ` : ""}stack for PR #${n}`)),
    );
    if (lock) {
      yield* makeDirectory(folder, { recursive: true });
    }
    const busy = `${backend} stack discovery is busy; try again when it ends`;
    const locked = withReviewLock(`${folder}/${backend}`, 0, busy, discover);
    const { numbers, json } = yield* lock ? locked : discover;
    yield* writeText(`${dir}/order.json`, `${json}\n`, { mode: 0o600, flag: "wx" });
    if (!numbers.includes(n)) {
      return yield* die(`stack discovery did not include PR #${n}`);
    }
    const stack = `${folder}/stack-${numbers[0]}`;
    // Even a gather that stops before it takes context.lock says where.
    yield* Console.error(`bercail review-pr: the stack is ${stack}`);
    const main = yield* realPath(source);
    // Like cd, looking up . inside the checkout requires search permission.
    yield* (yield* FileSystem.FileSystem).stat(`${main}/.`).pipe(Effect.catch((error) => die(nodeMessage(error))));
    return { ...entry, backend, stack, main, sibling: `${main}.review-${numbers[0]}`, numbers, slug, seconds, dir };
  }).pipe(Effect.catchTag("FileError", (error) => die(error.message)));

// Under context.lock. The entry view is already in DIR. Both readers need
// all views, and even on failure neither may outlive the gather's scratch dir.
export const reviewInputs = (entry: {
  readonly backend: string;
  readonly slug: string;
  readonly dir: string;
  readonly seconds: number;
  readonly main: string;
  readonly n: string;
  readonly numbers: ReadonlyArray<string>;
}) =>
  Effect.gen(function* () {
    const { backend, slug, dir, seconds, main, n, numbers } = entry;
    const forge = { origin: backend === "origin", slug, dir, seconds };
    const invalid = numbers.find((value) => !Number.isSafeInteger(Number(value)));
    const failed = die("could not gather PR data for the stack");
    if (invalid !== undefined) {
      yield* Console.error(invalidNumber(invalid));
      return yield* failed;
    }
    const remaining = numbers.filter((value) => value !== n).map(Number);
    yield* forgeViews(forge, remaining).pipe(Effect.catch(() => failed));
    const [details, git] = yield* Effect.all(
      [Effect.isSuccess(forgeDetails(forge, numbers.map(Number))), Effect.isSuccess(gatherGit(main, dir, backend))],
      { concurrency: "unbounded" },
    );
    if (!details || !git) {
      return yield* die("gather failed while reading forge or Git inputs");
    }
  });

export const closeArgs = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const invalid = usage("error: usage: bercail review-pr close [<PR url> | N] [--stack DIR] [--force]");
    let force = false;
    let stack = (yield* variable("BERCAIL_REVIEW_STACK")) ?? "";
    let url = "";
    let n = "";
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === "--force") {
        force = true;
      } else if (arg === "--stack") {
        stack = args[++i] ?? "";
        if (!stack) {
          return yield* invalid;
        }
      } else if (isUrl.test(arg)) {
        url = arg;
      } else if (/^[0-9]+$/.test(arg)) {
        n = arg;
      } else {
        return yield* invalid;
      }
    }
    const pr = url ? yield* parseUrl(url) : undefined;
    const slug = pr ? `${pr.host}/${pr.owner}/${pr.repo}` : "";
    return yield* closeReview(slug, pr?.n ?? n, stack, force);
  });

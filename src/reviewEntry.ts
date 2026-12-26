// review-pr's starting PR, from a URL or an open branch. Close takes the same URLs.
import { Buffer } from "node:buffer";
import { Console, Effect, Option } from "effect";
import { die } from "./commands/config.ts";
import { ExitWith, usage } from "./commands/failed.ts";
import { forgeRunner } from "./commands/reviewForge.ts";
import { gitOk } from "./git.ts";
import { Env, Proc, Which } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";
import { gitBackend } from "./repo.ts";
import { closeReview } from "./reviewClose.ts";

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

export const reviewEntry = (args: ReadonlyArray<string>, seconds: number) =>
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

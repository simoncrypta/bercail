// The gather under context.lock, after the forge and Git reads.
import { rm } from "node:fs/promises";
import { Console, Effect, FileSystem } from "effect";
import { die } from "./commands/config.ts";
import { ExitWith, Failed } from "./commands/failed.ts";
import { nodeMessage, readText, writeText } from "./files.ts";
import { heedSigint } from "./git.ts";
import { isoNow } from "./notify/inbox.ts";
import { Proc } from "./platform/capabilities.ts";
import { saved } from "./reviewCard.ts";
import { reviewChecks } from "./reviewChecks.ts";
import { GatheredPr, Order, stackRow } from "./reviewFlags.ts";
import { intentMarkdown } from "./reviewIntent.ts";
import { placeWorktree } from "./reviewMove.ts";
import { runName, stackMarkdown } from "./reviewState.ts";

type Gather = Readonly<Record<"dir" | "host" | "owner" | "repo" | "git" | "worktree" | "source", string>>;

// Only write in gather scratch until every PR and the worktree are ready.
export const prepare = ({ dir, host, owner, repo, git, worktree, source }: Gather) =>
  Effect.gen(function* () {
    const order = yield* saved(`${dir}/order.json`, Order);
    if (!order || !host || !owner || !repo || !git || !worktree || !source) {
      return yield* new Failed();
    }
    const { via, trunk, numbers } = order;
    const root = numbers[0];
    const save = (name: string, text: string) => writeText(`${dir}/${name}`, text, { mode: 0o600, flag: "wx" });
    const prs = [];
    for (const n of numbers) {
      const pr = yield* saved(`${dir}/pr-${n}.json`, GatheredPr);
      const base = (yield* readText(`${dir}/base-${n}`)).replace(/\n+$/, "");
      if (pr?.number !== n || !runName(pr.headRefOid) || !base || /\s/.test(base)) {
        return yield* new Failed();
      }
      const raw = yield* readText(`${dir}/checks-${n}.json`);
      const ci = yield* reviewChecks(git, raw, pr);
      if (ci === undefined) {
        return yield* die(`could not read ${git === "origin" ? "Origin checks" : "GitHub check rollup"} for PR #${n}`);
      }
      const row = stackRow(pr, base);
      const md = yield* intentMarkdown(dir, pr, row);
      yield* save(`ci-${n}.json`, ci);
      yield* save(`intent-${n}.md`, md);
      prs.push(row);
    }
    const stack = {
      schema: "bercail.stack/v1",
      host,
      owner,
      repo,
      git,
      via,
      trunk,
      root,
      current: root,
      worktree,
      source,
      space: null,
      gathered_at: yield* isoNow,
      prs,
    };
    yield* save("stack.json", `${JSON.stringify(stack, null, 2)}\n`);
    yield* save("stack.md", stackMarkdown(stack));
    return prs;
  }).pipe(Effect.mapError(() => new Failed()));

// Scratch can be on another filesystem. mv preserves private modes and Git's byte
// paths. Finish the transfer beside the destination before replacing any file.
const stage = (dir: string, dest: string, names: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const tmp = yield* fs.makeTempDirectoryScoped({ directory: yield* fs.realPath(dest), prefix: ".publish-" });
    const args = ["--", ...names.map((name) => `${dir}/${name}`), tmp];
    const moved = yield* (yield* Proc).run("mv", args, { inheritOutput: true, keepOutputOnSignal: true }).pipe(
      Effect.flatMap(heedSigint),
      Effect.catch(() => die("review-pr needs mv on PATH")),
    );
    if (moved.exitCode !== 0) {
      return yield* new ExitWith({ code: moved.exitCode });
    }
    return tmp;
  });

export const publishReview = (gather: Gather & { readonly stack: string; readonly numbers: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const { dir, stack, numbers, worktree, source } = gather;
    const root = numbers[0];
    const retry = `could not prepare the review notes and checks for stack #${root}; check the gathered PR data and retry`;
    const prs = yield* prepare(gather).pipe(Effect.catch(() => die(retry)));
    const first = prs[0];
    if (!first || prs.length !== numbers.length || prs.some((row, i) => String(row.number) !== numbers[i])) {
      return yield* die(`incomplete review stack for #${root}`);
    }
    // Even a clean worktree can refuse a switch (for example, a locked index).
    const check = Console.error(`bercail review-pr: stack files unchanged; check the worktree at ${worktree}`);
    // The interrupt mask waits for Git, but terminal Ctrl-C hits the whole group.
    yield* placeWorktree(stack, source, worktree, first.head_sha).pipe(
      Effect.updateService(Proc, (proc) =>
        Proc.of({
          ...proc,
          run: (command, args, options) => proc.run(command, args, { ...options, deferSigint: true }),
        }),
      ),
      Effect.onInterrupt(() => check),
    );

    const fs = yield* FileSystem.FileSystem;
    let done = "no heads published";
    let at = "";
    // A stop sent only to the lock owner waits for publication, including recursive removes.
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        for (const { number: n, head_sha: sha } of prs) {
          at = `PR #${n}`;
          const head = `${stack}/pr-${n}/${sha}`;
          yield* fs.makeDirectory(head, { recursive: true });
          const snapshot = `snapshot-${n}`;
          const names = [`pr-${n}.json`, snapshot, `ci-${n}.json`, `diff-${n}`, `intent-${n}.md`];
          const tmp = yield* stage(dir, head, names);
          yield* fs.rename(`${tmp}/pr-${n}.json`, `${head}/pr.json`);
          yield* fs.remove(`${head}/source`, { recursive: true, force: true });
          yield* fs.rename(`${tmp}/${snapshot}/source`, `${head}/source`);
          const template = `${tmp}/${snapshot}/template.md`;
          if (yield* fs.exists(template)) {
            yield* fs.rename(template, `${head}/template.md`);
          } else {
            // rm -f refuses a directory, even an empty one.
            yield* Effect.tryPromise(() => rm(`${head}/template.md`, { force: true })).pipe(
              Effect.catch((error) => die(String(error.cause))),
            );
          }
          yield* fs.rename(`${tmp}/ci-${n}.json`, `${head}/ci.json`);
          yield* fs.rename(`${tmp}/diff-${n}`, `${head}/diff.patch`);
          yield* fs.rename(`${tmp}/intent-${n}.md`, `${head}/intent.md`);
          done = `published through ${at}`;
        }
        at = "stack.json";
        const tmp = yield* stage(dir, stack, ["stack.json", "stack.md"]);
        yield* fs.rename(`${tmp}/stack.json`, `${stack}/stack.json`);
        done = "published through stack.json";
        at = "stack.md";
        yield* fs.rename(`${tmp}/stack.md`, `${stack}/stack.md`);
        done = "published both stack files";
        at = "";
      }),
    ).pipe(
      Effect.scoped,
      Effect.catchTag("PlatformError", (error) => die(nodeMessage(error))),
      Effect.onError(() => {
        const stopped = at ? `; stopped at ${at}, which may be incomplete` : "";
        const progress = `worktree at ${first.head_sha}; ${done}${stopped}`;
        return Console.error(`bercail review-pr: ${progress}; run review-pr again`);
      }),
    );
  });

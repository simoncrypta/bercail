import { Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { writeText } from "../files.ts";
import { gitOk, gitOut } from "../git.ts";
import { saved } from "../reviewCard.ts";
import { GatheredPr, Order, reviewOid } from "../reviewFlags.ts";
import { reviewSnapshot } from "../reviewSnapshot.ts";
import { die } from "./config.ts";

// Fetch objects only. The source checkout and its other worktrees share refs and FETCH_HEAD.
const fetchObjects = (cwd: string, specs: ReadonlyArray<string>) =>
  gitOk(
    [
      "fetch",
      "--quiet",
      "--no-write-fetch-head",
      "--no-tags",
      "--refmap=",
      "--no-recurse-submodules",
      "origin",
      ...specs,
    ],
    { cwd, env: { GIT_TERMINAL_PROMPT: "0" }, stdoutFd: 2 },
  );

export const reviewGit = Command.make(
  "gather-git",
  { main: Argument.String("main"), dir: Argument.String("dir"), backend: Argument.String("backend") },
  ({ main, dir, backend }) =>
    Effect.gen(function* () {
      const order = yield* saved(`${dir}/order.json`, Order);
      if (!order) {
        return yield* die("could not read review stack order");
      }
      const { numbers, trunk } = order;
      const has = (sha: string) => gitOk(["cat-file", "-e", `${sha}^{commit}`], { cwd: main, quiet: true });
      const pins = [];
      const missing = [];
      let parent = "";
      for (const n of numbers) {
        const pr = yield* saved(`${dir}/pr-${n}.json`, GatheredPr);
        if (pr?.number !== n || !reviewOid.test(pr.headRefOid)) {
          return yield* die(`invalid PR data for #${n}`);
        }
        let base = parent || pr.baseRefOid;
        if (!base) {
          const tip = yield* gitOut(["rev-parse", "--verify", "--end-of-options", trunk], { cwd: main, quiet: true });
          base = tip.ok ? tip.out : "";
        }
        if (!reviewOid.test(base)) {
          return yield* die(`PR #${n} has no base sha (baseRefOid or trunk ${trunk})`);
        }
        const pin = { n, base, head: pr.headRefOid };
        pins.push(pin);
        if (!(yield* has(pin.head))) {
          missing.push(pin);
        }
        parent = pin.head;
      }

      const specs = missing.map(({ n, head }) => (backend === "origin" ? head : `refs/pull/${n}/head`));
      const root = pins[0];
      const needBase = !(yield* has(root.base));
      if (needBase) {
        const ref = `refs/heads/${trunk}`;
        // A colon would turn the source ref into a fetch destination as well.
        if (!(yield* gitOk(["check-ref-format", ref], { cwd: main }))) {
          return yield* die("invalid review trunk branch");
        }
        specs.push(ref);
      }
      if (specs.length && !(yield* fetchObjects(main, specs))) {
        return yield* die(`git fetch of pull refs failed in ${main}`);
      }
      if (needBase && !(yield* has(root.base))) {
        if (!(yield* fetchObjects(main, [root.base]))) {
          return yield* die(`could not fetch base ${root.base} into ${main}`);
        }
        if (!(yield* has(root.base))) {
          return yield* die(`base ${root.base} is not in the source object database`);
        }
      }
      for (const { n, head } of missing) {
        if (!(yield* has(head))) {
          return yield* die(`head ${head} is not on pull/${n}/head (pushed since?); run review-pr again`);
        }
      }
      yield* Effect.forEach(
        pins,
        ({ n, base, head }) =>
          writeText(`${dir}/base-${n}`, `${base}\n`, { mode: 0o600, flag: "wx" }).pipe(
            Effect.andThen(reviewSnapshot(main, base, head, dir, n)),
            Effect.catch(() => die(`could not diff or snapshot PR #${n}`)),
          ),
        { concurrency: "unbounded", discard: true },
      );
    }),
);

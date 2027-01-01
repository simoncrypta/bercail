// bercail land: Shep commits a desk's described
// change and starts the background wait for its CI, which runs land --wait; or
// puts up one land card (land ask), whose pick starts its worker (land run).
import { Console, Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { branchOk, landRun, must, stacked } from "../land.ts";
import { landAsk, landChain, RELEASE_TAG } from "../landCard.ts";
import { landStack } from "../landStack.ts";
import { landWait } from "../landWait.ts";
import { messageOf } from "../json.ts";
import { variable } from "../platform/env.ts";
import { Failed, usage } from "./failed.ts";

const fail = (message: string) =>
  Console.error(`bercail land: ${message}`).pipe(Effect.andThen(Effect.fail(new Failed())));

const asShep = <E, R>(action: Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    if ((yield* variable("BERCAIL_ROLE")) !== "shep") {
      return yield* fail(
        "landing is Shep's (BERCAIL_ROLE=shep): a desk stages its change and finishes with /validate, and Shep lands it",
      );
    }
    yield* action;
  }).pipe(
    // A fault says so on stderr, never on stdout, which Shep reads.
    Effect.catchDefect((defect) => fail(`internal error: ${messageOf(defect)}`)),
  );

const isPath = (path: string) => path !== "" && !path.startsWith("-");
const dir = Argument.String("worktree").pipe(Argument.filter(isPath, () => "a worktree path"));
const tag = Flag.String("tag").pipe(
  Flag.filter(
    (value) => RELEASE_TAG.test(value),
    () => "a release tag such as v1.2.0 or v1.2.0-rc.1",
  ),
  Flag.withDefault(undefined),
  Flag.withDescription("After landing, create and push an annotated release tag like v1.2.0 (not for trails)"),
);
const ask = Command.make("ask", { dir, tag }, ({ dir, tag }) => asShep(landAsk(dir, tag))).pipe(
  Command.withShortDescription("Put one land card on the panel"),
  Command.withDescription(
    `Shep asks for one decision to commit, push, wait for checks and land. Requires trusted policy:
  gh: integrate = "direct", push = "main" and required_ci.
  entire: a trail:N job, integrate = "pr" and push = "branch" or "main". Link and merge through the trail.`,
  ),
);
const stack = Command.make("stack", { dirs: dir.pipe(Argument.atLeast(1)) }, ({ dirs }) =>
  asShep(landStack(dirs)),
).pipe(
  Command.withShortDescription("Prepare several desks' changes as one stack, bottom first"),
  Command.withDescription(
    `Shep checks all desks, commits bottom first and starts background CI waits on the two ends only.
It prints the push command without running it.
Use direct integration without mandatory review or required_ci. Land policy edits alone.
High stakes need a fresh LGTM to ship the exact patch.`,
  ),
);
const isCardToken = (value: string) => /^Q[1-9][0-9]*@[1-9][0-9]*$/.test(value);
const token = Argument.String("token").pipe(Argument.filter(isCardToken, () => "a card's Qn@rev token"));
const run = Command.make("run", { token }, ({ token }) => asShep(landChain(token))).pipe(Command.unlisted);

const isCommitId = (value: string) => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(value);
// Read-only: the panel checks a card even outside a Shep session.
const proof = Command.make(
  "proof",
  {
    dir,
    issue: Argument.String("issue"),
    trunk: Argument.String("trunk"),
    base: Argument.String("base").pipe(Argument.filter(isCommitId, () => "the full commit id")),
  },
  ({ dir, issue, trunk, base }) =>
    Effect.gen(function* () {
      if ((yield* must(["-C", dir, "--no-replace-objects", "cat-file", "-t", base])) !== "commit") {
        return yield* fail(`cannot verify ${trunk} at ${base}`);
      }
      const branch = yield* must(["-C", dir, "branch", "--show-current"]);
      if (!branch) {
        return yield* fail(`no branch in ${dir}`);
      }
      const result = yield* stacked(dir, trunk, branch, base, issue);
      if (typeof result === "string") {
        return yield* fail(result);
      }
      yield* Console.log(result.proof);
    }),
).pipe(Command.unlisted);
const isReviewer = (name: string) => name !== "" && !name.includes("\n");
const options = {
  dir,
  reviewer: Flag.String("reviewed-by").pipe(
    Flag.filter(isReviewer, () => "the reviewer's name"),
    Flag.withDefault(""),
  ),
  ci: Flag.String("ci-branch").pipe(Flag.withDefault(undefined), Flag.withDescription("CI branch on origin")),
  newBranch: Flag.String("new-branch").pipe(
    Flag.withDefault(undefined),
    Flag.withDescription("Track a new Graphite PR branch at the desk's HEAD. CI must use that branch."),
  ),
  sha: Flag.String("wait").pipe(
    Flag.filter(isCommitId, () => "the full commit id"),
    Flag.withDefault(""),
    Flag.withHidden,
  ),
  full: Flag.String("full").pipe(Flag.withDefault(undefined), Flag.withHidden),
  desk: Flag.String("branch").pipe(Flag.withDefault(undefined), Flag.withHidden),
  top: Flag.String("stack").pipe(
    Flag.filter(isCommitId, () => "the stack's top commit"),
    Flag.withDefault(undefined),
    Flag.withHidden,
  ),
};

export const landCommand = Command.make("land", options, ({ dir, reviewer, sha, full, desk, top, newBranch, ci }) =>
  Effect.gen(function* () {
    // Branch names are checked by git, whose failure is operational (exit 1).
    if (full !== undefined && !(yield* branchOk(full))) {
      return yield* fail("--full takes the branch land committed on");
    }
    if (desk !== undefined && !(yield* branchOk(desk))) {
      return yield* fail("--branch takes the branch land committed on");
    }
    if (newBranch !== undefined && !(yield* branchOk(newBranch))) {
      return yield* fail("--new-branch takes a valid branch name; nothing was committed");
    }
    if (ci !== undefined && !(yield* branchOk(ci))) {
      return yield* fail("--ci-branch takes the name of the branch of origin the commit is pushed to for CI");
    }
    if ((full !== undefined || desk !== undefined || top !== undefined) && sha === "") {
      return yield* usage("bercail land: --full, --branch and --stack go with --wait SHA");
    }
    if (full !== undefined && desk !== undefined) {
      return yield* usage("bercail land: --full names the branch already; drop --branch");
    }
    // The wait follows a commit land made; a new branch is land's to make, before it.
    if (newBranch !== undefined && sha !== "") {
      return yield* usage("bercail land: --new-branch goes with land <worktree>, not --wait");
    }
    yield* sha === ""
      ? landRun(dir, reviewer, ci ?? "", newBranch ?? "")
      : landWait(sha, dir, full ?? "", ci ?? "", desk ?? "", top);
  }).pipe(asShep),
).pipe(
  Command.withShortDescription("land WORKTREE commits a desk's described change; land ask WORKTREE puts it on a card"),
  Command.withDescription(
    `Shep checks the description and commits the staged change. Use the printed push: land WORKTREE never pushes.
Direct integration defaults to a land-only CI ref. A moved trunk blocks direct commits but only warns on a PR.
The CI result comes to Shep as a land event. A ready event names the delete of a separate CI branch
under bercail-land/, including one set with --ci-branch. No CI means ready at once. Entire uses trail gates instead.
--reviewed-by NAME needs the person's LGTM of the staged tree on record:
their newest answer on that tree, on a review or action card that commits,
merges or lands, is "LGTM", "LGTM, commit it", "LGTM, merge to <trunk>" or
"LGTM, ship it" (a planning pick is not one). An LGTM on the tree before an
exact replay counts where rebase_keeps_pick carried its card (its check
fresh, rebased, the same patch). That includes a commit and staged fix
reviewed together, then squashed with the exact same changes and no
overlap with trunk. A later Not yet on the worktree or job still takes
it back. Else it is refused before any commit, and a commit a hook changed
is undone, its merge kept.`,
  ),
  Command.withSubcommands([ask, stack, run, proof]),
);

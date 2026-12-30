// bercail land: Shep commits a desk's described
// change and starts the background wait for its CI, which runs land --wait; or
// puts up one land card (land ask), whose pick starts its worker (land run).
import { Console, Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { branchOk, landRun } from "../land.ts";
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
  Flag.withDescription("Tag the release if the person picks Ship it"),
);
const ask = Command.make("ask", { dir, tag }, ({ dir, tag }) => asShep(landAsk(dir, tag))).pipe(
  Command.withDescription("Put one land card on the panel"),
);
const stack = Command.make("stack", { dirs: dir.pipe(Argument.atLeast(1)) }, ({ dirs }) =>
  asShep(landStack(dirs)),
).pipe(Command.withDescription("Land several desks' changes as one stack, bottom first"));
const isCardToken = (value: string) => /^Q[1-9][0-9]*@[1-9][0-9]*$/.test(value);
const token = Argument.String("token").pipe(Argument.filter(isCardToken, () => "a card's Qn@rev token"));
const run = Command.make("run", { token }, ({ token }) => asShep(landChain(token))).pipe(Command.unlisted);

const isCommitId = (value: string) => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(value);
const isReviewer = (name: string) => name !== "" && !name.includes("\n");
const options = {
  dir,
  reviewer: Flag.String("reviewed-by").pipe(
    Flag.filter(isReviewer, () => "the reviewer's name"),
    Flag.withDefault(""),
  ),
  ci: Flag.String("ci-branch").pipe(Flag.withDefault(undefined), Flag.withDescription("Push to this branch for CI")),
  newBranch: Flag.String("new-branch").pipe(
    Flag.withDefault(undefined),
    Flag.withDescription("Create this Graphite branch"),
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
    `land WORKTREE commits a desk's described change; land ask WORKTREE puts it on a card.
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
  Command.withSubcommands([ask, stack, run]),
);

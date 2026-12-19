// bercail land (lib/land.sh's cmd_land): Shep commits a desk's described
// change and starts the background wait for its CI, which runs land --wait; or
// puts up one land card (land ask), whose pick starts its worker (land run).
// bin/bercail passes the words after --.
import { Console, Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { branchOk, landRun } from "../land.ts";
import { landAsk, landChain, RELEASE_TAG } from "../landCard.ts";
import { landWait } from "../landWait.ts";
import { messageOf } from "../json.ts";
import { variable } from "../platform/env.ts";
import { Failed, usage } from "./failed.ts";

const LAND_USAGE =
  "usage: bercail land <worktree> [--reviewed-by NAME] [--ci-branch NAME] [--new-branch NAME] | bercail land ask <worktree> [--tag v<version>]";
const ASK_USAGE = "bercail land: usage: bercail land ask <worktree> [--tag v<version>]";

const fail = (message: string) =>
  Console.error(`bercail land: ${message}`).pipe(Effect.andThen(Effect.fail(new Failed())));

const words = Argument.String("word").pipe(Argument.variadic());

export const landCommand = Command.make("land", { words }, ({ words }) =>
  Effect.gen(function* () {
    if ((yield* variable("BERCAIL_ROLE")) !== "shep") {
      return yield* fail(
        "landing is Shep's (BERCAIL_ROLE=shep): a desk stages its change and finishes with /validate, and Shep lands it",
      );
    }
    if (words[0] === "ask") {
      const [, dir = "", flag, tag = "", ...more] = words;
      if (dir === "" || dir.startsWith("-") || (flag !== undefined && flag !== "--tag") || more.length > 0) {
        return yield* usage(ASK_USAGE);
      }
      if (flag !== undefined && !RELEASE_TAG.test(tag)) {
        return yield* usage("bercail land: --tag takes a release tag, v<version> (v1.2.0, or v1.2.0-rc.1)");
      }
      return yield* landAsk(dir, flag === undefined ? undefined : tag);
    }
    if (words[0] === "run") {
      if (words.length !== 2) {
        return yield* usage("bercail land: usage: bercail land run Qn@rev (only the person's pick starts it)");
      }
      return yield* landChain(words[1] ?? "");
    }
    // cmd_land's options, read in its order: the first bad one is the error.
    let dir = "";
    let reviewer = "";
    let sha = "";
    let full = "";
    let ci = "";
    let desk = "";
    let newBranch = "";
    for (let i = 0; i < words.length; i++) {
      const word = words[i] ?? "";
      const value = words[i + 1] ?? "";
      if (word === "--reviewed-by") {
        if (value === "" || value.includes("\n")) {
          return yield* usage("bercail land: --reviewed-by takes the reviewer's name");
        }
        reviewer = value;
        i++;
      } else if (word === "--wait") {
        if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(value)) {
          return yield* usage("bercail land: --wait takes the full commit id");
        }
        sha = value;
        i++;
      } else if (word === "--full") {
        if (!(yield* branchOk(value))) {
          return yield* fail("--full takes the branch land committed on");
        }
        full = value;
        i++;
      } else if (word === "--branch") {
        if (!(yield* branchOk(value))) {
          return yield* fail("--branch takes the branch land committed on");
        }
        desk = value;
        i++;
      } else if (word === "--new-branch") {
        if (!(yield* branchOk(value))) {
          return yield* fail("--new-branch takes a valid branch name; nothing was committed");
        }
        newBranch = value;
        i++;
      } else if (word === "--ci-branch") {
        if (!(yield* branchOk(value))) {
          return yield* fail("--ci-branch takes the name of the branch of origin the commit is pushed to for CI");
        }
        ci = value;
        i++;
      } else if (word.startsWith("-")) {
        return yield* usage(`bercail land: unknown option: ${word}; ${LAND_USAGE}`);
      } else if (dir !== "") {
        return yield* usage(`bercail land: ${LAND_USAGE}`);
      } else {
        dir = word;
      }
    }
    if (dir === "") {
      return yield* usage(`bercail land: ${LAND_USAGE}`);
    }
    if (full + desk !== "" && sha === "") {
      return yield* usage("bercail land: --full and --branch go with --wait SHA");
    }
    if (full !== "" && desk !== "") {
      return yield* usage("bercail land: --full names the branch already; drop --branch");
    }
    // The wait follows a commit land made; a new branch is land's to make, before it.
    if (newBranch !== "" && sha !== "") {
      return yield* usage("bercail land: --new-branch goes with land <worktree>, not --wait");
    }
    yield* sha === "" ? landRun(dir, reviewer, ci, newBranch) : landWait(sha, dir, full, ci, desk);
  }).pipe(
    // A fault says so on stderr, never on stdout, which Shep reads.
    Effect.catchDefect((defect) => fail(`internal error: ${messageOf(defect)}`)),
  ),
).pipe(
  Command.withDescription(
    "Commit a desk's described change and wait for its CI: <worktree> [--reviewed-by NAME] [--ci-branch NAME] [--new-branch NAME (Graphite)]; or put up one land card: ask <worktree> [--tag v<version>], whose pick also tags a release",
  ),
);

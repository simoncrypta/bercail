// Saved PRs only. Gathering, running the decisions pass and managing the
// worktree still belong to lib/review.sh.
import { Console, Effect, FileSystem } from "effect";
import { Argument, Command } from "effect/cli";
import { readText, realPath } from "../files.ts";
import { gitOut } from "../git.ts";
import { compact } from "../json.ts";
import { variable } from "../platform/env.ts";
import { isFile } from "../repo.ts";
import { reviewCard, saved } from "../reviewCard.ts";
import { reviewState, Stack, StateStack } from "../reviewState.ts";
import { die } from "./config.ts";

const runName = (sha: string) => {
  const name = sha.replace(/\/+$/, "");
  return !!name && name !== "." && name !== ".." && !name.includes("/");
};

// Bash prints the logical working directory, including a symlink the caller
// came through. PWD inherited from a caller that changed cwd can be stale.
const localStack = Effect.gen(function* () {
  if (yield* isFile("stack.json")) {
    const pwd = yield* variable("PWD");
    return pwd?.startsWith("/") && (yield* realPath(pwd).pipe(Effect.orElseSucceed(() => ""))) === process.cwd()
      ? pwd
      : process.cwd();
  }
  const gitDir = yield* gitOut(["rev-parse", "--absolute-git-dir"], { quiet: true });
  const marker = `${gitDir.out}/bercail-review-stack`;
  if (!gitDir.ok || !(yield* isFile(marker))) {
    return "";
  }
  return (yield* readText(marker).pipe(Effect.orElseSucceed(() => ""))).replace(/\n+$/, "");
});

const read = (sub: "dir" | "card" | "state") =>
  Command.make(
    sub,
    {
      words: Argument.String("word").pipe(Argument.variadic()),
    },
    ({ words }) =>
      Effect.gen(function* () {
        let stack = yield* variable("BERCAIL_REVIEW_STACK");
        let head = "";
        let number: string | undefined;
        for (let i = 0; i < words.length; i++) {
          const word = words[i] ?? "";
          if (word === "--stack" || word === "--head") {
            const value = words[++i];
            if (value === undefined) {
              return yield* die(`${word} needs a value`);
            }
            if (word === "--stack") {
              stack = value;
            } else {
              head = value;
            }
          } else if (/^[0-9]+$/.test(word)) {
            number = word;
          } else {
            return yield* die(`unknown argument: ${word}`);
          }
        }
        if (!stack) {
          stack = yield* localStack;
        }
        const file = `${stack}/stack.json`;
        if (!stack || !(yield* isFile(file))) {
          return yield* die("no review stack here; pass --stack DIR (bercail review-pr <url> prints it)");
        }
        const data = yield* saved(file, sub === "state" ? StateStack : Stack);
        if (!data || (sub === "state" && data.prs.some((row) => !runName(row.head_sha)))) {
          return yield* die(`cannot read review stack at ${file}`);
        }
        const n = number ?? String(data.current);
        const pr = data.prs.find((row) => String(row.number) === n);
        if (!pr?.head_sha) {
          return yield* die(`PR #${n} is not in the stack at ${stack}`);
        }
        const sha = head || pr.head_sha;
        const dir = `${stack}/pr-${n}/${sha}`;
        const fs = yield* FileSystem.FileSystem;
        if (
          !runName(sha) ||
          !(yield* fs.stat(dir).pipe(
            Effect.map((stat) => stat.type === "Directory"),
            Effect.orElseSucceed(() => false),
          ))
        ) {
          return yield* die(`no run dir for PR #${n} at ${sha}`);
        }
        if (sub === "state") {
          const state = yield* reviewState(stack, data).pipe(Effect.catch((error) => die(error.message)));
          return yield* Console.log(compact(state));
        }
        yield* Console.log(sub === "dir" ? dir : yield* reviewCard(pr, dir));
      }),
  );

export const reviewPrCommand = Command.make("review-pr").pipe(
  Command.withDescription("Read a saved PR review"),
  Command.withSubcommands([read("dir"), read("card"), read("state")]),
);

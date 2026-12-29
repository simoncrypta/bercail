// Check the job before creating a card. Link it only once the ledger has the card.
import { basename } from "node:path";
import { Console, Effect, Option } from "effect";
import { Failed } from "./commands/failed.ts";
import { commentTrail, forTrail } from "./commands/job.ts";
import { job } from "./jobs/show.ts";
import { isTrail } from "./jobs/trails.ts";
import { bd, bdIssue } from "./shep/context.ts";
import { given, recordTodo, resolveTodo, TodoError } from "./todo.ts";
import { createCard, targetOf } from "./todoBackends.ts";
import { said, todoLine } from "./todoList.ts";

export const checkIssue = (main: string, issue: string) =>
  Effect.gen(function* () {
    if (isTrail(issue)) {
      yield* forTrail(Option.some(main), issue).pipe(
        Effect.flatMap((repo) => job(repo, issue)),
        Effect.mapError(
          () =>
            new TodoError({
              message: `Entire has no ${issue} for ${main} (bercail job show ${issue} --repo ${main}); pass its checkout with --repo`,
            }),
        ),
      );
    } else if (!(yield* bdIssue(main, issue).pipe(Effect.mapError(() => new Failed())))) {
      return yield* new TodoError({ message: `bd does not know ${issue} in ${main}; pass its checkout with --repo` });
    }
  });

const link = (main: string, issue: string, line: string) => {
  const trail = isTrail(issue);
  const command = trail ? `bercail job comment ${issue} --repo ${main}` : `bd comment ${issue} "${line}"`;
  return Effect.gen(function* () {
    if (trail) {
      yield* commentTrail(Option.some(main), issue, Effect.succeed(line));
    } else {
      yield* bd(["comment", issue, line], main);
    }
  }).pipe(
    Effect.mapError(
      () =>
        new TodoError({
          message: `added, but ${trail ? "bercail" : "bd"} could not comment on ${issue} in ${main}; add the link by hand: ${command}`,
        }),
    ),
    Effect.andThen(Console.log(`linked on ${issue}`)),
  );
};

interface Add {
  readonly title: string;
  readonly notes: string;
  readonly quote: string;
  readonly due: string;
  readonly issue: string;
  readonly main: string;
  readonly target: string;
}

export const todoAdd = ({ title, notes, quote, due, issue, main, target }: Add, seconds: number) =>
  Effect.gen(function* () {
    // The checkout path stays local. Give the board only the job id and the folder name.
    const jobLine = issue && `bercail: ${issue} in ${basename(main) || "/"}`;
    const text = [notes, quote, jobLine].filter(Boolean).join("\n\n");
    const { state, name } = yield* resolveTodo("", target, main);
    const board = yield* targetOf(state, name, "write");
    const card = yield* createCard(board, seconds, title, text, due);
    yield* recordTodo(name, board.backend, card.id, { ...card.ledger, ...(issue && { issue, repo: main }) }).pipe(
      Effect.onInterrupt(() =>
        Console.error(
          `bercail todo: card ${card.id} was added to ${name}; ledger update interrupted, do not add it again`,
        ),
      ),
    );
    yield* card.release;
    yield* Console.log(`added to ${name}: ${todoLine(card)}`);
    if (issue) {
      const label = said(card.title).replace(/\n+$/, "");
      const url = said(given(card.url) ?? "(no link)").replace(/\n+$/, "");
      yield* link(main, issue, `bercail todo: "${label}" waits on the person in ${board.backend} (${name}): ${url}`);
    }
  });

// Read-only views of Decisions. The question CLI still owns validation under the lock.
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { Effect, Schema } from "effect";
import { entryAt, FileError, sourceExists } from "../files.ts";
import { at, messageOf, parseJson } from "../json.ts";

// A missing ledger is normal before the first question, not if backups remain.
export const ledgerExists = (path: string) =>
  Effect.gen(function* () {
    if (yield* sourceExists(path)) {
      return true;
    }
    for (const slot of [1, 2, 3]) {
      if (yield* entryAt(`${path}.${slot}`)) {
        return yield* new FileError({ message: `${path} is missing but has backups; inspect it` });
      }
    }
    return false;
  });

const isQuestions = Schema.is(
  Schema.Array(Schema.Struct({ status: Schema.Literals(["pending", "answered", "superseded", "withdrawn"]) })),
);

export const readQuestions = (path: string) =>
  Effect.gen(function* () {
    if (!(yield* ledgerExists(path))) {
      return [];
    }
    // Opening a FIFO can itself block. Check and read the same handle.
    const text = yield* Effect.tryPromise({
      try: async () => {
        await using file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
        return (await file.stat()).isFile() ? new TextDecoder().decode(await file.readFile()) : undefined;
      },
      catch: (error) => new FileError({ message: messageOf(error) }),
    });
    if (text === undefined) {
      return yield* new FileError({ message: `${path} is not a regular file; inspect it` });
    }
    // parseJson rejects an overflowing number as a defect, not a syntax error.
    const ledger = yield* parseJson(text).pipe(
      Effect.catchCause(() => Effect.fail(new FileError({ message: `${path} is not JSON; inspect it` }))),
    );
    const questions = at(ledger, "questions");
    if (!isQuestions(questions)) {
      return yield* new FileError({ message: `cannot read the questions in ${path}; inspect it` });
    }
    return questions;
  });

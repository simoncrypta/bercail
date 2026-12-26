import { Deferred, Effect, Stream } from "effect";
import { ChildProcess } from "effect/process";

// Git locks HEAD and its referent at prepare. With an explicit start, closing
// stdin without commit aborts the transaction, even if bercail dies.
export const updateHead = <E, R>(old: string, tip: string, message: string, checkout: Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    const commit = yield* Deferred.make<Uint8Array>();
    const git = yield* ChildProcess.make("git", ["update-ref", "-m", message, "--stdin"], {
      detached: false,
      extendEnv: true,
      stderr: "inherit",
      stdin: Stream.concat(
        Stream.make(Buffer.from(`start\nupdate HEAD ${tip} ${old}\nprepare\n`)),
        Stream.fromEffect(Deferred.await(commit)),
      ),
    });
    let committed = false;
    yield* git.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach((line) =>
        Effect.gen(function* () {
          if (line === "prepare: ok") {
            yield* checkout;
            yield* Deferred.succeed(commit, Buffer.from("commit\n"));
          } else if (line === "commit: ok") {
            committed = true;
          }
        }),
      ),
    );
    return (yield* git.exitCode) === 0 && committed;
  }).pipe(Effect.scoped);

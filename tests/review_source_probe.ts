// Run individual gather steps in the fixture's checkout without exposing
// private commands or having to follow each successful probe with a gather.
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Layer, Stdio, Stream } from "effect";
import { ExitWith } from "../src/commands/failed.ts";
import { forgeViews } from "../src/commands/reviewForge.ts";
import { gatherGit } from "../src/commands/reviewGit.ts";
import { printReport } from "../src/commands/reviewPr.ts";
import { interruptSelf, OnChildSigint } from "../src/git.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { detect } from "../src/platform/Platform.ts";
import { orSay } from "../src/reviewDesk.ts";
import { entryArgs, reviewEntry } from "../src/reviewEntry.ts";
import { spawnSummary } from "../src/reviewSummary.ts";
import { endedBySignal, stoppable } from "../src/reviewTurn.ts";
import { gatherSpace } from "../src/reviewLayout.ts";
import { placeWorktree } from "../src/reviewMove.ts";
import { prepare } from "../src/reviewPublish.ts";
import { eligiblePasses } from "../src/reviewRun.ts";
import { deskSession } from "../src/reviewSession.ts";
import { cloneSource, findSource } from "../src/reviewSource.ts";
import {
  discoverStack,
  ghStack,
  githubStack,
  graphiteStack,
  nativeOrder,
  type StackOrder,
} from "../src/reviewStack.ts";

const printOrder = (result: StackOrder) =>
  Effect.gen(function* () {
    if (result.code === 0) return yield* Console.log(result.numbers.join("\n"));
    if (result.error) yield* Console.error(result.error);
    return yield* new ExitWith({ code: result.code });
  });

const [check, a, b, c, d, e, f, g] = process.argv.slice(2);
Effect.gen(function* () {
  if (check === "entry") {
    const args = yield* entryArgs([a, "--no-run"]);
    const entry = yield* stoppable(reviewEntry(args, Number(c ?? 10), 30, b));
    const { url, backend, host, owner, repo, n, run, stack, main, sibling, numbers } = entry;
    const fields = [url, backend, host, owner, repo, n, run ? 1 : 0, stack, main, sibling, ...numbers];
    process.stdout.write(`${fields.join("\0")}\0`);
    return;
  }
  if (check === "space") return yield* Console.log(yield* endedBySignal(gatherSpace(a, b, c)));
  if (check === "session") return yield* Console.log(yield* orSay(stoppable(deskSession(a, b, c, ""))));
  if (check === "spawn-summary") return yield* spawnSummary(a, b);
  if (check === "report") return yield* printReport(a, b, process.argv.slice(5));
  if (check === "eligible") {
    const passes = yield* eligiblePasses(a);
    process.stdout.write(passes.map(({ number, sha }) => `${number}\0${sha}\0`).join(""));
    return;
  }
  if (check === "place-worktree") return yield* placeWorktree(a, b, c, d);
  if (check === "prepare") {
    return yield* prepare({ dir: a, host: b, owner: c, repo: d, git: e, worktree: f, source: g });
  }
  if (check === "gather-git") return yield* gatherGit(a, b, c);
  if (check === "view") return yield* forgeViews({ origin: false, slug: a, dir: b, seconds: Number(c) }, [Number(d)]);
  if (check === "find-source") return yield* Console.log(yield* findSource(a, b, c));
  if (check === "clone-source") return yield* Console.log(yield* cloneSource(a, b, c, d, Number(e)));
  if (check === "native-order") {
    const stdin = yield* Stdio.Stdio.use((stdio) => Stream.mkString(Stream.decodeText(stdio.stdin)));
    return yield* printOrder(nativeOrder(stdin));
  }
  if (check === "github-stack") return yield* printOrder(yield* githubStack(a, b, c, Number(d)));
  if (check === "gh-stack") return yield* Console.log(yield* ghStack(a, b, c, d, Number(e), Number(f)));
  if (check === "graphite-stack") return yield* printOrder(yield* graphiteStack(a, b, c));
  if (check === "discover") {
    const order = yield* discoverStack(a, b, c, d, e, Number(f ?? 60), Number(g ?? 300));
    return yield* Console.log(order.json);
  }
  throw new Error(`unknown probe ${check}`);
}).pipe(
  Effect.provideService(OnChildSigint, interruptSelf),
  Effect.provide(Layer.unwrap(Effect.map(detect(), platformLayer)).pipe(Layer.provideMerge(NodeServices.layer))),
  NodeRuntime.runMain,
);

// Run individual gather steps in the fixture's checkout without exposing
// private commands or having to follow each successful probe with a gather.
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Layer } from "effect";
import { forgeViews } from "../src/commands/reviewForge.ts";
import { gatherGit } from "../src/commands/reviewGit.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { detect } from "../src/platform/Platform.ts";
import { placeWorktree } from "../src/reviewMove.ts";
import { prepare } from "../src/reviewPublish.ts";
import { cloneSource, findSource } from "../src/reviewSource.ts";
import { discoverStack } from "../src/reviewStack.ts";

const [check, a, b, c, d, e, f, g] = process.argv.slice(2);
Effect.gen(function* () {
  if (check === "place-worktree") return yield* placeWorktree(a, b, c, d);
  if (check === "prepare") {
    return yield* prepare({ dir: a, host: b, owner: c, repo: d, git: e, worktree: f, source: g });
  }
  if (check === "gather-git") return yield* gatherGit(a, b, c);
  if (check === "view") return yield* forgeViews({ origin: false, slug: a, dir: b, seconds: Number(c) }, [Number(d)]);
  if (check === "find-source") return yield* Console.log(yield* findSource(a, b, c));
  if (check === "clone-source") return yield* Console.log(yield* cloneSource(a, b, c, d, Number(e)));
  if (check === "discover") {
    const order = yield* discoverStack(a, b, c, d, e, Number(f ?? 60), Number(g ?? 300));
    return yield* Console.log(order.json);
  }
  throw new Error(`unknown probe ${check}`);
}).pipe(
  Effect.provide(Layer.unwrap(Effect.map(detect(), platformLayer)).pipe(Layer.provideMerge(NodeServices.layer))),
  NodeRuntime.runMain,
);

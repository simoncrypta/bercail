// Run source and discovery tests in the fixture's checkout without exposing
// private commands or having to follow each successful probe with a gather.
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Layer } from "effect";
import { forgeViews } from "../src/commands/reviewForge.ts";
import { gatherGit } from "../src/commands/reviewGit.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { detect } from "../src/platform/Platform.ts";
import { cloneSource, findSource } from "../src/reviewSource.ts";
import { discoverStack } from "../src/reviewStack.ts";

const [check, a, b, c, d, e, seconds = "60", transfer = "300"] = process.argv.slice(2);
Effect.gen(function* () {
  if (check === "gather-git") return yield* gatherGit(a, b, c);
  if (check === "view") return yield* forgeViews({ origin: false, slug: a, dir: b, seconds: Number(c) }, [Number(d)]);
  if (check === "find-source") return yield* Console.log(yield* findSource(a, b, c));
  if (check === "clone-source") return yield* Console.log(yield* cloneSource(a, b, c, d, Number(e)));
  if (check === "discover") {
    const order = yield* discoverStack(a, b, c, d, e, Number(seconds), Number(transfer));
    return yield* Console.log(order.json);
  }
  throw new Error(`unknown probe ${check}`);
}).pipe(
  Effect.provide(Layer.unwrap(Effect.map(detect(), platformLayer)).pipe(Layer.provideMerge(NodeServices.layer))),
  NodeRuntime.runMain,
);

// Run close's read-only checks in the fixture's cwd and HOME, without exposing
// test commands on the compiled CLI or following a successful check with removal.
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Layer } from "effect";
import { platformLayer } from "../src/platform/layer.ts";
import { detect } from "../src/platform/Platform.ts";
import { closeLocks, closeTarget, localStack } from "../src/reviewClose.ts";
import { closeCheck } from "../src/reviewWorktree.ts";

const [check, a = "", b = "", c = "", d = ""] = process.argv.slice(2);
Effect.gen(function* () {
  if (check === "local-stack") return yield* Console.log(yield* localStack);
  if (check === "close-target") return yield* Console.log(yield* closeTarget(a, b, c, d));
  if (check === "close-locks") return yield* closeLocks(a);
  if (check === "close-check") return yield* closeCheck(a, b, c === "1");
  throw new Error(`unknown check ${check}`);
}).pipe(
  Effect.provide(Layer.unwrap(Effect.map(detect(), platformLayer)).pipe(Layer.provideMerge(NodeServices.layer))),
  NodeRuntime.runMain,
);

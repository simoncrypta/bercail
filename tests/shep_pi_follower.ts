// One desk status change, queued for Shep the way the follower queues it
// (deskChanged in src/notify/follow.ts), on a clock frozen at NOW seconds so
// two runs that see one change land in the same second. tests/shep_pi_live.ts
// runs it in its own process, with that test's environment.
// Usage: node tests/shep_pi_follower.ts ADDRESS PREV STATUS APP SPACE CWD TITLE NOW
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ConfigProvider, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { deskChanged } from "../src/notify/follow.ts";
import { platformLayer } from "../src/platform/layer.ts";

const [address = "", prev = "", status = "", app = "", space = "", cwd = "", title = "", now = ""] =
  process.argv.slice(2);

const host = platformLayer({ os: "linux", target: "linux-x64" }).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromEnv())),
);

TestClock.setTime(Number(now) * 1000).pipe(
  Effect.andThen(
    deskChanged({ address, prev, status, turn: 1, app, space, cwd, title, issue: "", issueTitle: "", shep: "" }),
  ),
  Effect.provide(TestClock.layer()),
  Effect.provide(host),
  NodeRuntime.runMain,
);

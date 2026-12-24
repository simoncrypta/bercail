// The review space in the Herdr app, and its Stack tab: the bercail-review mod.
import { Console, Effect } from "effect";
import { die } from "./commands/config.ts";
import { Failed } from "./commands/failed.ts";
import { focusedSpace, herdr, herdrQuiet, spaceOn, spaceTabs } from "./herdr.ts";
import { at, compact, jsonOf } from "./json.ts";
import { Paths } from "./platform/capabilities.ts";
import { isFile } from "./repo.ts";

// The space on the review worktree WT. An empty path must not name the caller's own.
export const reviewSpace = (stack: string, wt: string) =>
  Effect.gen(function* () {
    if (!wt) {
      return yield* die(`no review worktree in ${stack}/stack.json; run review-pr <url> again`);
    }
    return (yield* spaceOn(wt)) || (yield* die(`no Herdr space on ${wt}; run bercail review-pr <url> again`));
  });

// The same, for a COMMAND that shows the person something there.
export const runningSpace = (stack: string, wt: string, command: string) =>
  Effect.gen(function* () {
    if ((yield* herdrQuiet(["status"])).exitCode !== 0) {
      return yield* die(
        `the Herdr app is not running; review-pr shows its stack there. Open it, then: bercail review-pr ${command}`,
      );
    }
    return yield* reviewSpace(stack, wt);
  });

const hasMod = Effect.flatMap(Paths, ({ herdrApp }) => isFile(`${herdrApp}/mods/bercail-review/main.js`));

// The space's Stack tab, made unless it is there, or "". A tab of the person's that has
// the name has a terminal. SELF is the bercail the mod runs.
const stackTab = (stack: string, space: string, self: string) =>
  Effect.gen(function* () {
    const mine = (yield* spaceTabs(space)).find((tab) => {
      const terminals = at(tab, "terminals");
      return at(tab, "name") === "Stack" && !(Array.isArray(terminals) && terminals.length);
    });
    const open = at(mine, "id");
    if (typeof open === "string") {
      return open;
    }
    const tab = { space, name: "Stack", mod: "bercail-review", props: { stack, bercail: self } };
    const made = yield* herdr(["do", "tab.new", compact(tab)]);
    const id = made.exitCode === 0 ? at(yield* jsonOf(made.stdout), "tab") : undefined;
    return typeof id === "string" ? id : "";
  });

// The gather's: the id of the space it opened on WT, with its Stack tab. The person keeps
// looking at the space they had.
export const openSpace = (stack: string, wt: string, self: string) =>
  Effect.gen(function* () {
    const space = yield* spaceOn(wt);
    if (!space) {
      return yield* new Failed();
    }
    if (!(yield* hasMod)) {
      yield* Console.error(
        "warning: the Herdr app has no bercail-review mod, so the space has no Stack tab; run: bercail update",
      );
      return space;
    }
    const keep = yield* focusedSpace;
    if (!(yield* stackTab(stack, space, self))) {
      return yield* new Failed();
    }
    if (keep && (yield* focusedSpace) !== keep) {
      yield* herdrQuiet(["do", "space.select", "--id", keep]);
    }
    return space;
  });

// ui's: the same tab, shown.
export const showStack = (stack: string, wt: string, self: string) =>
  Effect.gen(function* () {
    const space = yield* runningSpace(stack, wt, "ui");
    if (!(yield* hasMod)) {
      return yield* die("the Herdr app has no bercail-review mod; run: bercail update");
    }
    const tab = yield* stackTab(stack, space, self);
    if (!tab) {
      return yield* die(`herdr-app did not open the Stack tab in ${space}: `);
    }
    yield* herdrQuiet(["do", "space.select", "--id", space]);
    yield* herdrQuiet(["do", "tab.select", "--id", tab]);
    return space;
  });

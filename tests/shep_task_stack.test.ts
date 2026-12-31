import { beforeEach, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { World } from "./shep_task_fixture.ts";

let w: World;
beforeEach(() => {
  const world = new World();
  w = world;
  return () => world.remove();
});

it.effect("a stacked retry sends the original cut and surfaces the spawn's stale parent warning", () =>
  Effect.gen(function* () {
    const login = `${w.repo}.login`;
    const head = w.commit(w.fix, "fix.txt");
    w.put({ id: "app-2", title: "Login", status: "open", metadata: {} });
    const request = w.job("c1", {
      issue: "app-2",
      target: "task:app-2",
      branch: "login",
      stackedOn: ["task:app-1"],
      stackReason: "Needs the login fix",
    });
    w.spawn = () => {
      w.git(w.repo, "worktree", "add", "-qb", "login", login, "fix");
      return { exitCode: 1 };
    };
    yield* w.refused(request);
    w.commit(w.fix, "more.txt");
    const warning = "Not tracking login: fix moved.";
    w.spawn = (args) => {
      w.spawnOk("t21", login)(args);
      return { stdout: JSON.stringify({ ...w.readHandoffs().at(-1), warning }) };
    };
    const out = yield* w.dispatch(request);
    expect(w.spawnLines().at(-1)).toContain(`--base fix --base-head ${head} --base-task app-1 --reuse-worktree`);
    expect(out).toMatchObject({ status: "started", retry: true, warning: expect.stringContaining(warning) });
    expect(w.task("app-2")?.stack.parents[0].head).toBe(head);
  }),
);

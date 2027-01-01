// Cut a real dispatch at its child boundary. A writer keeps the descriptor
// it received across the interruption, until the model tells it to exit.
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Exit } from "effect";
import { expect, it } from "vite-plus/test";
import { taskCommand } from "../src/dispatch/ready.ts";
import { Proc } from "../src/platform/capabilities.ts";
import { World } from "./shep_task_fixture.ts";
import { json } from "./shell.ts";

const spec = join(import.meta.dirname, "statechart/dispatch-lock");
const graph = json(join(spec, "graph.json"));
type Step = [number, string, number];
function paths(at: number): Step[][] {
  return (graph.steps as Step[])
    .filter(([from]) => from === at)
    .flatMap((step): Step[][] => (step[1] === "Ended" ? [[step]] : paths(step[2]).map((tail) => [step, ...tail])));
}

it("replays the current dispatch model", () => {
  for (const key of ["spec", "config"]) {
    const hash = createHash("sha256")
      .update(readFileSync(join(spec, graph[key])))
      .digest("hex");
    expect(hash, "run tests/statechart/dispatch-lock/check.sh").toBe(graph[`${key}_sha256`]);
  }
});

for (const path of paths(graph.states.findIndex((s: { start: boolean }) => s.start))) {
  it(`interrupted dispatch: ${path.map(([, action]) => action).join(" -> ")}`, async () => {
    const w = new World();
    let child: ChildProcess | undefined;
    try {
      const t9 = w.terminals.get("t9")!;
      w.partialLaunch();
      w.spawn = w.startsT9(t9);
      const request = w.request("r1", { branch: "fix" });
      const lock = join(w.repo, ".git/bercail-task.lock");
      for (const [, action, to] of path) {
        if (action === "Spawn" || action === "Save") {
          const cut = taskCommand(request, { dryRun: false, waitReady: false }).pipe(
            Effect.updateService(Proc, (proc) => ({
              ...proc,
              run: (cmd, args, opts) =>
                proc.run(cmd, args, opts).pipe(
                  Effect.tap(() => {
                    const saved = cmd === "bd" && args[0] === "update" && w.task()?.creation.status === "started";
                    if (!(action === "Spawn" ? cmd === "timeout" : saved)) return Effect.void;
                    child = spawn("bash", ["-c", "read -rt 30"], {
                      stdio: ["pipe", "ignore", "ignore", opts?.inheritFd],
                    });
                    return Effect.interrupt;
                  }),
                ),
            })),
            Effect.provide(w.layer()),
          );
          expect(Exit.hasInterrupts(await Effect.runPromiseExit(cut))).toBe(true);
        } else if (action === "Compete") {
          expect(await Effect.runPromise(w.refused(request))).toContain("dispatch lock held");
        } else if (action === "Exit") {
          const ended = once(child!, "exit");
          child!.stdin!.end("done\n");
          await ended;
          expect(await Effect.runPromise(w.refused(request, { dryRun: true }))).toContain("dispatch lock held");
        } else if (action === "Unclear") {
          if (w.task()?.creation.status === "creating") {
            // Inferring the same PR from its branch is not proof of this handoff.
            w.handoffs(w.readHandoffs().map((line) => ({ ...line, target: undefined })));
          } else w.terminals.clear();
          expect(await Effect.runPromise(w.refused(request))).toMatch(/inspect|not ready/);
        } else if (action === "Retry" || action === "Again") {
          const answer = await Effect.runPromise(w.dispatch(request));
          expect(answer).toMatchObject({ status: "queued", retry: true, owner: { desk: "t9", session: "s1" } });
        } else if (action !== "Ended") throw new Error(action);
        const { phase, ...want } = graph.states[to].vars;
        const writers = spawnSync("flock", ["-n", join(w.repo, ".git/bercail-task.guard"), "true"]).status;
        expect(
          {
            status: w.task()?.creation.status,
            marker: existsSync(lock),
            writers,
            launches: w.spawns.length,
            queued: w.followUps().length,
          },
          phase,
        ).toEqual(want);
      }
    } finally {
      child?.stdin?.end();
      w.remove();
    }
  });
}

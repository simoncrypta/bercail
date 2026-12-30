import { beforeEach, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { World } from "./shep_task_fixture.ts";

let w: World;
beforeEach(() => {
  const world = new World();
  w = world;
  return () => world.remove();
});

const partial = Effect.gen(function* () {
  const request = w.create("r1", "fix");
  w.partialThen("s-pinned", w.startsT9(w.terminals.get("t9")!, { append: true }));
  yield* w.refused(request);
  return request;
});

// The space brought up a bare desk, with no issue or handoff of its own.
const partialWithDesk = Effect.gen(function* () {
  const request = yield* partial;
  w.term({
    address: "t58q",
    cwd: w.repo,
    state: "live",
    labels: { "bercail.role": "agent", "bercail.space": "sp-new" },
  });
  return request;
});

it.effect("a retry names the desk left in a closed space and starts nothing until it exits", () =>
  Effect.gen(function* () {
    const request = yield* partialWithDesk;
    w.write(w.deskRecord("t58q"), { address: "t58q", space: "sp-new", harness: "pi", issue: "" });
    w.spaceListing = { exitCode: 0, stdout: '{"spaces":[{"id":"sp-other"}]}', stderr: "" };
    const out = yield* w.dispatch(request);
    expect(out).toMatchObject({ status: "unknown", authority: false, retry: true });
    expect(w.hcWrites()).toEqual([]);
    expect(w.spawns).toHaveLength(1);
    expect(out.next).toContain("sp-new");
    expect(out.next).toMatch(/\bclosed\b/i);
    expect(out.next).toMatch(/\b(desk|terminal) t58q\b/i);
    expect(out.next).toMatch(/\bhc kill t58q\b/);
    expect(out.next).not.toMatch(/\bstill open\b/i);

    w.terminals.get("t58q")!.state = "exited";
    expect(yield* w.dispatch(request)).toMatchObject({ status: "started", creation: { desk: "t9" }, retry: true });
    expect(w.spawns).toHaveLength(2);
  }),
);

for (const [kind, setup] of Object.entries({
  "claimed in its record before hc label succeeded": () =>
    w.write(w.deskRecord("t58q"), { address: "t58q", space: "sp-new", harness: "pi", issue: "app-2" }),
  "running a review": () => {
    w.terminals.get("t58q")!.labels!["bercail.review.session"] = "review";
  },
  "with a saved transcript": () => {
    w.owner("t58q", "s-other", { issue: "", space: "sp-new" });
    w.terminals.get("t58q")!.status = { state: "idle" };
  },
  "working without a record": () => {
    w.terminals.get("t58q")!.status = { state: "working" };
  },
})) {
  it.effect(`a desk ${kind} is not a stray to kill`, () =>
    Effect.gen(function* () {
      const request = yield* partialWithDesk;
      setup();
      w.spaceListing = { exitCode: 0, stdout: '{"spaces":[]}', stderr: "" };
      const out = yield* w.dispatch(request);
      expect(out.status).toBe("unknown");
      expect(out.next).toContain("closed space sp-new");
      expect(out.next).not.toContain("hc kill");
      expect(w.spawns).toHaveLength(1);
    }),
  );
}

it.effect("a retry does not advise killing a desk whose other space label points to an open space", () =>
  Effect.gen(function* () {
    const request = yield* partialWithDesk;
    w.terminals.get("t58q")!.labels!["herdr.space"] = "sp-open";
    w.spaceListing = { exitCode: 0, stdout: '{"spaces":[{"id":"sp-open"}]}', stderr: "" };
    const out = yield* w.dispatch(request);
    expect(out.status).toBe("unknown");
    expect(out.next).toContain("sp-open");
    expect(out.next).not.toContain("hc kill");
    expect(w.spawns).toHaveLength(1);
  }),
);

it.effect("an earlier session pin cannot turn a follow-up into advice to kill its verified owner", () =>
  Effect.gen(function* () {
    const line = { ...w.readHandoffs()[0], ok: false, agent_started: false, desk: null };
    w.handoffs([
      { ...line, session: "s-old" },
      { ...line, session: "s1" },
    ]);
    w.spaceListing = { exitCode: 0, stdout: '{"spaces":[]}', stderr: "" };
    const reason = yield* w.refused(w.request());
    expect(reason).toContain("closed space sp1");
    expect(reason).toContain("t9");
    expect(reason).not.toContain("hc kill");
    expect(w.hcWrites()).toEqual([]);
  }),
);

it.effect("a closed space's busy shell is not a desk to kill", () =>
  Effect.gen(function* () {
    const request = yield* partial;
    w.shellIn("t58q", w.repo);
    w.terminals.get("t58q")!.foreground = { name: "vim" };
    w.spaceListing = { exitCode: 0, stdout: '{"spaces":[]}', stderr: "" };
    const out = yield* w.dispatch(request);
    expect(out.status).toBe("unknown");
    expect(out.next).toContain("terminal t58q");
    expect(out.next).not.toMatch(/still open|hc kill/);
    expect(w.spawns).toHaveLength(1);
  }),
);

it.effect("two idle shells do not prove both partial spaces are still open", () =>
  Effect.gen(function* () {
    const request = yield* partial;
    const [line] = w.readHandoffs();
    w.handoffs([{ ...line, space: "sp-old" }, line]);
    w.shellIn("t30", w.fix, "sp-old");
    w.shellIn("t31", w.fix, "sp-new");
    w.spaceListing = { exitCode: 0, stdout: '{"spaces":[{"id":"sp-new"}]}', stderr: "" };
    const out = yield* w.dispatch(request);
    expect(out.status).toBe("unknown");
    expect(out.next).toContain("closed space sp-old");
    expect(w.spawns).toHaveLength(1);
  }),
);

for (const [problem, listing] of Object.entries({
  failed: { exitCode: 1, stdout: '{"spaces":[]}', stderr: "window unavailable" },
  malformed: { exitCode: 0, stdout: '{"spaces":[{}]}', stderr: "" },
})) {
  it.effect(`a ${problem} space listing blocks a retry without claiming the space is open or advising a kill`, () =>
    Effect.gen(function* () {
      const request = yield* partialWithDesk;
      w.spaceListing = listing;
      const out = yield* w.dispatch(request);
      expect(out).toMatchObject({ status: "unknown", authority: false, retry: true });
      expect(w.hcWrites()).toEqual([]);
      expect(w.spawns).toHaveLength(1);
      expect(out.next).toContain("herdr-app ls");
      expect(out.next).not.toMatch(/\b(open|closed|kill)\b/i);
    }),
  );
}

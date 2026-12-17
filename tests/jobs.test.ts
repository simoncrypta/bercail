// Trail jobs (src/jobs/) at their boundaries: what a body's "Blocked by:" lines
// wait on, an answer from entire bercail cannot read or that is too large, and
// the job command's usage. A stand-in entire serves trails from JSON files in a
// temp git repo; see trail_jobs.test.ts for the job and dispatch flows.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { TestConsole } from "effect/testing";
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "../src/cli.ts";
import { mergeJob } from "../src/jobs/merge.ts";
import { job } from "../src/jobs/show.ts";
import { blockedBy, trailShow, waitingOn } from "../src/jobs/trails.ts";
import type { Trail } from "../src/jobs/trails.ts";
import { platformLayer } from "../src/platform/layer.ts";

let dir = "";
let repo = "";

// A trail as entire shows it: one of this repo's, open, with no changes.
const trail = (fields: Record<string, unknown> = {}) => ({
  number: 1,
  id: "T-1",
  title: "Repair login",
  status: "open",
  phase: "planning",
  repoIds: ["R-app"],
  url: "https://entire.example/et/proj/-/trails/1",
  body: "",
  ...fields,
});
const serve = (value: unknown) => writeFileSync(join(dir, "trail.json"), JSON.stringify(value));

// The host src/main.ts builds, reading this test's environment, with the stand-in entire.
const host = () => {
  const env = Object.fromEntries(
    Object.entries(process.env).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]])),
  );
  return platformLayer({ os: "linux", target: "linux-x64" }).pipe(
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
  );
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "jobs-"));
  repo = join(dir, "app");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", ["-C", repo, "remote", "add", "origin", "entire://entire.example/et/proj/app"]);
  // entire: trail show prints $ENTIRE_DATA/trail.json, repo view this repo's id; it logs every call.
  writeFileSync(
    join(dir, "entire"),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$ENTIRE_DATA/calls"
case "$1 $2" in
  "trail show") [[ -z "\${ENTIRE_STDERR:-}" ]] || cat "$ENTIRE_STDERR" >&2; cat "$ENTIRE_DATA/trail.json" ;;
  "repo view") echo '{"id":"R-app"}' ;;
  *) echo "unexpected: $*" >&2; exit 2 ;;
esac
`,
  );
  chmodSync(join(dir, "entire"), 0o755);
  vi.stubEnv("ENTIRE_BIN", join(dir, "entire"));
  vi.stubEnv("ENTIRE_DATA", dir);
  serve(trail());
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("blocked by", () => {
  const known = new Map<string, Trail>([
    ["2", { number: 2, status: "closed" }],
    ["3", { number: 3, status: "open", phase: "complete" }],
    ["4", { number: 4, status: "open", phase: "review" }],
  ]);

  it("reads each Blocked by line's #N once, and names the first line that is not a list of them", () => {
    expect(blockedBy("Fix it.\nBlocked by: #2, #4\nblocked by:#4\n")).toEqual({ numbers: ["2", "4"], malformed: null });
    expect(blockedBy("Blocked by: #2\nBlocked by: trail 9\nBlocked by: #0")).toEqual({
      numbers: ["2"],
      malformed: "Blocked by: trail 9",
    });
    expect(blockedBy("No blockers; blocked by: nothing here")).toEqual({ numbers: [], malformed: null });
  });

  it("reads a Blocked by clause that ends a line, as in a body stored flattened to one line", () => {
    expect(blockedBy("Rebase once #127 is merged; not before. Blocked by: #127, #4")).toEqual({
      numbers: ["127", "4"],
      malformed: null,
    });
    expect(blockedBy("It was Blocked by: #4 until Monday.")).toEqual({ numbers: [], malformed: null });
    expect(blockedBy("This is not blocked by: #4")).toEqual({ numbers: [], malformed: null });
  });

  it("waits on a blocker that is neither closed nor merged, one it does not know, and an unreadable line", () => {
    expect(waitingOn({ body: "Blocked by: #2, #3" }, known)).toEqual([]);
    expect(waitingOn({ body: "Blocked by: #4, #9" }, known)).toEqual(["#4", "#9 (no such trail)"]);
    expect(waitingOn({ body: "Blocked by: #2\nBlocked by: soon" }, known)).toEqual([
      "an unreadable line: Blocked by: soon (write it as Blocked by: #12, #15)",
    ]);
  });
});

describe("an answer entire gives that bercail cannot read refuses", () => {
  it.effect("changes that are not a list fail job show, as the old .map did, rather than show none", () =>
    Effect.gen(function* () {
      serve(trail({ changes: { unexpected: true } }));
      const error = yield* Effect.flip(job(repo, "trail:1"));
      expect(error.message).toBe("entire trail show for trail:1 returned changes that are not a list");
    }).pipe(Effect.provide(host())),
  );

  it.effect("a change that is not an object stops a merge, even of a closed trail with nothing else open", () =>
    Effect.gen(function* () {
      serve(trail({ status: "closed", changes: [null] }));
      const error = yield* Effect.flip(mergeJob(repo, "trail:1", ""));
      expect(error.message).toBe(
        "entire trail show for trail:1 returned a change that is not an object; nothing was merged or closed",
      );
    }).pipe(Effect.provide(host())),
  );

  it.effect("a trail body of another type than text fails, rather than reading as no Blocked by line", () =>
    Effect.gen(function* () {
      serve(trail({ body: ["Blocked by: #2"] }));
      const error = yield* Effect.flip(trailShow(repo, "trail:1"));
      expect(error.message).toBe("entire trail show 1 for " + repo + " returned a trail bercail cannot read");
    }).pipe(Effect.provide(host())),
  );
});

it.effect("an entire answer over 8 MiB fails as the old maxBuffer did, with ENOBUFS", () =>
  Effect.gen(function* () {
    serve(trail({ body: "x".repeat(9 * 1024 * 1024) }));
    const error = yield* Effect.flip(trailShow(repo, "trail:1"));
    expect(error.message).toBe(
      `entire trail show 1 failed in ${repo}: spawnSync ${join(dir, "entire")} ENOBUFS (trails need the network and the person's Entire login)`,
    );
  }).pipe(Effect.provide(host())),
);

it.effect("stdout and stderr share the 8 MiB, and the error names entire's first diagnostic line", () =>
  Effect.gen(function* () {
    serve(trail({ body: "x".repeat(5 * 1024 * 1024) }));
    writeFileSync(join(dir, "stderr.txt"), "warning: slow disk\n".repeat((4 * 1024 * 1024) / 19 + 1));
    vi.stubEnv("ENTIRE_STDERR", join(dir, "stderr.txt"));
    const error = yield* Effect.flip(trailShow(repo, "trail:1"));
    expect(error.message).toBe(
      `entire trail show 1 failed in ${repo}: warning: slow disk (trails need the network and the person's Entire login)`,
    );
  }).pipe(Effect.provide(host())),
);

describe("the job command", () => {
  const run = (...args: Array<string>) => Command.runWith(bercail, { version: manifest.version })(args);

  it.effect("with no op is a usage error, in a checkout", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(run("job"));
      expect(failure).toMatchObject({ _tag: "ExitWith", code: 2 });
      expect((yield* TestConsole.errorLines).join("\n")).toContain("bercail job: usage: bercail job show trail:<n>");
    }).pipe(Effect.provide(host())),
  );

  it.effect("shep task with no op is a usage error", () =>
    Effect.gen(function* () {
      expect(yield* Effect.flip(run("shep", "task"))).toMatchObject({ _tag: "ExitWith", code: 2 });
      expect(yield* TestConsole.errorLines).toContain(
        "bercail shep task: usage: bercail shep task dispatch (JSON on stdin)",
      );
    }).pipe(Effect.provide(host())),
  );

  it.effect("id takes --json, as before, and prints the trail's Entire id and URL", () =>
    Effect.gen(function* () {
      yield* run("job", "id", "trail:1", "--json", "--repo", repo);
      expect(yield* TestConsole.logLines).toEqual([
        JSON.stringify({ id: "trail:1", trail_id: "T-1", url: "https://entire.example/et/proj/-/trails/1" }),
      ]);
    }).pipe(Effect.provide(host())),
  );
});

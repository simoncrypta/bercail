import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { Command } from "effect/cli";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "../src/cli.ts";
import { ExitWith } from "../src/commands/failed.ts";
import { bd as dispatchBd, run } from "../src/dispatch/host.ts";
import { bd } from "../src/shep/context.ts";
import { cleanup, fixture, nativeRan } from "./parity_harness.ts";

let f: ReturnType<typeof fixture>;
beforeEach(() => {
  f = fixture();
  mkdirSync(join(f.repo, ".beads"));
  writeFileSync(
    join(f.dir, "bin/bd"),
    `#!/bin/sh
[ "$PWD" = '${f.repo}' ] && [ "$BEADS_ACTOR" = actor ] && [ -z "$BEADS_DIR$GIT_DIR$BD_DB" ] || exit 7
cat .beads/show
`,
    { mode: 0o755 },
  );
});
afterEach(() => {
  cleanup(f);
  vi.unstubAllEnvs();
});

const show = async (raw: string) => {
  writeFileSync(join(f.repo, ".beads/show"), raw);
  return nativeRan(
    Command.runWith(bercail, { version: manifest.version })([
      "shep",
      "context",
      "--",
      "bd-issue",
      f.repo,
      "a-1",
      "2",
      "1",
    ]).pipe(Effect.match({ onSuccess: () => 0, onFailure: (e) => (e instanceof ExitWith ? e.code : -1) })),
    { BEADS_ACTOR: "actor", BEADS_DIR: "foreign", GIT_DIR: "elsewhere", BD_DB: "other" },
  );
};

it("reads the requested checkout, not inherited Beads or Git addresses, retaining the actor", async () => {
  expect(await show('[{"id":"a-1"}]')).toEqual({ value: 0, stderr: "" });
});
it("keeps a narrow terminal from clipping bd's ps output on reads and writes, not other tools", async () => {
  const fake = join(f.dir, "bin/bd");
  writeFileSync(fake, '#!/bin/sh\necho "$COLUMNS"\n');
  const { value } = await nativeRan(
    Effect.gen(function* () {
      return {
        list: yield* bd(["list"], f.repo),
        comment: yield* bd(["comment", "a-1", "note"], f.repo),
        show: yield* dispatchBd(f.repo, "show", "a-1"),
        update: yield* dispatchBd(f.repo, "update", "a-1"),
        other: yield* run("sh", ["-c", 'echo "$COLUMNS"'], f.repo),
      };
    }),
    { COLUMNS: "80", HANDOFF_BD_BIN: fake },
  );
  expect(value).toEqual({ list: "32768", comment: "32768", show: 32768, update: 32768, other: "80" });
});
it("distinguishes a missing issue from a failed read for cleanup and land", async () => {
  expect(await show("[]")).toEqual({ value: 1, stderr: "" });
  expect(await show("not JSON")).toEqual({
    value: 2,
    stderr: `bd show a-1 in ${f.repo} failed: bd answered with no JSON\n`,
  });
});

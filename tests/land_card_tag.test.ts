// A release's land card (bercail land ask --tag): its one pick lands the commit, then tags
// it and pushes the tag; ask refuses a tag that is taken, and a tag taken after the pick or
// a tag push the guard refuses never costs the landing. Compiled only: lib/land.sh's
// land ask has no --tag.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { RELEASE_TAG as LEDGER_TAG } from "../shep/pi/questions.ts";
import { RELEASE_TAG as WORKER_TAG } from "../src/landCard.ts";
import { type Case, landCards } from "./land_card_fixture.ts";

const CASES: ReadonlyArray<Case> = [
  [
    "a release's one pick lands the commit, then pushes its annotated tag, and the result and event say so",
    "lc_release_tag",
    "compiled",
  ],
  [
    "land ask takes only a release tag no ref holds yet, here or on origin, and asks nothing otherwise",
    "lc_release_tag_refused",
    "compiled",
  ],
  [
    "a tag that reaches origin after the pick stops the chain before the trunk push",
    "lc_release_tag_taken",
    "compiled",
  ],
  [
    "a tag push the guard refuses after the landing is a warning on landed, and the job stays open",
    "lc_release_tag_push_refused",
    "compiled",
  ],
  [
    "a git tag that fails after the landing is a warning on landed, with no tag, and the job stays open",
    "lc_release_tag_fails",
    "compiled",
  ],
];

// The card takes no tag the guard's release tag pin would refuse after the landing.
it("the ledger, the worker and the guard take the same release tag names", () => {
  const guard = readFileSync(join(import.meta.dirname, "../bstack/pi/extensions/guard.ts"), "utf8");
  const source = /^const releaseTag = \/(.+)\/;$/m.exec(guard)?.[1];
  expect(source).toBeDefined();
  expect(LEDGER_TAG.source).toBe(source);
  expect(WORKER_TAG.source).toBe(source);
});

landCards(import.meta.filename, CASES);

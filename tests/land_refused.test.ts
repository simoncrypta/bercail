// What bercail land refuses before any commit: a desk running it, each option error, a
// stale description, the trunk itself, and a trunk that moved past the change.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, vi } from "@effect/vitest";
import {
  posixOnly,
  VIA_BASH,
  SLOW,
  dir,
  repo,
  sh,
  land,
  head,
  clearLog,
  clearInbox,
  refusedWith,
  green,
  MOVED,
} from "./land_fixture.ts";

posixOnly(
  "a desk running land is refused, and nothing is committed or waited on",
  () => {
    sh("described");
    const before = head();
    for (const role of ["", "autopilot", "judge", "shep-bg"]) {
      vi.stubEnv("BERCAIL_ROLE", role);
      refusedWith(
        land(repo),
        before,
        "bercail land: landing is Shep's (BERCAIL_ROLE=shep): a desk stages its change and finishes with /validate, and Shep lands it\n",
      );
    }
  },
  SLOW,
);

posixOnly(
  "bad or repeated options refuse before a commit, wait or event",
  () => {
    sh("described");
    const before = head();
    const usage =
      "usage: bercail land <worktree> [--reviewed-by NAME] [--ci-branch NAME] | bercail land ask <worktree>";
    for (const [words, said] of [
      [[repo, "--reviewed-by"], "--reviewed-by takes the reviewer's name"],
      [[repo, "--reviewed-by", "a\nb"], "--reviewed-by takes the reviewer's name"],
      [[repo, "--full", "../x"], "--full takes the branch land committed on"],
      [[repo, "--branch", "../x"], "--branch takes the branch land committed on"],
      [[repo, "--wait", "abc"], "--wait takes the full commit id"],
      [[repo, "--frob"], `unknown option: --frob; ${usage}`],
      [["-"], `unknown option: -; ${usage}`],
      [[repo, repo], usage],
      [[], usage],
      [["--ci-branch", "x"], usage],
      [[repo, "--full", "feature"], "--full and --branch go with --wait SHA"],
      [[repo, "--branch", "feature"], "--full and --branch go with --wait SHA"],
      [
        [repo, "--wait", before, "--full", "feature", "--branch", "feature"],
        "--full names the branch already; drop --branch",
      ],
      // The first bad option is the one named, whatever follows.
      [[repo, "--frob", "--reviewed-by"], `unknown option: --frob; ${usage}`],
      ...(VIA_BASH
        ? []
        : ([
            [[repo, "--reviewed-by", "Ada", "--reviewed-by", "Ben"], usage],
            [[repo, "--wait", before, "--wait", before], usage],
            [[repo, "--ci-branch", "-x"], usage],
            [[repo, "--new-branch", "../x"], "--new-branch takes a valid branch name; nothing was committed"],
            [[repo, "--wait", before, "--new-branch", "feat"], "--new-branch goes with land <worktree>, not --wait"],
          ] as const)),
    ] as const) {
      // Each is a usage error, exit 2 (docs/cli.md#exit-codes), but a branch name git
      // refuses: that check runs git, which can fail for its own reasons.
      const git =
        said.startsWith("--full takes") || said.startsWith("--branch takes") || said.startsWith("--new-branch takes");
      const expected = VIA_BASH || git ? `bercail land: ${said}\n` : expect.stringMatching(/^bercail land: [^\n]+\n$/);
      refusedWith(land(...words), before, expected, git ? 1 : 2);
    }
  },
  SLOW,
);

posixOnly(
  "a stale description is refused before any commit",
  () => {
    sh("described; printf 'more\\n' >>file.txt; git add file.txt");
    const ran = land(repo);
    expect(ran.stderr).toMatch(
      /^fail: .*stale.*\nbercail describe: not printing a description that fails the check\n$/s,
    );
    refusedWith(ran, head(), ran.stderr);
  },
  SLOW,
);

posixOnly(
  "a described change on the trunk itself, or on no branch, is refused: it has no branch CI to wait for",
  () => {
    sh("git checkout -q main; described");
    const before = head();
    refusedWith(
      land(repo),
      before,
      `bercail land: ${repo} is on main itself: land a desk's branch, so its CI runs before main\n`,
    );
    sh("git checkout -q --detach");
    refusedWith(
      land(repo),
      before,
      `bercail land: ${repo} is on no branch: land a desk's branch, so its CI runs before the trunk\n`,
    );
    refusedWith(
      land(join(dir, "nowhere")),
      before,
      `bercail describe: ${join(dir, "nowhere")} is not a git checkout\n`,
    );
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a trunk that moved past the change is refused before any commit, with /validate on the new base for the desk",
  () => {
    sh("direct");
    const base = head();
    for (const [ref, name] of [
      ["refs/heads/main", "main"],
      ["refs/remotes/origin/main", "origin/main"],
    ] as const) {
      sh(
        `described; git update-ref ${ref} "$(git commit-tree -p ${base} -m later "$(git rev-parse '${base}^{tree}')")"`,
      );
      refusedWith(
        land(repo),
        base,
        `warn: ${MOVED(name)}\nbercail land: refusing to commit: ${MOVED(name)}; send that to the desk; no commit was made\n`,
      );
      expect(sh("git diff --cached --name-only"), "the staged change is kept").toBe("file.txt");
      sh(`git update-ref ${ref} ${base}; git reset -q --hard`);
    }
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a trunk that moves while land reads it is refused, not only warned of",
  () => {
    sh("direct; described");
    const before = head();
    // git: after the first count of the trunk's commits HEAD is not on, the trunk moves.
    writeFileSync(
      join(dir, "bin/git"),
      `#!/usr/bin/env bash
/usr/bin/git "$@"
rc=$?
if [[ "$*" == *"rev-list --count HEAD..refs/heads/main" && ! -e "${dir}/moved" ]]; then
  : >"${dir}/moved"
  /usr/bin/git update-ref refs/heads/main "$(/usr/bin/git commit-tree -p main -m later "$(/usr/bin/git rev-parse 'main^{tree}')")"
fi
exit "$rc"
`,
      { mode: 0o755 },
    );
    const ran = land(repo);
    expect(existsSync(join(dir, "moved")), "the trunk never moved").toBe(true);
    refusedWith(
      ran,
      before,
      `bercail land: refusing to commit: ${MOVED("main")}; send that to the desk; no commit was made\n`,
    );
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a rerun after the commit is refused once the trunk moved past it, and starts no wait",
  () => {
    sh("direct; described");
    green();
    expect(land(repo).status, "first land").toBe(0);
    const before = head();
    clearLog();
    clearInbox();
    sh(`git update-ref refs/heads/main "$(git commit-tree -p main -m later "$(git rev-parse 'main^{tree}')")"`);
    refusedWith(
      land(repo),
      before,
      `warn: ${MOVED("main")}\nbercail land: refusing to commit: ${MOVED("main")}; send that to the desk; no commit was made\n`,
    );
  },
  SLOW,
);

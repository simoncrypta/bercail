// bercail land commits a desk's described change and starts the wait for its CI: a green
// branch, an Entire repo, an interrupted probe, and --ci-branch's pushes and refusals.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, vi } from "@effect/vitest";
import {
  posixOnly,
  SLOW,
  dir,
  repo,
  sh,
  land,
  head,
  short,
  logText,
  clearLog,
  events,
  event,
  hcLine,
  startedText,
  refusedWith,
  green,
} from "./land_fixture.ts";

posixOnly(
  "a green branch is committed with its described text, its wait started with hc's exact argv, and reaches Shep as ready",
  () => {
    sh('described "file: add a line"');
    green();
    const ran = land(repo);
    const sha = head();
    expect(ran).toEqual({
      stdout: startedText(sha, "file: add a line", `git -C ${repo} push origin feature, so its CI runs`),
      stderr: "",
      status: 0,
    });
    expect(sh("git log -1 --format=%B")).toBe(
      "file: add a line\n\nAdds a line for readers of file.txt.\n\nValidation: bash tests/run.sh passed.\n\nWritten with bercail; not yet reviewed\n",
    );
    expect(sh("git diff --cached --name-only"), "the staged change was committed").toBe("");
    expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature"));
    expect(logText()).toContain(`gh run list --commit ${sha} --branch feature --event push`);
    const ev = event();
    expect(ev).toMatchObject({
      source: "bercail",
      kind: "land",
      land: { status: "ready", head: sha, branch: "feature" },
      space: { checkout_path: repo },
    });
    expect(ev.text).toBe(
      `feature at ${short(sha)} in repo is ready to land: CI passed. Land that commit the way the repo policy says (straight to main: git push origin ${sha}:main).`,
    );
  },
  SLOW,
);

posixOnly(
  "in an Entire repo land commits and starts no CI wait: the trail's gates decide",
  () => {
    sh("git remote add origin entire://aws-us-east-2.entire.io/et/acme/widgets");
    sh('described "file: add a line"');
    const ran = land(repo);
    const sha = head();
    expect(ran).toEqual({
      stdout: `committed ${short(sha)} on feature: file: add a line\nno CI wait: in an Entire repo the trail's gates decide (entire trail show <n>, from the repo's main checkout)\nnext: git -C ${repo} push origin feature, then link it to its trail\n`,
      stderr: "",
      status: 0,
    });
    expect(sh("git log -1 --format=%s")).toBe("file: add a line");
    expect(logText(), "a wait was started or gh asked").toBe("");
    expect(events()).toEqual([]);
  },
  SLOW,
);

posixOnly(
  "an interrupted backend probe commits nothing and starts no wait, with 130",
  () => {
    sh("git remote add origin https://origin.cursor.com/git/acme/widgets");
    writeFileSync(join(dir, "bin/origin"), "#!/bin/sh\nexit 130\n", { mode: 0o755 });
    sh("described");
    const before = head();
    expect(land(repo)).toEqual({ stdout: "", stderr: "", status: 130 });
    expect(head()).toBe(before);
    expect(logText()).toBe("");
  },
  SLOW,
);

posixOnly(
  "a CI branch name past ASCII letters, digits and ._/- gets the push in bash's own quoting, said so, in a UTF-8 locale",
  () => {
    vi.stubEnv("LC_ALL", "C.UTF-8");
    sh("described");
    for (const [name, quoted, again] of [
      ["it's-ci", String.raw`it\'s-ci`, ""],
      ["it’s-ci", "it’s-ci", "HEAD is already the described tree; no new commit\n"],
      ["café-ci", "café-ci", "HEAD is already the described tree; no new commit\n"],
    ]) {
      sh(`runs ${JSON.stringify(`CI:completed:success::${name}`)}`);
      clearLog();
      const ran = land(repo, "--ci-branch", name ?? "");
      const sha = head();
      expect(ran, name).toEqual({
        stdout: `${again}${startedText(sha, "file: add a line", `git -C ${repo} push origin ${sha}^{commit}:refs/heads/${quoted}, so its CI runs on that exact commit (quoted for bash)`)}`,
        stderr: "",
        status: 0,
      });
      expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature", "--ci-branch", name ?? ""));
    }
  },
  SLOW,
);

posixOnly(
  "a commit pushed for CI under another branch name lands with --ci-branch, and the desk's branch keeps its name",
  () => {
    sh("described");
    sh("runs CI:completed:success::feature-restacked");
    const ran = land(repo, "--ci-branch", "feature-restacked");
    const sha = head();
    expect(ran).toEqual({
      stdout: startedText(
        sha,
        "file: add a line",
        `git -C ${repo} push origin '${sha}^{commit}:refs/heads/feature-restacked', so its CI runs on that exact commit`,
      ),
      stderr: "",
      status: 0,
    });
    expect(sh("git symbolic-ref --short HEAD")).toBe("feature");
    expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature", "--ci-branch", "feature-restacked"));
    expect(logText()).toContain(`gh run list --commit ${sha} --branch feature-restacked --event push`);
    const ev = event();
    expect(ev.land).toMatchObject({ status: "ready", head: sha, branch: "feature" });
    expect(ev.land.delete, "a named CI branch is the person's to keep").toBeUndefined();
  },
  SLOW,
);

posixOnly(
  "--ci-branch on the trunk, not a branch name as written, or in an Entire repo is refused before any commit or wait",
  () => {
    sh("described");
    const before = head();
    refusedWith(
      land(repo, "--ci-branch", "main"),
      before,
      "bercail land: --ci-branch main is the trunk: pushing the commit there lands it before its CI; nothing was committed\n",
    );
    sh("git checkout -q main && git checkout -q feature");
    for (const name of ["-x", "@{-1}", ""]) {
      refusedWith(
        land(repo, `--ci-branch=${name}`),
        before,
        "bercail land: --ci-branch takes the name of the branch of origin the commit is pushed to for CI\n",
      );
    }
    sh("git remote add origin entire://aws-us-east-2.entire.io/et/acme/widgets");
    refusedWith(
      land(repo, "--ci-branch", "elsewhere"),
      before,
      "bercail land: --ci-branch is for a CI wait, and an Entire repo's trail gates decide; nothing was committed\n",
    );
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, --ci-branch outside bercail-land/ is refused before any commit or wait",
  () => {
    sh("gated; described");
    refusedWith(
      land(repo, "--ci-branch", "feature-restacked"),
      head(),
      "bercail land: --ci-branch feature-restacked is not under bercail-land/, where land's CI runs; nothing was committed\n",
    );
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, --ci-branch under bercail-land/ waits for ci.yml on the exact commit there",
  () => {
    sh("gated; described");
    const ref = "bercail-land/feature";
    sh(`runs CI:completed:success:ci.yml:${ref}`);
    const ran = land(repo, "--ci-branch", ref);
    const sha = head();
    expect(ran).toEqual({
      stdout: startedText(
        sha,
        "file: add a line",
        `git -C ${repo} push origin '${sha}^{commit}:refs/heads/${ref}', so land's CI runs on that exact commit`,
      ),
      stderr: "",
      status: 0,
    });
    expect(logText().split("\n")[0]).toBe(hcLine(sha, "--full", "feature", "--ci-branch", ref));
    expect(logText()).toContain(
      `gh run list --repo github.com/simoncrypta/bercail --workflow ci.yml --commit ${sha} --branch ${ref} --event push`,
    );
    const ev = event();
    expect(ev.land).toMatchObject({
      status: "ready",
      branch: "feature",
      ci_branch: ref,
      delete: { dir: repo, ref: `refs/heads/${ref}`, old: sha },
    });
    expect(ev.text).toContain(`git push origin ${sha}:main), then delete its CI ref.`);
  },
  SLOW,
);

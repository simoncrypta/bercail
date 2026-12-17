// Where bercail land pushes and which CI it waits for: bercail's own land ref, another
// direct repo, push filters, a PR repo, origin's push URLs; then what fails after the
// commit, land ask and land run in the compiled bercail, and XDG_STATE_HOME.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "@effect/vitest";
import {
  ROOT,
  posixOnly,
  VIA_BASH,
  SLOW,
  self,
  dir,
  repo,
  log,
  inbox,
  sh,
  land,
  head,
  short,
  logText,
  clearLog,
  clearInbox,
  event,
  hcLine,
  startedText,
  started,
  refusedWith,
  green,
  refusedStacked,
} from "./land_fixture.ts";

posixOnly(
  "in bercail's own direct repo, land prints a push of the exact commit to its own land ref and waits for ci.yml there",
  () => {
    sh("gated; described; runs CI:completed:success:ci.yml");
    const ran = land(repo);
    const sha = head();
    const ref = `bercail-land/feature/${sha}`;
    expect(ran).toEqual({
      stdout: startedText(
        sha,
        "file: add a line",
        `git -C ${repo} push origin '${sha}^{commit}:refs/heads/${ref}', so the full CI runs on that exact commit`,
      ),
      stderr: "",
      status: 0,
    });
    const lines = logText().split("\n");
    expect(lines[0]).toBe(hcLine(sha, "--full", "feature"));
    expect(lines).toContain(
      `gh run list --repo github.com/simoncrypta/bercail --commit ${sha} --branch ${ref} --event push --json databaseId,attempt,workflowDatabaseId,name,status,conclusion,url --limit 50`,
    );
    expect(logText()).not.toContain("--branch feature ");
    const ev = event();
    expect(ev.land).toMatchObject({ status: "ready", head: sha, branch: "feature" });
    expect(ev.text).toMatch(new RegExp(`git push origin ${sha}:main\\), then delete its CI ref\\.$`));
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, a candidate that deletes ci.yml or says integrate = pr still waits for ci.yml on its land ref",
  () => {
    const desk = join(dir, "desk");
    sh(`gated; git checkout -q main; git worktree add -q ${desk} feature`);
    sh(
      "git rm -q .github/workflows/ci.yml; printf 'integrate = \"pr\"\\n' >.bercail/policy.toml; git add -f .bercail/policy.toml; described; runs Deps:completed:success:deps.yml",
      desk,
    );
    const ran = land(desk);
    expect(ran.status, ran.stderr).toBe(0);
    const sha = sh("git rev-parse HEAD", desk);
    expect(ran.stdout).toContain(
      `push origin '${sha}^{commit}:refs/heads/bercail-land/feature/${sha}', so the full CI runs on that exact commit`,
    );
    expect(event().land.status, "not gated on ci.yml").toBe("timeout");
  },
  SLOW,
);

posixOnly(
  "another direct repo, or bercail fetched from but pushed elsewhere, waits on a land ref of the commit, never the desk's branch",
  () => {
    for (const remote of ["https://github.com/acme/widgets.git", "fork"]) {
      sh(`git reset -q --hard "$(git rev-list --max-parents=0 HEAD)"; git remote remove origin 2>/dev/null || true`);
      clearInbox();
      clearLog();
      sh(
        remote === "fork"
          ? "gated; git remote set-url --push origin git@github.com:someone/bercail.git"
          : `gated ${remote}`,
      );
      sh("described");
      green();
      const ran = land(repo);
      const sha = head();
      const ref = `bercail-land/feature/${sha}`;
      expect(ran, remote).toEqual({
        stdout: startedText(
          sha,
          "file: add a line",
          `git -C ${repo} push origin '${sha}^{commit}:refs/heads/${ref}', so its CI runs on that exact commit`,
        ),
        stderr: "",
        status: 0,
      });
      expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature", "--ci-branch", ref));
      expect(logText()).toContain(`gh run list --commit ${sha} --branch ${ref} --event push`);
      expect(logText()).not.toMatch(/--workflow|--repo/);
      const ev = event();
      expect(ev.land).toMatchObject({
        status: "ready",
        branch: "feature",
        delete: { dir: repo, ref: `refs/heads/${ref}`, old: sha },
      });
      expect(ev.text).toMatch(new RegExp(`git push origin ${sha}:main\\), then delete its CI ref\\.$`));
    }
  },
  SLOW,
);

posixOnly(
  "a direct repo whose workflows run on pushes to named branches only is refused before any commit, naming the filter to widen",
  () => {
    sh(String.raw`gated https://github.com/acme/widgets.git
printf 'name: CI\non:\n  push:\n    branches:\n      - main\n      - "ci/**"\n  pull_request:\n' >.github/workflows/ci.yml
printf 'name: Lint\non: pull_request\n' >.github/workflows/lint.yml
git add .github/workflows
described`);
    refusedWith(
      land(repo),
      head(),
      "bercail land: no workflow in .github/workflows runs on a push to bercail-land/feature/<sha>, where land's wait reads CI; ci.yml runs on pushes to main, ci/**; lint.yml has no push trigger for branches. Add 'bercail-land/**' to a push branches filter, in this change or on main first, or land with a --ci-branch one of them takes other than main; nothing was committed\n",
    );
    // A --ci-branch the filter takes lands, and the wait reads CI there.
    sh("runs CI:completed:success::ci/feature");
    const ran = land(repo, "--ci-branch", "ci/feature");
    const sha = head();
    expect(ran.status, ran.stderr).toBe(0);
    expect(logText()).toContain(`gh run list --commit ${sha} --branch ci/feature --event push`);
    expect(event().land.status).toBe("ready");
    // A --ci-branch no workflow takes is named in the refusal, as the branch to add.
    sh("git reset -q --soft HEAD^");
    clearLog();
    clearInbox();
    refusedWith(
      land(repo, "--ci-branch", "elsewhere"),
      head(),
      "bercail land: no workflow in .github/workflows runs on a push to elsewhere, where land's wait reads CI; ci.yml runs on pushes to main, ci/**; lint.yml has no push trigger for branches. Add 'elsewhere' to a push branches filter, in this change or on main first, or land with a --ci-branch one of them takes other than main; nothing was committed\n",
    );
  },
  SLOW,
);

posixOnly(
  "a direct repo is refused only when its push filters read as skipping the land ref: a filter or shape land cannot rule out starts the wait",
  () => {
    sh("gated https://github.com/acme/widgets.git");
    const base = head();
    // Each workflow's on:, as printf %b writes it. A yes is a filter that runs on
    // the land ref or one land cannot prove does not; a no, one GitHub skips it on.
    const takes: ReadonlyArray<readonly [string, boolean]> = [
      [String.raw`\n  push:\n    branches: [main]`, false],
      [String.raw`\n  push:\n    tags: [v*]\n  pull_request:`, false],
      [String.raw`\n  push:\n    branches: ['release/**', '!bercail-land/**']`, false],
      [" [pull_request, workflow_dispatch]", false],
      [String.raw`\r\n  push:\r\n    branches:\r\n    - main\r`, false],
      [String.raw`\n  push:\n    branches: [main, "bercail-land/**"]`, true],
      [String.raw`\n  push:\n    branches: ['bercail-land/*/[0-9a-f]+']`, true],
      [String.raw`\n  push:\n    branches: ['bercail-land/**/feature/*']`, true],
      [' ["pull_request", "push"]', true],
      [String.raw`\n- pull_request\n- push`, true],
      [String.raw`\n  push:\n    branches: [main,\n      'bercail-land/**']`, true],
      [String.raw`\n  push:\n    branches-ignore: ['bercail-land/**']`, true],
      [String.raw`\n  push:\n    branches: &b [main]`, true],
      [String.raw`\n  push :`, true],
      [String.raw`\n  push:\n    branches:\n      - '[a-z]ercail-land/**'`, true],
      [String.raw`\n  push:\n    branches: ['it''s-main']`, true],
      [" ! push", true],
      [String.raw`\n  push:\n    tags: [v*]\xc2\x85    branches: [bercail-land/**]`, true],
      [String.raw` push\nname: "demo\non:\n  push:\n    branches: [main]\ndemo"`, true],
      [String.raw`\n  push:\n    branches:\n      - main\n      - ! bercail-land/**`, true],
      [String.raw` push\rjobs:\r  a:\r    runs-on: x\r`, true],
    ];
    for (const [filter, runs] of takes) {
      sh(`git reset -q --hard ${base}`);
      clearInbox();
      clearLog();
      sh(
        `printf 'on:%b\\n' ${shellQuote(filter)} >.github/workflows/ci.yml; git add .github/workflows; described; runs CI:completed:success`,
      );
      const ran = land(repo);
      if (runs) {
        expect(ran.status, `${filter}: ${ran.stderr}`).toBe(0);
        expect(logText(), filter).toContain(`gh run list --commit ${head()} --branch bercail-land/feature/`);
      } else {
        expect(ran.status, filter).toBe(1);
        expect(ran.stderr, filter).toContain("no workflow in .github/workflows runs on a push");
        expect(head(), filter).toBe(base);
      }
    }
    // An indented root hides the real on: from the column-0 one inside a quoted name.
    sh(String.raw`git reset -q --hard ${base}
printf "  on: push\n  name: 'demo''\non:\n  push:\n    branches: [main]\nlast: demo'\n" >.github/workflows/ci.yml
git add .github/workflows; described`);
    expect(land(repo).status, "refused an indented root").toBe(0);
    // A workflow that does run on the land ref is enough, beside one that does not, whatever its file is called.
    sh(String.raw`git reset -q --hard ${base}
git mv .github/workflows/ci.yml .github/workflows/café.yml
printf 'on:\n  push:\n    branches: [main]\n' >.github/workflows/main.yml
git add .github/workflows; described`);
    expect(land(repo).status, "refused beside café.yml's on: push").toBe(0);
  },
  SLOW * 3,
);

// A word as bash's single quotes keep it.
const shellQuote = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

posixOnly(
  "a PR repo, with no policy or integrate = pr, still pushes the desk's branch and waits on it: its PR needs the branch",
  () => {
    sh("git remote add origin https://github.com/acme/widgets.git");
    for (const policy of ["", 'integrate = "pr"']) {
      sh(`git reset -q --hard "$(git rev-list --max-parents=0 HEAD)"`);
      clearInbox();
      clearLog();
      sh(`mkdir -p .bercail; printf '%s\\n' '${policy}' >.bercail/policy.toml; described`);
      green();
      const ran = land(repo);
      const sha = head();
      expect(ran, policy).toEqual({
        stdout: startedText(sha, "file: add a line", `git -C ${repo} push origin feature, so its CI runs`),
        stderr: "",
        status: 0,
      });
      expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature"));
      expect(logText()).toContain(`gh run list --commit ${sha} --branch feature --event push`);
      const ev = event();
      expect(ev.land.status).toBe("ready");
      expect(ev.land.delete, "the PR's branch is not land's to delete").toBeUndefined();
    }
  },
  SLOW,
);

posixOnly(
  "an origin that pushes to bercail and to another URL is refused before any commit, never a branch wait",
  () => {
    sh(String.raw`gated git@github.com:simoncrypta/bercail
git remote set-url --add --push origin git@github.com:simoncrypta/bercail
git remote set-url --add --push origin https://example.com/mirror.git
described`);
    refusedWith(
      land(repo),
      head(),
      "bercail land: origin pushes to 2 URLs, one of them simoncrypta/bercail's: land waits on one pushed ref, so give origin one push URL; nothing was committed\n",
    );
  },
  SLOW,
);

posixOnly(
  "where git cannot read origin's push URL, land refuses before any commit, never a branch wait",
  () => {
    sh("gated; described");
    writeFileSync(
      join(dir, "bin/git"),
      '#!/usr/bin/env bash\n[[ "$*" != *"remote get-url --push"* ]] || { echo "fatal: bad config line 9" >&2; exit 128; }\nexec /usr/bin/git "$@"\n',
      { mode: 0o755 },
    );
    refusedWith(
      land(repo),
      head(),
      `bercail land: git could not read origin's push URL in ${repo} (fatal: bad config line 9); nothing was committed\n`,
    );
  },
  SLOW,
);

posixOnly(
  "a desk branch with no commit yet stops where bash's set -e stopped it, with git's error and status, before any commit",
  () => {
    sh("git checkout -q --orphan fresh; described");
    expect(land(repo)).toEqual({
      stdout: "",
      stderr:
        "fatal: ambiguous argument 'HEAD': unknown revision or path not in the working tree.\nUse '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'\n",
      status: 128,
    });
    expect(sh("git rev-parse --verify --quiet HEAD || echo none")).toBe("none");
    expect(started()).toEqual([]);
  },
  SLOW,
);

posixOnly(
  "an hc that cannot start the wait leaves the commit, says to rerun land, and fails",
  () => {
    sh("described");
    vi.stubEnv("HC_BIN", join(dir, "no-hc"));
    const ran = land(repo);
    const sha = head();
    expect(sh("git log -1 --format=%s")).toBe("file: add a line");
    expect(ran.stdout).toBe("");
    expect(ran.status).toBe(1);
    // The line before it is the shell's, or the compiled bercail's, that it could not run hc.
    expect(ran.stderr).toMatch(
      new RegExp(
        String.raw`no-hc: (No such file or directory|command not found)\nbercail land: committed ${short(sha)} on feature, but hc could not start the CI wait \(its error is above\); rerun the same bercail land command\n$`,
      ),
    );
  },
  SLOW,
);

posixOnly(
  "a stdout that cannot be written fails land after the commit and the wait's start, as bash's printf did",
  () => {
    sh("described");
    green();
    const env = { ...process.env, BERCAIL_ROOT: ROOT, BERCAIL_SELF: self() };
    const script = VIA_BASH
      ? 'set -euo pipefail; source "$0/lib/common.sh"; for n in "${BERCAIL_LIBS[@]}"; do source "$0/lib/$n.sh"; done; source "$0/lib/land.sh"; cmd_land "$1" >/dev/full'
      : `${JSON.stringify(process.execPath)} "$0/src/main.ts" land -- "$1" >/dev/full`;
    const ran = spawnSync("bash", ["-c", script, ROOT, repo], { cwd: repo, env, encoding: "utf8" });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toMatch(
      VIA_BASH
        ? /printf: write error: No space left on device\n$/
        : /^bercail land: cannot write to stdout: .*no space left on device.*\n$/i,
    );
    expect(sh("git log -1 --format=%s")).toBe("file: add a line");
    expect(started()[0]).toBe(hcLine(head(), "--branch", "feature"));
  },
  SLOW,
);

it.skipIf(process.platform === "win32" || VIA_BASH)(
  "bin/bercail sends land ask and land run to the compiled bercail, as every land",
  () => {
    // hc must be able to signal the worker by the pid it started, not a shell waiting for it.
    writeFileSync(
      join(dir, "bin/node"),
      `#!/bin/sh\nprintf 'node %s\\n' "$*" >>"$LOG"\necho $$ >"$LOG.pid"\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
      { mode: 0o755 },
    );
    for (const [words, said] of [
      [["ask", "-x"], "usage: bercail land ask <worktree>"],
      [["run", "Q01@1"], "land run takes a card's Qn@rev token"],
    ] as const) {
      const ran = spawnSync(join(ROOT, "bin/bercail"), ["land", ...words], { cwd: repo, encoding: "utf8" });
      if (words[0] === "run") {
        expect(readFileSync(`${log}.pid`, "utf8").trim()).toBe(String(ran.pid));
      }
      expect({ stdout: ran.stdout, stderr: ran.stderr, status: ran.status }).toEqual({
        stdout: "",
        stderr: `bercail land: ${said}\n`,
        status: words[0] === "ask" ? 2 : 1,
      });
    }
    expect(
      logText()
        .split("\n")
        .filter((line) => line.startsWith("node ")),
    ).toEqual([`node ${ROOT}/src/main.ts land -- ask -x`, `node ${ROOT}/src/main.ts land -- run Q01@1`]);
  },
  SLOW,
);

it.skipIf(process.platform === "win32" || VIA_BASH)(
  "a worker that claimed its card but cannot open its log records unknown once and tells Shep",
  () => {
    mkdirSync(join(inbox, "../../land/Q1-1.log"), { recursive: true });
    writeFileSync(
      join(dir, "bin/node"),
      `#!/bin/sh
echo "$2" >>"$LOG"
case "$2" in
  land-claim) echo '{"accepted":true}' ;;
  land-result) cat >"$LOG.result" ;;
  land-tell) exit 0 ;;
  *) exit 1 ;;
esac\n`,
      { mode: 0o755 },
    );
    const ran = land("run", "Q1@1");
    expect(logText()).toBe("land-claim\nland-result\nland-tell\n");
    expect(ran.status).toBe(0);
    expect(JSON.parse(readFileSync(`${log}.result`, "utf8"))).toMatchObject({
      token: "Q1@1",
      outcome: "unknown",
      commit: null,
    });
  },
);

posixOnly(
  "the handoff line and Shep's state are read under XDG_STATE_HOME as written: a .. after a link is the kernel's to resolve",
  () => {
    // logical/link/.. is physical to the kernel, and logical once normalized.
    mkdirSync(join(dir, "logical"));
    mkdirSync(join(dir, "physical/path"), { recursive: true });
    symlinkSync("../physical/path", join(dir, "logical/link"));
    vi.stubEnv("XDG_STATE_HOME", `${dir}/logical/link/..`);
    writeFileSync(
      join(dir, "bin/node"),
      `#!/bin/sh\ncase "$1" in */question-cli.ts) printf 'question %s\\n' "$BERCAIL_SHEP_STATE" >>"$LOG"; echo '{"approved":false,"reason":"no card"}'; exit 0 ;; esac\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
      { mode: 0o755 },
    );
    sh("stacked");
    expect(existsSync(join(dir, "physical/bercail/handoffs.jsonl")), "the line is where the kernel put it").toBe(true);
    const before = head();
    expect(land(repo, "--reviewed-by", "Simon")).toEqual({
      stdout: "",
      stderr:
        "bercail land: refusing --reviewed-by Simon: no card; ask them for their LGTM on a review card of this tree; nothing was committed\n",
      status: 1,
    });
    expect(logText()).toBe(`question ${dir}/logical/link/../bercail/shep\n`);
    expect(head()).toBe(before);
    clearLog();
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
    expect(logText()).toBe("bd show bercail-c1 --json\nbd show bercail-p1 --json\n");
    // The wait's event goes into the inbox the kernel finds there, temp file and all.
    mkdirSync(join(dir, "physical/bercail/shep/inbox"), { recursive: true });
    sh("runs CI:completed:success");
    expect(land("--wait", head(), repo)).toEqual({ stdout: `CI on ${short(head())}: ready\n`, stderr: "", status: 0 });
    expect(readdirSync(join(dir, "physical/bercail/shep/inbox"))).toEqual([expect.stringMatching(/^land_.*\.json$/)]);
  },
  SLOW,
);

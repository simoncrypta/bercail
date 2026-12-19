// bercail land read as bash read it: probes, git and bd ended by a signal or a time
// limit, a hook's terminal, Unicode in names and lines, and a Ctrl-C at each step of a
// direct land's commit.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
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
  sh,
  type Ran,
  land,
  head,
  short,
  logText,
  clearLog,
  clearInbox,
  state,
  hcLine,
  startedText,
  started,
  refusedWith,
  green,
  refusedStacked,
  setsid,
  inSession,
} from "./land_fixture.ts";

posixOnly(
  "a backend probe killed by SIGINT commits nothing and starts no wait, with 130",
  () => {
    sh("git remote add origin https://origin.cursor.com/git/acme/widgets");
    writeFileSync(join(dir, "bin/origin"), '#!/bin/sh\nkill -INT "$$"\nsleep 5\n', { mode: 0o755 });
    sh("described");
    const before = head();
    expect(land(repo)).toEqual({ stdout: "", stderr: "", status: 130 });
    expect(head()).toBe(before);
    expect(logText()).toBe("");
  },
  SLOW,
);

// A helper the probe leaves running with land's stdout pipe still open: the probe's own
// end is its answer, and the helper is ended with it, as bash's bounded runs did.
const HELPER = "sleep 15 2>/dev/null &\n";

posixOnly(
  "a backend probe killed by SIGINT while a helper it started holds its stdout still stops land with 130",
  () => {
    sh("git remote add origin https://origin.cursor.com/git/acme/widgets");
    writeFileSync(join(dir, "bin/origin"), `#!/bin/sh\n${HELPER}kill -INT "$$"\nexit 42\n`, { mode: 0o755 });
    sh("direct; described");
    const before = head();
    const t0 = Date.now();
    expect(land(repo)).toEqual({ stdout: "", stderr: "", status: 130 });
    expect(Date.now() - t0, "no wait for the helper").toBeLessThan(8000);
    expect(head()).toBe(before);
    expect(logText()).toBe("");
  },
  SLOW,
);

// setsid, which puts the probe's helper in a session of its own, where the host has it.
const hasSetsid = spawnSync("setsid", ["--version"]).status === 0;

for (const held of ["stderr", "stdout"] as const) {
  it.skipIf(process.platform === "win32" || !hasSetsid)(
    `a backend probe killed by SIGINT while a helper in another session holds its ${held} still stops land with 130`,
    () => {
      sh("git remote add origin https://origin.cursor.com/git/acme/widgets");
      // land waits for the probe's output up to its time limit: one second here, not ten.
      vi.stubEnv("BERCAIL_TEST_BOUND_MS", "1000");
      // The helper leaves the probe's group for a session of its own, which land may not kill.
      const quiet = held === "stderr" ? ">/dev/null" : "2>/dev/null";
      writeFileSync(
        join(dir, "bin/origin"),
        `#!/usr/bin/env bash\nsetsid sh -c 'echo $$ >"${dir}/helper.pid"; exec sleep 14' ${quiet} &\nwhile ! test -s "${dir}/helper.pid"; do sleep .01; done\nkill -INT "$$"\nexit 42\n`,
        { mode: 0o755 },
      );
      sh("direct; described");
      const before = head();
      const ran = land(repo);
      try {
        expect([ran.stdout, ran.status]).toEqual(["", 130]);
        expect(ran.stderr).not.toContain("timed out");
        expect(head()).toBe(before);
        expect(logText()).toBe("");
      } finally {
        spawnSync("kill", [readFileSync(join(dir, "helper.pid"), "utf8").trim()]);
      }
    },
    SLOW,
  );
}

// A git that runs, prints what git prints, then dies of SIGNAL, for the calls matching PATTERN.
const gitDies = (pattern: string, signal: "TERM" | "INT") =>
  writeFileSync(
    join(dir, "bin/git"),
    `#!/usr/bin/env bash\nif [[ "$*" == ${pattern} ]]; then /usr/bin/git "$@" || exit 2; kill -${signal} "$$"; fi\nexec /usr/bin/git "$@"\n`,
    { mode: 0o755 },
  );
// A direct repo where every path is high stakes, with the change described.
const HIGH = String.raw`mkdir -p .bercail
printf 'integrate = "direct"\nhigh_stakes = ["**"]\n' >.bercail/policy.toml
git add -f .bercail/policy.toml && git commit -qm policy
described`;

for (const [what, setup, pattern] of [
  ["the staged names", HIGH, "*'diff --cached --no-renames --name-only '*"],
  ["the staged sizes", HIGH, "*'diff --cached --numstat -z'*"],
] as const) {
  posixOnly(
    `a git that prints ${what} and then dies of SIGTERM is read as bash read it: high stakes still want --reviewed-by`,
    () => {
      sh(setup);
      gitDies(pattern, "TERM");
      const before = head();
      const ran = land(repo);
      expect(ran.status).toBe(1);
      expect(ran.stderr).toContain("stakes high: file.txt; the person reviews it before it is committed or merged");
      expect(head()).toBe(before);
      expect(started()).toEqual([]);
    },
    SLOW,
  );
}

posixOnly(
  "a git that SIGINT kills stops land with 130, as it stopped bash, before any commit",
  () => {
    sh(HIGH);
    gitDies("*'diff --cached --no-renames --name-only '*", "INT");
    const before = head();
    const ran = land(repo);
    expect([ran.stdout, ran.status]).toEqual(["", 130]);
    expect(head()).toBe(before);
    expect(started()).toEqual([]);
  },
  SLOW,
);

posixOnly(
  "a git that prints the trunk's name and then dies of SIGTERM still names the trunk: land refuses on it",
  () => {
    sh("direct; git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/feature; described");
    gitDies("*'symbolic-ref --quiet refs/remotes/origin/HEAD'*", "TERM");
    const before = head();
    const ran = land(repo);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("is on feature itself");
    expect(head()).toBe(before);
    expect(started()).toEqual([]);
  },
  SLOW,
);

posixOnly(
  "a rerun whose HEAD-tree read prints and then dies of SIGTERM still waits on HEAD, with no new commit",
  () => {
    sh("direct; described; git commit -qm done");
    green();
    gitDies("*'rev-parse HEAD^{tree}'*", "TERM");
    const before = head();
    const ran = land(repo);
    expect(ran.status).toBe(0);
    expect(ran.stdout).toContain("HEAD is already the described tree; no new commit");
    expect(head()).toBe(before);
    expect(started().join("\n")).toContain(`land_head=${before}`);
  },
  SLOW,
);

posixOnly(
  "a commit readback missing its last line break, then SIGTERM, is not the described commit: land undoes it and starts no wait",
  () => {
    sh("direct; described");
    const before = head();
    writeFileSync(
      join(dir, "bin/git"),
      `#!/usr/bin/env bash\nif [[ "$*" == *'^{tree} '* ]]; then /usr/bin/git "$@" | head -c -1; kill -TERM "$$"; fi\nexec /usr/bin/git "$@"\n`,
      { mode: 0o755 },
    );
    const ran = land(repo);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("(a hook changed it), so land undid it");
    expect(head()).toBe(before);
    expect(started()).toEqual([]);
  },
  SLOW,
);

// A bd that answers its list, with a beads id the title names, then ends as END says.
const beadsList = (end: string) =>
  writeFileSync(
    join(dir, "bin/bd"),
    `#!/usr/bin/env bash\nprintf 'bd %s\\n' "$*" >>"$LOG"\n[[ $1 == list ]] || exit 1\nprintf '[{"id":"example-123"}]\\n'\n${end}\n`,
    { mode: 0o755 },
  );

for (const [how, end] of [
  ["a signal", 'kill -TERM "$$"'],
  ["its time limit", "exec sleep 25"],
] as const) {
  posixOnly(
    `a beads id in the title is refused even when bd's list ends by ${how} after its answer`,
    () => {
      sh("direct; mkdir .beads");
      // bd's time limit: one second here, not ten.
      vi.stubEnv("BERCAIL_TEST_BOUND_MS", "1000");
      beadsList(end);
      sh("described 'file: add a line for example-123'");
      const before = head();
      const ran = land(repo);
      expect(ran.status).toBe(1);
      expect(ran.stderr).toContain("fail: example-123 is a beads id");
      expect(head()).toBe(before);
      expect(started()).toEqual([]);
    },
    SLOW,
  );
}

posixOnly(
  "a beads list with no id the title names lets land commit, however bd ended",
  () => {
    sh("direct; mkdir .beads");
    beadsList('kill -TERM "$$"');
    sh("described");
    green();
    const before = head();
    const ran = land(repo);
    // (bash's shell also reports the signal that ended bd, on stderr.)
    expect(ran.status).toBe(0);
    expect(ran.stderr).not.toContain("beads id");
    expect(sh("git rev-parse HEAD^")).toBe(before);
  },
  SLOW,
);

posixOnly(
  "a backend probe that itself never ends is still stopped at its time limit, and land goes on with gh",
  () => {
    sh("git remote add origin https://origin.cursor.com/git/acme/widgets");
    // Ten seconds in use; one here (BERCAIL_TEST_BOUND_MS).
    vi.stubEnv("BERCAIL_TEST_BOUND_MS", "1000");
    writeFileSync(join(dir, "bin/origin"), "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 });
    sh("described");
    green();
    const t0 = Date.now();
    const ran = land(repo);
    // land asks once, and the wait it starts once more: its limit each, never the probe's thirty.
    expect(Date.now() - t0, "stopped at its time limit").toBeLessThan(VIA_BASH ? 45_000 : 15_000);
    expect(ran.stderr).toContain("origin repo view timed out");
    expect(ran.status).toBe(0);
  },
  SLOW,
);

posixOnly(
  "a backend probe that answers while a helper it started holds its stdout is taken at its word: Origin, so --ci-branch xyz is waited on",
  () => {
    sh(String.raw`gated
git remote set-url origin https://origin.cursor.com/acme/widgets
git remote set-url --push origin https://github.com/simoncrypta/bercail.git
described`);
    // The helper outlives any sane land by far, so the bound can be loose on a
    // crowded CI shard: a land that waited for it would take its whole minute.
    writeFileSync(
      join(dir, "bin/origin"),
      `#!/bin/sh\nsleep 60 2>/dev/null &\necho $! >"${dir}/helper.pid"\nprintf '{"mirrorStatus":"outbound"}\\n'\nexit 0\n`,
      {
        mode: 0o755,
      },
    );
    const before = head();
    const t0 = Date.now();
    const ran = land(repo, "--ci-branch", "xyz");
    const helper = Number(readFileSync(join(dir, "helper.pid"), "utf8"));
    try {
      expect(Date.now() - t0, "no wait for the helper").toBeLessThan(30_000);
      expect([ran.stderr, ran.status]).toEqual(["", 0]);
      expect(sh("git rev-parse HEAD^"), "committed on the old HEAD").toBe(before);
      expect(started().join("\n"), "the wait on xyz").toContain("--ci-branch xyz");
      expect(spawnSync("kill", ["-0", String(helper)]).status, "the helper was ended").not.toBe(0);
    } finally {
      spawnSync("kill", [String(helper)]);
    }
  },
  SLOW,
);

posixOnly(
  "in a UTF-8 locale, a fetch URL padded with U+3000 is still an Origin remote: its probe runs, and its SIGINT stops land with 130",
  () => {
    vi.stubEnv("LC_ALL", "C.UTF-8");
    sh(String.raw`gated
git remote set-url origin $'\u3000https://origin.cursor.com/acme/widgets'
git remote set-url --push origin https://github.com/simoncrypta/bercail.git
described`);
    writeFileSync(join(dir, "bin/origin"), '#!/bin/sh\nkill -INT "$$"\nsleep 5\n', { mode: 0o755 });
    // The URL's bytes read here, not through od | head, which pipefail fails
    // when head exits before od is done writing.
    expect(Buffer.from(sh("git remote get-url origin")).toString("hex", 0, 4)).toBe("e3808068");
    const before = head();
    expect(land(repo)).toEqual({ stdout: "", stderr: "", status: 130 });
    expect(head()).toBe(before);
    expect(logText()).toBe("");
  },
  SLOW,
);

posixOnly(
  "a git dir git cannot read stops land with git's status, as set -e did, before any commit or wait",
  () => {
    sh("described");
    writeFileSync(
      join(dir, "bin/git"),
      '#!/usr/bin/env bash\n[[ "$*" != *"rev-parse --absolute-git-dir"* ]] || { echo "fatal: no git dir" >&2; exit 128; }\nexec /usr/bin/git "$@"\n',
      { mode: 0o755 },
    );
    const before = head();
    expect(land(repo)).toEqual({ stdout: "", stderr: "fatal: no git dir\n", status: 128 });
    expect(head()).toBe(before);
    expect(started()).toEqual([]);
  },
  SLOW,
);

posixOnly(
  "a HEAD git cannot read after the commit stops land with git's status, as set -e did, and starts no wait",
  () => {
    sh("described");
    // The commit is made; the hook then leaves a config git cannot read.
    writeFileSync(join(repo, ".git/hooks/post-commit"), "#!/bin/sh\nprintf '[invalid\\n' >>.git/config\n", {
      mode: 0o755,
    });
    const before = head();
    const ran = land(repo);
    expect(ran.stdout).toBe("");
    expect(ran.stderr).toMatch(/^fatal: bad config line \d+ in file \.git\/config\n$/);
    expect(ran.status).toBe(128);
    expect(started(), "a wait was started").toEqual([]);
    sh("sed -i '$d' .git/config");
    expect(sh("git rev-parse HEAD^")).toBe(before);
    expect(sh("git log -1 --format=%s")).toBe("file: add a line");
  },
  SLOW,
);

posixOnly(
  "a branch name's leading U+FEFF is part of it: the desk's branch, origin/HEAD's trunk and --ci-branch keep it",
  () => {
    vi.stubEnv("LC_ALL", "C.UTF-8");
    const BOM = "\uFEFF";
    // The desk's branch is U+FEFF then main, and the trunk is main: a desk branch.
    sh("git branch -m $'\\xef\\xbb\\xbfmain'; described");
    const ran = land(repo, "--ci-branch", `${BOM}ci`);
    const sha = head();
    expect(ran.status, ran.stderr).toBe(0);
    expect(sh("git symbolic-ref --short HEAD")).toBe(`${BOM}main`);
    expect(sh("git log -1 --format=%s")).toBe("file: add a line");
    expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", `${BOM}main`, "--ci-branch", `${BOM}ci`));
    // origin/HEAD names the same U+FEFF main: the desk is on the trunk.
    sh(
      "git reset -q --soft HEAD^; git symbolic-ref refs/remotes/origin/HEAD $'refs/remotes/origin/\\xef\\xbb\\xbfmain'",
    );
    clearLog();
    clearInbox();
    refusedWith(
      land(repo),
      head(),
      `bercail land: ${repo} is on ${BOM}main itself: land a desk's branch, so its CI runs before ${BOM}main\n`,
    );
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a commit that fails puts the desk's merge back even when the commit cannot write to land's stdout",
  () => {
    sh("direct; merged; described");
    const before = head();
    const gd = join(repo, ".git");
    const files = ["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE"].map((name) => readFileSync(join(gd, name), "utf8"));
    writeFileSync(join(repo, ".git/hooks/pre-commit"), "#!/bin/sh\necho refused >&2\nexit 1\n", { mode: 0o755 });
    // git commit prints on land's own stdout, /dev/full, and logs that the write failed.
    writeFileSync(
      join(dir, "bin/git"),
      '#!/usr/bin/env bash\n[[ "$*" != *"commit -q -F -"* ]] || echo "said on stdout" || echo "commit stdout: refused" >>"$LOG"\nexec /usr/bin/git "$@"\n',
      { mode: 0o755 },
    );
    const env = { ...process.env, BERCAIL_ROOT: ROOT, BERCAIL_SELF: self() };
    const script = VIA_BASH
      ? 'set -euo pipefail; source "$0/lib/common.sh"; for n in "${BERCAIL_LIBS[@]}"; do source "$0/lib/$n.sh"; done; source "$0/lib/land.sh"; cmd_land "$1" >/dev/full'
      : `${JSON.stringify(process.execPath)} "$0/src/main.ts" land -- "$1" >/dev/full`;
    const ran = spawnSync("bash", ["-c", script, ROOT, repo], { cwd: repo, env, encoding: "utf8" });
    expect(ran.status, ran.stderr).toBe(1);
    expect(ran.stderr).toContain(
      `bercail land: git commit failed in ${repo}; its error is above, and nothing was committed\n`,
    );
    expect(head()).toBe(before);
    expect(["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE"].map((name) => readFileSync(join(gd, name), "utf8"))).toEqual(
      files,
    );
    expect(logText(), "the commit wrote to land's stdout itself").toContain("commit stdout: refused\n");
    expect(started()).toEqual([]);
  },
  SLOW,
);

posixOnly(
  "under LC_ALL=C, a push filter's pattern is still read as UTF-8 characters: the compiled land commits and waits where bash refused",
  () => {
    vi.stubEnv("LC_ALL", "C");
    sh(String.raw`gated https://github.com/acme/widgets.git
printf "name: CI\non:\n  push:\n    branches: ['é?x']\n" >.github/workflows/ci.yml
git add .github/workflows
described`);
    sh("runs CI:completed:success::xyz");
    const before = head();
    const ran = land(repo, "--ci-branch", "xyz");
    if (VIA_BASH) {
      // The stated difference: bash's pattern follows the locale, where é is two characters.
      expect(ran.status).toBe(1);
      expect(head()).toBe(before);
      expect(started()).toEqual([]);
      return;
    }
    const sha = head();
    expect(ran).toEqual({
      stdout: startedText(
        sha,
        "file: add a line",
        `git -C ${repo} push origin '${sha}^{commit}:refs/heads/xyz', so its CI runs on that exact commit`,
      ),
      stderr: "",
      status: 0,
    });
    expect(sh("git rev-parse HEAD^")).toBe(before);
    expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature", "--ci-branch", "xyz"));
  },
  SLOW,
);

posixOnly(
  "a Graphite config with only the trunk's metadata keeps the full CI: a BOM before the config, or a U+FEFF trunk, is no tracked branch",
  () => {
    sh("gated; described");
    const before = head();
    for (const setup of [
      String.raw`printf '\xef\xbb\xbf{"trunk":"main"}\n' >.git/.graphite_repo_config; git update-ref refs/branch-metadata/main HEAD`,
      String.raw`git update-ref -d refs/branch-metadata/main; printf '{"trunk":"\xef\xbb\xbfmain"}\n' >.git/.graphite_repo_config; git update-ref $'refs/branch-metadata/\xef\xbb\xbfmain' HEAD`,
    ]) {
      sh(setup);
      refusedWith(
        land(repo, "--ci-branch", "xyz"),
        before,
        `handoff-spawn: gt has a config here but tracks no branch, so not using Graphite. If this repo uses it, set "${repo}" = "gt" under [git] in bercail config.toml.\nbercail land: --ci-branch xyz is not under bercail-land/, where land's CI runs; nothing was committed\n`,
      );
    }
  },
  SLOW,
);

// util-linux's script, which gives a command a terminal; BSD's takes other words.
const SCRIPT = spawnSync("sh", ["-c", "command -v script && script --version"], { encoding: "utf8" });
const script = SCRIPT.status === 0 ? SCRIPT.stdout.split("\n")[0] : undefined;

it.skipIf(process.platform === "win32" || script === undefined)(
  "the commit's hooks see land's own stdout and stderr: one that refuses a terminal refuses under one, and commits without",
  () => {
    sh("described");
    green();
    writeFileSync(
      join(repo, ".git/hooks/pre-commit"),
      "#!/bin/sh\nif test -t 2; then echo 'refusing interactive commit' >&2; exit 1; fi\n",
      { mode: 0o755 },
    );
    const before = head();
    const env = {
      ...process.env,
      BERCAIL_ROOT: ROOT,
      BERCAIL_SELF: self(),
      SHELL: "/bin/bash",
      ROOT,
      REPO: repo,
      LAND: VIA_BASH
        ? 'set -euo pipefail; source "$0/lib/common.sh"; for n in "${BERCAIL_LIBS[@]}"; do source "$0/lib/$n.sh"; done; source "$0/lib/land.sh"; cmd_land "$1"'
        : `exec ${JSON.stringify(process.execPath)} "$0/src/main.ts" land -- "$1"`,
    };
    const ran = spawnSync(script ?? "script", ["-qec", 'bash -c "$LAND" "$ROOT" "$REPO"', "/dev/null"], {
      cwd: repo,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    expect(ran.status, ran.stdout).toBe(1);
    expect(ran.stdout).toContain("refusing interactive commit");
    expect(ran.stdout).toContain(
      `bercail land: git commit failed in ${repo}; its error is above, and nothing was committed`,
    );
    expect(head()).toBe(before);
    expect(started()).toEqual([]);
    // The same hook on pipes lets the commit through.
    const piped = land(repo);
    expect(piped.status, piped.stderr).toBe(0);
    expect(sh("git rev-parse HEAD^")).toBe(before);
    expect(logText().split("\n")[0]).toBe(hcLine(head(), "--branch", "feature"));
  },
  SLOW,
);

posixOnly(
  "a git killed by a signal on a read land needs stops land with 128 and the signal, as set -e did, before any commit or wait",
  () => {
    sh("described");
    writeFileSync(
      join(dir, "bin/git"),
      '#!/usr/bin/env bash\n[[ "$*" != *"rev-parse --absolute-git-dir"* ]] || { kill -"$SIG" "$$"; sleep 5; exit 1; }\nexec /usr/bin/git "$@"\n',
      { mode: 0o755 },
    );
    const before = head();
    for (const [signal, status] of [
      ["INT", 130],
      ["TERM", 143],
    ] as const) {
      vi.stubEnv("SIG", signal);
      const ran = land(repo);
      expect({ stdout: ran.stdout, status: ran.status }, `${signal}: ${ran.stderr}`).toEqual({ stdout: "", status });
      expect(head()).toBe(before);
      expect(started()).toEqual([]);
    }
  },
  SLOW,
);

posixOnly(
  "a handoff line of U+3000 is no JSON whitespace: the lines read end there, and a record after it cannot replace the desk's stack",
  () => {
    sh("stacked");
    const file = join(state(), "bercail/handoffs.jsonl");
    const own = readFileSync(file, "utf8");
    // jq stops at the U+3000 line; JS's trim would skip it, and the incomplete record after it would name the desk.
    writeFileSync(file, `${own}\u3000\n{"path":${JSON.stringify(JSON.parse(own).path)}}\n`);
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
  },
  SLOW,
);

posixOnly(
  "the handoff file's BOM is skipped only at its start, as jq reads it: a later line that has one ends the lines read",
  () => {
    sh("stacked");
    const file = join(state(), "bercail/handoffs.jsonl");
    const own = readFileSync(file, "utf8");
    writeFileSync(file, `\uFEFF${own}`);
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
    clearLog();
    writeFileSync(file, `{"path":"/elsewhere"}\n\uFEFF${own}`);
    const before = head();
    const ran = land(repo);
    expect(logText(), "bd was asked").not.toContain("bd show");
    // No handoff line names the desk: it lands as any desk does, on its own HEAD.
    const sha = head();
    const ci = `bercail-land/feature/${sha}`;
    expect(ran).toEqual({
      stdout: startedText(
        sha,
        "file: add a line",
        `git -C ${repo} push origin '${sha}^{commit}:refs/heads/${ci}', so its CI runs on that exact commit`,
      ),
      stderr: "",
      status: 0,
    });
    expect(sh("git rev-parse HEAD^")).toBe(before);
    expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature", "--ci-branch", ci));
  },
  SLOW,
);

posixOnly(
  "a staged name that is U+FEFF, or starts with it, is high stakes: a direct land wants --reviewed-by, naming it, and starts no wait",
  () => {
    sh(String.raw`git config core.quotePath false
mkdir -p .bercail
printf 'integrate = "direct"\nhigh_stakes = ["**"]\n' >.bercail/policy.toml
git add -f .bercail/policy.toml && git commit -qm policy`);
    green();
    const before = head();
    for (const name of ["\uFEFF", "\uFEFFfile"]) {
      // The only staged path.
      vi.stubEnv("NAME", name);
      sh(String.raw`git reset -q; printf 'hi\n' >"$NAME"; git add -- "$NAME"
jq -n --arg t "$(git write-tree)" \
  '{tree: $t, checks: [{kind: "test", command: "bash tests/run.sh", exit_code: 0, evidence: "all passed"}]}' >.bercail/validate.json
printf -- '---\ntitle: x: add\n---\nAdds a line.\n\nValidation: bash tests/run.sh passed.\n' >.bercail/description.md
"$ROOT/bin/bercail" describe stamp >/dev/null`);
      refusedWith(
        land(repo),
        before,
        `bercail describe: 1 line in 1 file, stakes high: ${name}; the person reviews it before it is committed or merged, and this repo commits straight to main: once they gave their LGTM, pass --reviewed-by "<their name>"\n`,
      );
      rmSync(join(repo, name));
    }
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, a fetch URL of U+FEFF then entire:// is no Entire remote: the push URL's full CI is waited for",
  () => {
    sh(String.raw`gated
git remote set-url origin $'\xef\xbb\xbfentire://aws-us-east-2.entire.io/et/acme/widgets'
git remote set-url --push origin https://github.com/simoncrypta/bercail.git
described; runs CI:completed:success:ci.yml`);
    const before = head();
    const ran = land(repo);
    const sha = head();
    const ref = `bercail-land/feature/${sha}`;
    expect(ran).toEqual({
      stdout: startedText(
        sha,
        "file: add a line",
        `git -C ${repo} push origin '${sha}^{commit}:refs/heads/${ref}', so land's CI runs on that exact commit`,
      ),
      stderr: "",
      status: 0,
    });
    expect(sh("git rev-parse HEAD^")).toBe(before);
    expect(logText().split("\n")[0]).toBe(hcLine(sha, "--full", "feature"));
  },
  SLOW,
);

// land REPO as land() runs it, but as the leader of its own session, so a signal to it reaches no other process.
const landInSession = (): Ran => {
  const env = { ...process.env, BERCAIL_ROOT: ROOT, BERCAIL_SELF: self() };
  const words = VIA_BASH
    ? [
        "bash",
        "-c",
        'set -euo pipefail; source "$0/lib/common.sh"; for n in "${BERCAIL_LIBS[@]}"; do source "$0/lib/$n.sh"; done; source "$0/lib/land.sh"; cmd_land "$1"',
        ROOT,
        repo,
      ]
    : [process.execPath, join(ROOT, "src/main.ts"), "land", "--", repo];
  const ran = spawnSync(setsid ?? "setsid", ["--wait", ...words], { cwd: repo, env, encoding: "utf8" });
  return { stdout: ran.stdout, stderr: ran.stderr, status: ran.status ?? -1 };
};

// land REPO as landInSession runs it, with SIGINT at its default, as a Ctrl-C finds it, and the
// status a shell would give: 128 + the signal when land itself died of one.
const landInGroup = (): Ran => {
  const env = { ...process.env, BERCAIL_ROOT: ROOT, BERCAIL_SELF: self() };
  const words = VIA_BASH
    ? [
        "bash",
        "-c",
        'set -euo pipefail; source "$0/lib/common.sh"; for n in "${BERCAIL_LIBS[@]}"; do source "$0/lib/$n.sh"; done; source "$0/lib/land.sh"; cmd_land "$1"',
        ROOT,
        repo,
      ]
    : [process.execPath, join(ROOT, "src/main.ts"), "land", "--", repo];
  const ran = spawnSync("env", ["--default-signal=INT", setsid ?? "setsid", "--wait", ...words], {
    cwd: repo,
    env,
    encoding: "utf8",
  });
  const signal = ran.signal === null ? undefined : constants.signals[ran.signal];
  return { stdout: ran.stdout, stderr: ran.stderr, status: signal === undefined ? (ran.status ?? -1) : 128 + signal };
};

for (const style of ["direct", "pr"] as const) {
  inSession(
    `a Ctrl-C while land asks git whether anything is staged commits nothing (${style}), as bash`,
    () => {
      sh(style === "direct" ? "direct; described" : "described");
      const before = head();
      const index = sh("git write-tree");
      // Armed once land has its git dir; then its own session's group gets SIGINT, git first.
      writeFileSync(
        join(dir, "bin/git"),
        `#!/usr/bin/env bash
[[ "$*" != *"rev-parse --absolute-git-dir"* ]] || : >"${dir}/armed"
if [[ -e "${dir}/armed" && "$*" == *"diff --cached --quiet" ]]; then kill -INT 0; exit 130; fi
exec /usr/bin/git "$@"
`,
        { mode: 0o755 },
      );
      const ran = landInGroup();
      expect([ran.stdout, ran.status], "stopped by the interrupt").toEqual(["", 130]);
      expect(head(), "no commit").toBe(before);
      expect(sh("git write-tree"), "the staged change is as it was").toBe(index);
      expect(started(), "no wait").toEqual([]);
    },
    SLOW,
  );
}

inSession(
  "where the policy integrates direct, a SIGINT to land while its commit fails still puts the desk's merge back",
  () => {
    sh("direct; merged; described");
    const before = head();
    const gd = join(repo, ".git");
    const names = ["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE"];
    const files = names.map((name) => readFileSync(join(gd, name), "utf8"));
    // The commit signals land itself, its parent, and fails.
    writeFileSync(
      join(dir, "bin/git"),
      '#!/usr/bin/env bash\n[[ "$*" != *"commit -q -F -"* ]] || { kill -INT "$PPID"; exit 1; }\nexec /usr/bin/git "$@"\n',
      { mode: 0o755 },
    );
    const ran = landInSession();
    // bash saw the commit fail and stopped with 1; the compiled land stops for the interrupt, with 130.
    expect(ran).toEqual(
      VIA_BASH
        ? {
            stdout: "",
            stderr: `bercail land: git commit failed in ${repo}; its error is above, and nothing was committed\n`,
            status: 1,
          }
        : { stdout: "", stderr: "", status: 130 },
    );
    expect(head()).toBe(before);
    expect(names.map((name) => readFileSync(join(gd, name), "utf8"))).toEqual(files);
    expect(started()).toEqual([]);
  },
  SLOW,
);

inSession(
  "where the policy integrates direct, a SIGINT to land while its commit goes through keeps the commit",
  () => {
    sh("direct; merged; described");
    green();
    const tip = sh("git rev-parse main");
    // The commit is made, then signals land itself, its parent.
    writeFileSync(
      join(dir, "bin/git"),
      '#!/usr/bin/env bash\n[[ "$*" != *"commit -q -F -"* ]] || { /usr/bin/git "$@"; rc=$?; kill -INT "$PPID"; exit "$rc"; }\nexec /usr/bin/git "$@"\n',
      { mode: 0o755 },
    );
    const ran = landInSession();
    expect(sh("git rev-parse HEAD^@"), "the commit was undone").toBe(tip);
    expect(sh("git log -1 --format=%s")).toBe("file: add a line");
    expect(existsSync(join(repo, ".git/MERGE_HEAD"))).toBe(false);
    if (VIA_BASH) {
      // bash saw the commit go through and went on to the wait.
      expect({ stderr: ran.stderr, status: ran.status }).toEqual({ stderr: "", status: 0 });
      expect(logText().split("\n")[0]).toBe(
        hcLine(head(), "--branch", "feature", "--ci-branch", `bercail-land/feature/${head()}`),
      );
      return;
    }
    // The compiled land stops for the interrupt once the commit is made, with 130 and no wait.
    expect(ran).toEqual({
      stdout: "",
      stderr: "",
      status: 130,
    });
    expect(started()).toEqual([]);
    expect(readdirSync(join(dir, "tmp")), "the saved merge was left behind").toEqual([]);
  },
  SLOW,
);

inSession(
  "where the policy integrates direct, a SIGINT to land while a hook changes its commit still undoes the commit and puts the merge back",
  () => {
    sh(String.raw`direct; merged; described
printf '#!/bin/sh\nprintf "hook\\n" >>file.txt\ngit add file.txt\n' >.git/hooks/pre-commit
chmod +x .git/hooks/pre-commit`);
    green();
    const before = head();
    const gd = join(repo, ".git");
    const names = ["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE"];
    const files = names.map((name) => readFileSync(join(gd, name), "utf8"));
    // The commit is made, the hook's line in it, then signals land itself, its parent.
    writeFileSync(
      join(dir, "bin/git"),
      '#!/usr/bin/env bash\n[[ "$*" != *"commit -q -F -"* ]] || { /usr/bin/git "$@"; rc=$?; kill -INT "$PPID"; exit "$rc"; }\nexec /usr/bin/git "$@"\n',
      { mode: 0o755 },
    );
    const ran = landInSession();
    if (VIA_BASH) {
      // bash went on to read the commit back, and stopped on the hook's change.
      expect({ stdout: ran.stdout, status: ran.status }, ran.stderr).toEqual({ stdout: "", status: 1 });
      expect(ran.stderr).toContain("(a hook changed it), so land undid it");
    } else {
      expect(ran).toEqual({ stdout: "", stderr: "", status: 130 });
    }
    expect(head(), "the hook's commit was kept").toBe(before);
    expect(names.map((name) => readFileSync(join(gd, name), "utf8"))).toEqual(files);
    expect(sh("git show :file.txt"), "the hook's edit is not staged").toBe("base\nnew\nhook");
    expect(started()).toEqual([]);
    expect(readdirSync(join(dir, "tmp")), "the saved merge was left behind").toEqual([]);
  },
  SLOW,
);

inSession(
  "where the policy integrates direct, a SIGINT to land while its flatten fails still puts the desk's merge back",
  () => {
    sh("direct; merged; described");
    green();
    const before = head();
    const gd = join(repo, ".git");
    const names = ["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE"];
    const files = names.map((name) => readFileSync(join(gd, name), "utf8"));
    // The flatten's reset onto the tip signals land itself, its parent, and fails.
    writeFileSync(
      join(dir, "bin/git"),
      `#!/usr/bin/env bash\n[[ "$*" != *'reset -q --soft '* ]] || { kill -INT "$PPID"; exit 1; }\nexec /usr/bin/git "$@"\n`,
      { mode: 0o755 },
    );
    const ran = landInSession();
    expect(ran).toEqual({
      stdout: "",
      stderr: `bercail land: could not put HEAD on ${short(sh("git rev-parse main"))} with the merged tree staged in ${repo}; its merge is as it was\n`,
      // bash saw the reset fail and stopped with 1; the compiled land stops for the interrupt, with 130.
      status: VIA_BASH ? 1 : 130,
    });
    expect(head()).toBe(before);
    expect(names.map((name) => readFileSync(join(gd, name), "utf8"))).toEqual(files);
    expect(started()).toEqual([]);
    expect(readdirSync(join(dir, "tmp")), "the saved merge was left behind").toEqual([]);
  },
  SLOW,
);

for (const step of ["merge --quit", "reset -q --soft "]) {
  inSession(
    `where the policy integrates direct, a SIGINT to land once its flatten's ${step.trim()} went through carries the merge to its one commit`,
    () => {
      sh("direct; merged; described");
      green();
      const tip = sh("git rev-parse main");
      vi.stubEnv("STEP", step);
      // The step is made, then signals land itself, its parent (under bash, the $(...) it runs in).
      writeFileSync(
        join(dir, "bin/git"),
        '#!/usr/bin/env bash\n[[ "$*" != *"$STEP"* ]] || { /usr/bin/git "$@"; rc=$?; kill -INT "$PPID"; exit "$rc"; }\nexec /usr/bin/git "$@"\n',
        { mode: 0o755 },
      );
      const ran = landInSession();
      // Never left dismantled: the merge is one commit on the trunk's tip, with the described text.
      expect(sh("git rev-parse HEAD^@"), ran.stderr).toBe(tip);
      expect(sh("git rev-parse HEAD^{tree}")).toBe(sh("sed -n 's/^tree: //p' .bercail/description.md"));
      expect(sh("git log -1 --format=%s")).toBe("file: add a line");
      expect(existsSync(join(repo, ".git/MERGE_HEAD"))).toBe(false);
      expect(readdirSync(join(dir, "tmp")), "the saved merge was left behind").toEqual([]);
      if (VIA_BASH) {
        // bash's $(...) took the signal for its child's and went on to the wait.
        expect({ stderr: ran.stderr, status: ran.status }).toEqual({ stderr: "", status: 0 });
        expect(logText().split("\n")[0]).toBe(
          hcLine(head(), "--branch", "feature", "--ci-branch", `bercail-land/feature/${head()}`),
        );
        return;
      }
      // The compiled land carries the step through to the commit's readback, then stops with 130 and no wait.
      expect(ran).toEqual({ stdout: "", stderr: "", status: 130 });
      expect(started()).toEqual([]);
    },
    SLOW,
  );
}

posixOnly(
  "where the policy integrates direct, a MERGE_HEAD that starts with a BOM names no trunk tip: land refuses the merge and leaves it",
  () => {
    sh(String.raw`direct; merged; described
{ printf '\xef\xbb\xbf'; cat .git/MERGE_HEAD; } >.git/MERGE_HEAD.new && mv -f .git/MERGE_HEAD.new .git/MERGE_HEAD`);
    const before = head();
    const merge = readFileSync(join(repo, ".git/MERGE_HEAD"), "latin1");
    refusedWith(
      land(repo),
      before,
      `bercail land: ${repo} is merging something other than main's tip (${short(sh("git rev-parse main"))}), and main takes no merge commit: the desk merges only main's tip, or ends the merge, and runs /validate again; nothing was committed\n`,
    );
    expect(readFileSync(join(repo, ".git/MERGE_HEAD"), "latin1"), "the merge was changed").toBe(merge);
  },
  SLOW,
);

// bercail land in a repo with no CI: Shep's ready event comes at once, with no wait to
// time out. A repo whose CI could not be read, or shows anywhere, waits as any other.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect } from "@effect/vitest";
import {
  posixOnly,
  SLOW,
  dir,
  repo,
  inbox,
  sh,
  land,
  head,
  short,
  logText,
  clearInbox,
  event,
  hcLine,
  startedText,
  wrapGh,
} from "./land_fixture.ts";
import { native } from "./parity_harness.ts";
import { noCi } from "../src/landWait.ts";

const trunkWith = (rollup: unknown) =>
  JSON.stringify({
    data: { repository: { ref: { target: { history: { nodes: [{ statusCheckRollup: rollup }] } } } } },
  });
// What GitHub says of a repo: its workflows and its trunk's checks, each a file gh prints.
const github = (workflows: string, checks: string) => {
  writeFileSync(join(dir, "workflows"), workflows);
  writeFileSync(join(dir, "checks"), checks);
};
const NO_WORKFLOWS = '{"total_count":0,"workflows":[]}';

beforeEach(() => {
  if (process.platform === "win32") {
    return;
  }
  wrapGh(`answer() { printf 'gh %s\\n' "$*" >>"$LOG"; [[ -s "$1" ]] || { echo "gh: HTTP 502" >&2; exit 1; }; cat "$1"; exit; }
case "$*" in
  "api --hostname github.com repos/acme/widgets/actions/workflows") answer ${JSON.stringify(join(dir, "workflows"))} ;;
  "api --hostname github.com graphql "*"owner=acme -f name=widgets -f ref=refs/heads/main") answer ${JSON.stringify(join(dir, "checks"))} ;;
esac
exec "$REAL" "$@"
`);
  github(NO_WORKFLOWS, trunkWith(null));
  sh("runs; git remote add origin git@github.com:acme/widgets.git");
});

const NONE = "no CI to wait for: the repo has none; the land event is in Shep's inbox\n";

posixOnly(
  "a direct repo with no CI is ready at once: no wait, no CI ref, and the event says the push to the trunk",
  () => {
    sh("direct; described");
    const ran = land(repo);
    const sha = head();
    expect(ran).toEqual({
      stdout: `committed ${short(sha)} on feature: file: add a line\n${NONE}`,
      stderr: "",
      status: 0,
    });
    expect(logText(), "a wait was started").not.toMatch(/^hc /m);
    const ev = event();
    clearInbox();
    expect(land(repo, "--ci-branch", "restacked").stdout, "a push no CI needs").toBe(
      `HEAD is already the described tree; no new commit\n${ran.stdout}`,
    );
    expect(ev.land).toEqual({ status: "ready", head: sha, branch: "feature", runs: [] });
    expect(ev.text).toBe(
      `feature at ${short(sha)} in repo is ready to land: no CI to wait for. Land that commit the way the repo policy says (straight to main: git push origin ${sha}:main).`,
    );
  },
  SLOW,
);

posixOnly(
  "a repo with no CI and no policy is ready at once too, with the push of its branch, or of --ci-branch, for a PR",
  () => {
    sh("described");
    const ran = land(repo);
    const sha = head();
    const committed = `committed ${short(sha)} on feature: file: add a line\n${NONE}`;
    expect(ran).toEqual({
      stdout: `${committed}next: git -C ${repo} push origin feature, if it lands by PR\n`,
      stderr: "",
      status: 0,
    });
    expect(event().land.status).toBe("ready");
    clearInbox();
    expect(land(repo, "--ci-branch", "restacked").stdout).toBe(
      `HEAD is already the described tree; no new commit\n${committed}next: git -C ${repo} push origin '${sha}^{commit}:refs/heads/restacked'\n`,
    );
    expect(event().land.status).toBe("ready");
    expect(logText(), "a wait was started").not.toMatch(/^hc /m);
  },
  SLOW,
);

posixOnly(
  "an event that cannot be written fails land, which still says the commit it made",
  () => {
    rmSync(inbox, { recursive: true });
    sh("direct; described");
    const ran = land(repo);
    expect(ran.status).toBe(1);
    expect(ran.stdout).toBe(`committed ${short(head())} on feature: file: add a line\n`);
    expect(ran.stderr).toContain("bercail land: no Shep inbox in ");
  },
  SLOW,
);

posixOnly(
  "a repo whose CI cannot be read waits for it, and land says why: nothing is ready",
  () => {
    github("", trunkWith(null));
    sh("described");
    const ran = land(repo);
    const sha = head();
    expect(ran.stdout).toBe(
      startedText(sha, "file: add a line", `git -C ${repo} push origin feature, so its CI runs`).replace(
        "\nnext:",
        "\nnote: this commit has no workflow, but land cannot rule CI out, so it waits: gh api exited 1: gh: HTTP 502\nnext:",
      ),
    );
    expect(logText().split("\n")).toContain(hcLine(sha, "--branch", "feature"));
    expect(event().land.status).toBe("timeout");
  },
  SLOW,
);

posixOnly(
  "CI that shows anywhere, or could not be read, is never no CI",
  async () => {
    const policy = (line: string) => () => sh(`mkdir -p .bercail; printf '%s\\n' '${line}' >.bercail/policy.toml`);
    // The person's own config, which needs no trust.
    const config = join(process.env.XDG_CONFIG_HOME ?? "", "bercail/config.toml");
    const github502 = "gh api exited 1: gh: HTTP 502";
    const unread = "the checks on main could not be read from GitHub";
    const checked = "commits on main have checks or statuses on GitHub";
    const cases: ReadonlyArray<readonly [string | undefined, () => unknown]> = [
      [github502, () => github("", trunkWith(null))],
      [github502, () => github(NO_WORKFLOWS, "")],
      ["gh api's list of workflows could not be read", () => github("<html>", trunkWith(null))],
      ["GitHub lists 1 workflow(s) for acme/widgets", () => github('{"total_count":1}', trunkWith(null))],
      [checked, () => github(NO_WORKFLOWS, trunkWith({ state: "SUCCESS" }))],
      [unread, () => github(NO_WORKFLOWS, '{"data":{"repository":{"ref":null}}}')],
      [unread, () => github(NO_WORKFLOWS, trunkWith(null).replace("{", '{"errors":[{"message":"timeout"}],'))],
      [unread, () => github(NO_WORKFLOWS, trunkWith(null).replace(/\[.*\]/, "[]"))],
      [unread, () => github(NO_WORKFLOWS, trunkWith(null).replace(/\[.*\]/, "[{}]"))],
      [
        "origin does not push to one github.com repo",
        () => sh("git remote set-url origin https://gitlab.com/acme/widgets.git"),
      ],
      ["the repo's policy names required_ci", policy('required_ci = [".github/workflows/ci.yml"]')],
      [
        "the repo's policy names required_ci",
        () => writeFileSync(config, `[policy."${repo}"]\nrequired_ci = [".github/workflows/ci.yml"]\n`),
      ],
      ["the repo's policy could not be read whole: see bercail policy show", policy('required_ci = ["circleci"]')],
      // The commit's own workflow: the ordinary wait, with nothing to explain.
      [
        undefined,
        () => sh("mkdir -p .github/workflows; touch .github/workflows/ci.yml; git add .github; git commit -qm ci"),
      ],
    ];
    const noCommit = "0".repeat(40);
    expect(await native(noCi(repo, noCommit, "main"))).toEqual({
      none: false,
      why: "git could not list the commit's workflows",
    });
    // From a desk, the policy is still the main checkout's.
    sh("git worktree add -q ../desk -b desk");
    policy('required_ci = [".github/workflows/ci.yml"]')();
    expect(await native(noCi(join(dir, "desk"), head(), "main"))).toEqual({
      none: false,
      why: "the repo's policy names required_ci",
    });
    mkdirSync(join(config, ".."), { recursive: true });
    for (const [why, given] of cases) {
      writeFileSync(config, "");
      github(NO_WORKFLOWS, trunkWith(null));
      sh("rm -f .bercail/policy.toml; git remote set-url origin git@github.com:acme/widgets.git");
      expect(await native(noCi(repo, head(), "main")), "before the case").toEqual({ none: true });
      given();
      expect(await native(noCi(repo, head(), "main")), why).toEqual({ none: false, why });
    }
  },
  SLOW,
);

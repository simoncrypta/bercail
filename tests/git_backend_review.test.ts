// A two-PR stack published only as branch heads, never as GitHub pull refs.
import { existsSync, lstatSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolate, json, ROOT, writeJson } from "./shell.ts";

const url = "https://review.cursor.com/pr/acme/widgets/2";
const alternate = "https://cursor.com/codebase/acme/widgets/pull/2";
const probe = `node "$ROOT/tests/review_source_probe.ts"`;

function setup(ctx: TestContext) {
  const { dir, home, env, run, needCompiled } = isolate();
  needCompiled(ctx);
  const work = `${dir}/work`;
  Object.assign(env, {
    WORK: work,
    FIX: dir,
    STOP_INPUT: "",
    FAKE_STACK_API: "",
    REMOTE: `${dir}/remote.git`,
    BERCAIL_CONFIG: `${dir}/config.toml`,
    HERDR_APP_BIN: `${dir}/bin/herdr-app`,
    GIT_ALLOW_PROTOCOL: "file",
    GIT_AUTHOR_NAME: "test",
    GIT_COMMITTER_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_EMAIL: "test@example.com",
  });
  const stub = (name: string, script: string) =>
    writeFileSync(`${dir}/bin/${name}`, `#!/usr/bin/env bash\n${script}\n`, { mode: 0o755 });
  stub("bd", "exit 1");
  stub("herdr-app", "exit 1");
  stub("gt", 'echo "gt must not run" >&2; exit 99');
  const sh = (script: string) => {
    const { status, output } = run(["bash", "-ec", script]);
    expect(status, output).toBe(0);
    return output.replace(/\n$/, "");
  };
  sh(`git init -q --bare -b main "$REMOTE"; git init -q -b main seed; cd seed
    git config user.name test; git config user.email test@example.com
    echo base >file; git add file; git commit -qm base
    for b in one two; do git switch -qc "$b"; echo "$b" >>file; git commit -qam "$b"; done
    git push -q "$REMOTE" main one two; git clone -q "$REMOTE" "$WORK"`);
  const [base, two] = sh("git -C seed rev-parse main two").split("\n");
  sh(`for n in 1 2; do
    head=one parent=main
    if [[ $n == 2 ]]; then head=two parent=one; fi
    jq -n --argjson n "$n" --arg head "$head" --arg parent "$parent" \\
      --arg sha "$(git -C seed rev-parse "$head")" --arg base "$(git -C seed rev-parse "$parent")" '
      {number:$n,title:("Change " + ($n|tostring)),body:"An independently useful slice.",url:("https://review.cursor.com/pr/acme/widgets/"+($n|tostring)),
       author:{id:"actor-1",kind:"user",displayName:"Test Author",avatarUrl:""},isDraft:false,baseRefName:$parent,headRefName:$head,headRefOid:$sha,baseRefOid:$base,
       files:[{path:"file",changeKind:"modified",isBinary:false,additions:1,deletions:0}]}' >"pr-$n.json"
    done`);
  const members = [
    { branch: "two", parent: "one", number: 2 },
    { branch: "one", parent: "main", number: 1 },
  ];
  writeJson(`${dir}/native.json`, { source: "remote", trunk: "main", members });
  stub(
    "origin",
    `printf '%s\\n' "$*" >>"$FIX/origin.log"
    if [[ "$1 $2 $3" == "$STOP_INPUT" ]]; then kill -INT "$$"; fi
    case "$1 $2" in
      'stack view') git rev-parse --git-dir >/dev/null 2>&1 && exit 9
        [[ "$*" == *'--json source,trunk,members'* && "$*" == *'-R acme/widgets'* ]] || exit 9
        cat "$FIX/native.json" ;;
      'pr view') [[ "$*" != *closingIssuesReferences* && "$*" != *statusCheckRollup* && "$*" != *'-R origin.cursor.com/'* ]] || exit 9
        cat "$FIX/pr-$3.json" ;;
      'pr checks') echo '[{"name":"test","status":"completed","conclusion":"success","detailsUrl":"https://ci/test"}]' ;;
      'pr list') echo '[{"number":2,"url":"${alternate}"}]' ;;
      'repo clone') git clone -q "$REMOTE" "$4" ;;
      *) exit 9 ;;
    esac`,
  );
  stub(
    "gh",
    `echo "$PWD $*" >>"$FIX/gh.log"
    case "$1 $2" in
      'stack view') [ "$PWD" != "$WORK" ] || exit 9
        echo '{"trunk":"main","branches":[{"name":"one","base":"SHA-NOT-BRANCH","pr":{"number":1}},{"name":"two","base":"SHA-NOT-BRANCH","pr":{"number":2}}]}' ;;
      'repo view') echo '{"defaultBranchRef":{"name":"main"}}' ;;
      'api --hostname') case "$FAKE_STACK_API" in
        found) echo '[{"pull_requests":[{"number":1},{"number":2}]}]' ;;
        missing) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;
        broken) echo 'gh: Unauthorized (HTTP 401)' >&2; exit 1 ;;
        *) echo '[]' ;; esac ;;
      'stack checkout') [[ "$PWD" != "$WORK" && "$3" == https://* && ! -e .git/gh-stack ]] || exit 9 ;;
      *) exit 9 ;;
    esac`,
  );
  const branches = members.toReversed().map(({ branch, number }) => ({ branch, pullRequest: { number } }));
  const catalog = (repo: string) =>
    writeJson(`${dir}/${repo}/.git/gh-stack`, {
      schemaVersion: 1,
      repository: "github.com/acme/widgets",
      stacks: [{ trunk: { branch: "main" }, branches }],
    });
  const discover = (headRefOid = two) => {
    const entry = { ...json(`${dir}/pr-2.json`), url: "https://github.com/acme/widgets/pull/2", headRefOid };
    writeJson(`${dir}/entry.json`, entry);
    return JSON.parse(sh(`${probe} discover github.com/acme/widgets "$FIX/entry.json" "$WORK" "$FIX/sync" gh`));
  };
  const origin = () => {
    writeFileSync(env.BERCAIL_CONFIG!, `[git]\n"${work}" = "origin"\n`);
    writeFileSync(`${work}/.git/bercail-review-repo`, "origin.cursor.com/acme/widgets\n");
  };
  return { dir, home, work, env, stub, sh, run, base, two, catalog, discover, origin };
}

it("gh stack selects requested PR and refreshes only a private clone", (ctx) => {
  const { sh, catalog, discover } = setup(ctx);
  catalog("work");
  sh("git -C work symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/one");
  const source = () => sh("cd work; git status --porcelain; git rev-parse HEAD; cksum .git/gh-stack");
  const before = source();
  expect(discover()).toMatchObject({ via: "gh-stack", trunk: "main", numbers: [1, 2] });
  expect(source()).toBe(before);
});

it("repeat gh gather fetches missing heads and keeps its private index clean", (ctx) => {
  const { sh, base, catalog, discover } = setup(ctx);
  catalog("work");
  discover();
  const advanced = sh('cd seed; echo advance >>file; git commit -qam next; git push -q "$REMOTE" two; git rev-parse @');
  discover(advanced);
  expect(sh("git -C sync status --porcelain")).toBe("");
  expect(sh("git -C sync rev-parse HEAD")).toBe(advanced);
  expect(sh("git -C work rev-parse HEAD")).toBe(base);
});

it("remote-only gh stacks use native checkout and leave the source catalog alone", (ctx) => {
  const { env, work, dir, catalog, discover } = setup(ctx);
  env.FAKE_STACK_API = "found";
  expect(discover().via).toBe("gh-stack");
  expect(existsSync(`${work}/.git/gh-stack`)).toBe(false);
  catalog("sync");
  discover();
  expect(readFileSync(`${dir}/gh.log`, "utf8").match(/stack checkout https:/g)).toHaveLength(2);
});

it("remote-only gh stacks: only empty/404 falls back to the GitHub walk", (ctx) => {
  const { run } = setup(ctx);
  for (const [api, code] of Object.entries({ missing: 3, broken: 1 })) {
    const script = `source "$ROOT/lib/common.sh"; run_compiled review-pr gh-stack -- "$WORK" "$FIX/pr-2.json" "$FIX/${api}-sync" github.com/acme/widgets 60 300`;
    expect(run(["bash", "-c", script], { env: { FAKE_STACK_API: api } }).status).toBe(code);
  }
});

it("Origin review accepts both URL formats and branches, gathers native stack/PR/checks without gh", (ctx) => {
  const { sh, dir, two, origin, run } = setup(ctx);
  origin();
  let stack = "";
  for (const link of [url, alternate]) {
    stack = JSON.parse(sh(`cd work; "$ROOT/bin/bercail" review-pr ${link} --no-run 2>"$FIX/err"`)).stack;
    const saved = json(`${stack}/stack.json`);
    expect(saved.prs.map((pr: { number: number }) => pr.number)).toEqual([1, 2]);
    expect(saved.git).toBe("origin");
    expect(saved.prs[0].author).toBe("Test Author");
    expect(json(`${stack}/pr-2/${two}/ci.json`)[0].bucket).toBe("pass");
    expect(sh("git -C work branch --show-current")).toBe("main");
  }
  expect(run([`${ROOT}/bin/bercail`, "review-pr", "open", "2", "--stack", stack]).status).toBe(0);
  expect(readFileSync(`${dir}/origin.log`, "utf8")).toContain("pr view 2 -R acme/widgets --web");
  sh('cd work; "$ROOT/bin/bercail" review-pr two --no-run');
  expect(existsSync(`${dir}/gh.log`)).toBe(false);
});

it.for(["pr view 1", "pr checks 1", "diff"])("Ctrl-C during %s stops gather without publishing", (input, ctx) => {
  const { origin, env, stub, sh, run, work } = setup(ctx);
  origin();
  env.STOP_INPUT = input;
  if (input === "diff") {
    env.REAL_GIT = sh("command -v git");
    stub("git", 'if [ "$1 $2" = "--no-pager diff" ]; then kill -INT "$$"; fi\nexec "$REAL_GIT" "$@"');
  }
  const stack = `${env.XDG_STATE_HOME}/bercail/reviews/origin.cursor.com/acme/widgets/stack-1`;
  const result = run(["bash", "-c", `"$ROOT/bin/bercail" review-pr ${url} --no-run; exit $?`], { cwd: work });
  expect(result).toEqual({ status: 130, output: `bercail review-pr: the stack is ${stack}\n` });
  expect(lstatSync(`${stack}/context.lock`, { throwIfNoEntry: false })).toBeUndefined();
  expect(existsSync(`${stack}/stack.json`)).toBe(false);
});

it("Origin fallback clones to ~/Work/<repo> without gh", (ctx) => {
  const { home, dir, sh, origin } = setup(ctx);
  origin();
  sh(`"$ROOT/bin/bercail" review-pr ${url} --no-run`);
  expect(statSync(`${home}/Work/widgets/.git`).isDirectory()).toBe(true);
  expect(existsSync(`${dir}/gh.log`)).toBe(false);
});

it("Origin remotes match environment hosts exactly, not lookalikes", (ctx) => {
  const { work, sh } = setup(ctx);
  const find = (host: string) =>
    sh(`cd work; git remote set-url origin https://${host}/acme/widgets.git
        ${probe} find-source origin.cursor.com acme widgets`);
  expect(find("origin-staging.cursor.com/git")).toBe(work);
  expect(find("origin.cursor.com.evil")).toBe("");
});

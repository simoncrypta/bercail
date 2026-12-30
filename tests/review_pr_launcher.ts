// The real review-pr launcher with a local PR head and the installed layout.
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { constants as os } from "node:os";
import { expect, onTestFinished, type TestContext, vi } from "vite-plus/test";
import { end, session } from "./review_pr_fixture.ts";
import { isolate, json, ROOT, writeJson } from "./shell.ts";

export const cli = `${ROOT}/bin/bercail`;
export const pulls = "https://github.com/acme/widgets/pull/";
export const url = `${pulls}7`;
export const gather = [cli, "review-pr", url];
export const noRun = [...gather, "--no-run"];
export const text = (path: string) => readFileSync(path, "utf8");
export const size = (path: string) => statSync(path, { throwIfNoEntry: false })?.size ?? 0;
// A lock is a link to a PID, normally dangling.
export function absent(...paths: string[]) {
  for (const path of paths) expect(lstatSync(path, { throwIfNoEntry: false }), path).toBeUndefined();
}

export function fixture(ctx: TestContext, app: "up" | "down" = "down") {
  const shell = isolate();
  shell.need(ctx, "git", "jq");
  shell.needCompiled(ctx);
  const { dir, home, env, stub, run } = shell;
  const work = `${dir}/work/widgets`;
  const log = `${dir}/log`;
  const fix = `${dir}/fix`;
  const stack = `${env.XDG_STATE_HOME}/bercail/reviews/github.com/acme/widgets/stack-7`;
  const lock = `${stack}/context.lock`;
  const file = `${stack}/stack.json`;
  Object.assign(env, {
    GIT_ALLOW_PROTOCOL: "file",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
    WORK: work,
    REMOTE: `${dir}/remotes/acme/widgets.git`,
    LOG: log,
    FIX: fix,
    BERCAIL_DESK_AGENT: `${ROOT}/bin/bercail-desk-agent`,
    BERCAIL_HERDR_LAYOUT: `${ROOT}/config/worktrunk/herdr-layout.sh`,
    HERDR_APP_BIN: `${dir}/bin/herdr-app`,
    HC_BIN: `${dir}/bin/hc`,
    HERDR_APP_CONFIG_DIR: `${home}/.config/herdr-app`,
    HERDR_STATE: `${dir}/herdr.json`,
    FAKE_HERDR_UP: app === "up" ? "1" : "",
  });
  function ok(...args: string[]) {
    const { status, output } = run(args);
    expect(status, output).toBe(0);
    // As in shell command substitution, keep spaces in Git config values.
    return output.replace(/\n+$/, "");
  }
  const sha = ok(
    "bash",
    "-ec",
    `profile="$HOME/.local/share/bercail/pi"
    mod="$HERDR_APP_CONFIG_DIR/mods/bercail-review"
    mkdir -p "$FIX" "$LOG" "$profile/extensions" "$mod"
    : >"$mod/main.js"
    : >"$profile/extensions/review.ts"
    jq -n --arg d "$profile" '["pi","--model","fake/model","-e","\\($d)/extensions/review.ts","--tools","read,grep,find,ls"]' >"$profile/review.json"
    git init -q --bare -b main "$REMOTE"
    git init -q -b main seed
    cd seed
    echo base >README && git add README && git commit -qm base
    git push -q "$REMOTE" main
    git switch -qc retry
    mkdir lib && echo 'retry() { :; }' >lib/retry.sh
    ln -s /etc/hostname lib/host-link
    git add lib && git commit -qm retry -m 'Use a retry helper to isolate upload retries.'
    git push -q "$REMOTE" HEAD:refs/pull/7/head
    git clone -q "$REMOTE" "$WORK"
    mkdir "$WORK/.pi" && echo '{"defaultProvider":"author"}' >"$WORK/.pi/settings.json"
    if [[ -n $FAKE_HERDR_UP ]]; then
      jq -n --arg f "$WORK" '{spaces:[{id:"s0",name:"Main_Widgets",folder:$f,tabs:[]}]}' >"$HERDR_STATE"
    fi
    git rev-parse retry`,
  );
  function pr(title: string, body: string, closing: object[], number = 7, headRefOid = sha) {
    writeFileSync(
      `${fix}/pr-${number}.json`,
      JSON.stringify(
        {
          number,
          title,
          body,
          url: `${pulls}${number}`,
          author: { login: "dana" },
          isDraft: false,
          baseRefName: "main",
          headRefName: "retry",
          headRefOid,
          closingIssuesReferences: closing,
          files: [
            { path: "lib/retry.sh", additions: 1, deletions: 0, changeType: "ADDED" },
            { path: "package-lock.json", additions: 40, deletions: 2, changeType: "MODIFIED" },
          ],
          statusCheckRollup: [
            {
              __typename: "CheckRun",
              name: "lint",
              workflowName: "CI",
              conclusion: "FAILURE",
              status: "COMPLETED",
              detailsUrl: "https://ci/lint",
            },
          ],
        },
        null,
        2,
      ) + "\n",
    );
  }
  function docsPr() {
    const head = ok(
      "bash",
      "-ec",
      `cd seed
      git switch -q main && git switch -qc docs && echo more >>README && git commit -qam docs
      git push -q "$REMOTE" HEAD:refs/pull/8/head
      git rev-parse docs`,
    );
    pr("Docs", "", [], 8, head);
    writeFileSync(`${fix}/pr-8.diff`, "diff --git a/README b/README\n+more\n");
    return head;
  }
  const issue = { number: 12, url: "https://github.com/acme/widgets/issues/12" };
  pr("Retry flaky uploads", "Adds a retry helper so uploads stop failing.\n\nCloses #12.", [issue]);
  writeFileSync(`${fix}/pr-7.diff`, "diff --git a/lib/retry.sh b/lib/retry.sh\n+retry() { :; }\n");
  writeFileSync(
    `${fix}/checks.json`,
    `[{"name":"test","bucket":"pass","state":"SUCCESS","workflow":"CI","link":"https://ci/test"},
 {"name":"e2e","bucket":"pending","state":"IN_PROGRESS","workflow":"CI","link":"https://ci/e2e"},
 {"name":"lint","bucket":"fail","state":"FAILURE","workflow":"CI","link":"https://ci/lint"}]
`,
  );
  writeFileSync(
    `${fix}/issue-12.json`,
    JSON.stringify(
      {
        number: 12,
        title: "Uploads fail on flaky networks",
        body: "Retry with backoff, and log each retry.",
        url: issue.url,
      },
      null,
      2,
    ) + "\n",
  );
  stub(
    "gh",
    `echo "$*" >>"$LOG/gh"
    case "$1 $2" in
      "pr view") cat "$FIX/pr-$3.json" ;;
      "pr diff") cat "$FIX/pr-$3.diff" ;;
      "pr checks")
        if [ -n "$FAKE_GH_HOLD" ]; then
          : >"$LOG/gh.held"
          while [ -d "$LOG" ] && [ ! -f "$LOG/gh.release" ]; do sleep .05; done
        fi
        if [ -n "$FAKE_NO_CHECKS" ]; then echo "no checks reported" >&2; exit 1; fi
        if [ -n "$STOP_READER" ] && [ "$(readlink "$STOP_READER")" = "$PPID" ]; then kill -HUP "$PPID"; fi
        cat "$FIX/checks.json"; exit 8 ;;
      "issue view") cat "$FIX/issue-12.json" ;;
      "repo clone")
        case " $* " in
          *" --bare "*) git clone -q --bare "$REMOTE" "$4" ;;
          *) git clone -q "$REMOTE" "$4" ;;
        esac ;;
      "repo view") echo '{"defaultBranchRef":{"name":"main"}}' ;;
      "api --hostname") echo '[]' ;;
      "pr list")
        while [ "$#" -gt 1 ]; do
          case "$1" in
            --head|--base) list="$FIX/list-\${1#--}-$2.json"; break ;;
          esac
          shift
        done
        if [ -f "$list" ]; then cat "$list"; else echo '[]'; fi ;;
      *) echo "fake gh: $*" >&2; exit 2 ;;
    esac`,
  );
  stub(
    "herdr-app",
    `echo "$*" >>"$LOG/herdr"
    [ -n "$FAKE_HERDR_UP" ] || exit 1
    st="$HERDR_STATE"
    case "$1 $2" in
      "status ") echo '{"space":"s0"}' ;;
      "ls ")
        if [ -n "$HOLD_LIST" ]; then
          touch "$LOG/listing"
          left=600
          while [ -d "$LOG" ] && [ ! -f "$LOG/release" ] && [ "$left" -gt 0 ]; do
            sleep .05
            left=$((left - 1))
          done
        fi
        [ -z "$FAKE_HERDR_LS_FAIL" ] || exit 1
        cat "$st" ;;
      "do space.close")
        jq --arg id "$4" '.spaces |= map(select(.id != $id))' "$st" >"$st.tmp" && mv "$st.tmp" "$st" ;;
      "do space.new")
        if [ -n "$BERCAIL_TEST_INT_GROUP" ]; then kill -INT "-$BERCAIL_TEST_INT_GROUP"; fi
        if [ "$STOP" = owner ]; then kill -TERM "$(readlink "$LOCK")"; fi
        jq --arg n "$4" --arg f "$6" '.spaces += [{id:"s1",name:$n,folder:$f,tabs:[{name:"Shell",terminals:[{terminal:"t-sh"}]}]}]' "$st" >"$st.tmp" && mv "$st.tmp" "$st"
        echo '{"space":"s1"}' ;;
      "do tab.new")
        id="tb$(jq '[.spaces[].tabs[]?] | length' "$st")"
        jq --argjson tab "$3" --arg id "$id" '
          (.spaces[] | select(.id==$tab.space) | .tabs) += [{id:$id,name:$tab.name,
            terminals:(if $tab.argv then [{terminal:("t-" + $id)}] else [] end)}]' "$st" >"$st.tmp" && mv "$st.tmp" "$st"
        if printf '%s\\n' "$3" | jq -e '.mod' >/dev/null; then
          printf '%s\\n' "$3" >>"$LOG/stack.mod"
        else
          printf '%s\\n' "$3" >"$LOG/stack.argv"
        fi
        if printf '%s\\n' "$3" | jq -e '.argv[:2] == ["tuicr","pr"]' >/dev/null; then
          printf '%s\\n' "$3" | jq -r '.argv[2]' >"$LOG/tuicr.active"
        fi
        printf '%s\\n' "$3" | jq -c --arg tab "$id" '{space,tab:$tab}' ;;
      "do tab.close")
        if jq -e --arg id "$4" 'any(.spaces[].tabs[]; .id==$id and (.name | startswith("Review")))' "$st" >/dev/null; then
          rm -f "$LOG/tuicr.active"
        fi
        jq --arg id "$4" '.spaces[].tabs |= map(select(.id != $id))' "$st" >"$st.tmp" && mv "$st.tmp" "$st" ;;
    esac`,
  );
  for (const tool of ["tuicr", "mise"]) stub(tool, `echo "$*" >>"$LOG/${tool}"; exit 1`);
  stub(
    "hc",
    `echo "$*" >>"$LOG/hc"
    [ "$1" = ls ] || exit 1
    echo '{"terminals":[]}'`,
  );
  stub("pi", 'echo "$*" >>"$LOG/pi.runs"; exit 1');
  stub("setsid", 'echo "$*" >>"$LOG/spawned"; exit 1');

  function bash(name: string, body: string) {
    writeFileSync(`${dir}/bin/${name}`, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  }
  function wrap(tool: string, body: string) {
    const key = `REAL_${tool.toUpperCase()}`;
    env[key] = ok("bash", "-c", `type -P ${tool}`);
    bash(tool, `${body}\nexec "$${key}" "$@"`);
  }
  // Bash run reports 128 + signal; direct callers can distinguish a signal from an ordinary exit 130.
  function invoke([program, ...args] = noRun, cwd = work) {
    const out = spawnSync(program!, args, { cwd, env, encoding: "utf8", timeout: 90_000 });
    if (out.error) throw out.error;
    const { status, signal, stdout, stderr } = out;
    const code = signal ? 128 + os.signals[signal] : status;
    return { status, signal, code, stdout, stderr, output: stdout + stderr };
  }
  function saved() {
    const { status, output } = invoke();
    expect(status, output).toBe(0);
    return `${stack}/pr-7/${sha}`;
  }
  return { ...shell, work, log, fix, stack, file, lock, sha, ok, pr, docsPr, bash, wrap, invoke, saved };
}

export function launcher(ctx: TestContext, app: "up" | "down" = "down") {
  const f = fixture(ctx, app);
  f.need(ctx, "timeout");
  const { bash, log } = f;

  // Save the source before gathering, with another worktree that must not move.
  function stackSource() {
    const { dir, fix, ok, stack, work } = f;
    const git = (...args: string[]) => ok("git", "-C", work, ...args);
    const other = `${work}.other`;
    const source = () => ({
      head: git("rev-parse", "HEAD"),
      branch: git("branch", "--show-current"),
      status: git("status", "--porcelain"),
      config: git("config", "--local", "--null", "--list").split("\0").sort(),
    });
    const before = source();
    writeFileSync(`${work}/.git/FETCH_HEAD`, "sentinel\n");
    git("worktree", "add", "--detach", "-q", other, "HEAD");
    const otherHead = () => ok("git", "-C", other, "rev-parse", "HEAD");
    const otherSha = otherHead();
    function untouched() {
      expect(source()).toEqual(before);
      expect(otherHead()).toBe(otherSha);
      expect(text(`${work}/.git/FETCH_HEAD`)).toBe("sentinel\n");
    }

    // Pull heads #21 <- #22 <- #23. Only the middle PR is thin.
    function threePrs() {
      const seed = `${dir}/seed`;
      const commit = (...args: string[]) => ok("git", "-C", seed, ...args);
      commit("switch", "-q", "main");
      mkdirSync(`${seed}/lib`, { recursive: true });
      function push(number: number, title: string, body: string, baseRefName: string, headRefName: string) {
        const baseRefOid = commit("rev-parse", "HEAD");
        commit("switch", "-qc", headRefName);
        const path = `lib/${headRefName}.sh`;
        writeFileSync(`${seed}/${path}`, `${headRefName.toUpperCase()}ONLY\n`);
        if (number === 22) symlinkSync("/etc/hostname", `${seed}/lib/s2-link`);
        if (number === 23) writeFileSync(`${seed}/package-lock.json`, "{}\n");
        commit("add", ".");
        commit("commit", "-qm", headRefName);
        const headRefOid = commit("rev-parse", "HEAD");
        commit("push", "-q", f.env.REMOTE!, `HEAD:refs/pull/${number}/head`);
        const listed = { number, baseRefName, headRefName, url: `${pulls}${number}` };
        writeJson(`${fix}/pr-${number}.json`, {
          ...listed,
          title,
          body,
          author: { login: "dana" },
          isDraft: false,
          headRefOid,
          baseRefOid,
          closingIssuesReferences: number === 21 ? json(`${fix}/pr-7.json`).closingIssuesReferences : [],
          files: [{ path, additions: 1, deletions: 0, changeType: "ADDED" }],
          statusCheckRollup: [],
        });
        if (number !== 23) writeJson(`${fix}/list-head-${headRefName}.json`, [listed]);
        if (number !== 21) writeJson(`${fix}/list-base-${baseRefName}.json`, [listed]);
        return headRefOid;
      }
      const sha21 = push(21, "Stack one", "Adds the first slice.", "main", "s1");
      const sha22 = push(22, "Stack two", "", "s1", "s2");
      const sha23 = push(23, "Stack three", "Adds the third slice for ENG-23.", "s2", "s3");
      return { stack: stack.replace(/stack-7$/, "stack-21"), sib: `${work}.review-21`, sha21, sha22, sha23 };
    }
    return { other, srcHead: before.head, untouched, threePrs };
  }

  // Wait for the actual children, but never send a signal to a PID saved by a previous command.
  async function waitForExit(file: string) {
    if (!size(file)) return;
    await vi.waitFor(
      () => {
        const pids = text(file);
        for (const pid of pids.trim().split("\n").map(Number))
          expect(() => process.kill(pid, 0), `pid ${pid}`).toThrowError(expect.objectContaining({ code: "ESRCH" }));
        // A pass can register a summary just before it exits.
        expect(text(file)).toBe(pids);
      },
      { timeout: 35_000 },
    );
    writeFileSync(file, "");
  }
  async function settle() {
    await waitForExit(`${log}/spawned`);
    absent(`${log}/pass.failed`);
  }
  onTestFinished(async () => {
    try {
      await settle();
    } finally {
      rmSync(`${log}/desk.json`, { force: true });
      await waitForExit(`${log}/desks`);
    }
  });
  if (app === "up") {
    bash(
      "hc",
      `echo "$*" >>"$LOG/hc"
      desk="$LOG/desk.json"
      case "$1" in
        ls) if [[ -f $desk ]]; then jq '{terminals:[{address:.address,state:"live"}]}' "$desk"; else echo '{"terminals":[]}'; fi ;;
        get) cat "$desk" ;;
        run)
          shift
          while [[ $# -gt 0 ]]; do
            case "$1" in
              --parent|--name) shift 2 ;;
              --cwd) cwd="$2"; shift 2 ;;
              --label)
                case "$2" in
                  bercail.space=*) space="\${2#*=}" ;;
                  bercail.review.session=*) session="\${2#*=}" ;;
                esac
                shift 2 ;;
              --*) shift ;;
              *) break ;;
            esac
          done
          jq -n --arg space "$space" --arg session "$session" '{address:"t-desk",state:"live",status:{state:"idle"},labels:{"bercail.role":"agent","bercail.space":$space,"bercail.review.session":$session}}' >"$desk"
          cd "$cwd" || exit 1
          "$@" </dev/null >>"$LOG/desk.log" 2>&1 &
          echo "$!" >>"$LOG/desks" ;;
        kill|rm) rm -f "$desk" ;;
      esac`,
    );
  }
  // The pass can stall before it even creates its lock. Let its parent stop and reap it.
  bash(
    "setsid",
    `[[ $1 == -f ]] && shift
    (timeout -k 2 30 "$@" || echo "$?" >"$LOG/pass.failed") &
    echo "$!" >>"$LOG/spawned"`,
  );

  function respond(message: string) {
    const events = [session("ses_fake"), end("Read intent.md and diff.patch."), end(message)];
    writeFileSync(`${f.fix}/pass.jsonl`, events.join("\n") + "\n");
    bash(
      "pi",
      `[[ " $* " == *" -p "* ]] || exit 1
      printf '%s\\n' "$PWD" >"$LOG/pi.pwd"
      printf '%s\\n' "$@" >"$LOG/pi.argv"
      printf '%s\\n' "\${*: -1}" >>"$LOG/pi.runs"
      head -1 "$FIX/pass.jsonl"
      if [[ -n $FAKE_HOLD ]]; then
        trap 'exit 143' TERM
        echo "$BASHPID" >>"$LOG/pi.child"
        while [[ -d $LOG && ! -f $LOG/pi.release ]]; do sleep .05; done
      fi
      case $FAKE_PI in
        noblock) echo '${end("I looked at it and it seems fine.")}' ;;
        crash) echo 'provider error' >&2; exit 3 ;;
        large_error) jq -nr '"x" * 180000' >&2; exit 3 ;;
        provider) echo '{"type":"message_end","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":"429 rate limited"}}' ;;
        blocked) printf '%s\\n' '${end('```json\n{"blocked": "diff.patch is empty"}\n```')}' ;;
        long)
          for ((i = 0; i < 3000; i++)); do echo '{"type":"tool_execution_start","toolName":"read"}'; done
          tail -1 "$FIX/pass.jsonl" ;;
        *) tail -n +2 "$FIX/pass.jsonl" ;;
      esac`,
    );
  }
  return { ...f, stackSource, settle, respond };
}

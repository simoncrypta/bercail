// The dependency tracker (.github/scripts/deps-track.sh), run on a copy in a temp
// repo with its own lib/deps.json. Stand-in gh and curl serve the recorded
// responses in tests/fixtures/deps/, laid out by URL, and log each call; a
// stand-in date fixes the clock. A git: source clones a local upstream made in
// the test. No network.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext, vi } from "vite-plus/test";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture(ctx: TestContext) {
  const { dir, env, need, source } = shellChild();
  env.BATS_TEST_TMPDIR = dir;
  need(ctx, "jq");
  const shell = await source(`{
    setup() {
      FIX="$ROOT/tests/fixtures/deps" STATE="$BATS_TEST_TMPDIR/state" REPO="$BATS_TEST_TMPDIR/repo"
      local bin="$BATS_TEST_TMPDIR/bin" real_date
      real_date="$(command -v date)"
      mkdir -p "$STATE" "$REPO/.github/scripts" "$REPO/lib" "$bin"
      cp "$ROOT/.github/scripts/deps-track.sh" "$REPO/.github/scripts/"
      printf '[]\\n' >"$STATE/issues.json"
      printf '[]\\n' >"$STATE/runs.json"
      # gh: a release or commit from the fixtures, the open issues and deps.yml's
      # runs from $STATE. The writes only log, but an issue's labels must have been
      # created first, as on GitHub.
      cat >"$bin/gh" <<'EOF'
#!/usr/bin/env bash
jq -cn '$ARGS.positional' --args -- "$@" >>"$STATE/gh.jsonl"
case "$1 $2" in
  "api "*)
    [[ -f "$FIX/api.github.com/$2" ]] || { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
    cat "$FIX/api.github.com/$2" ;;
  "issue list") cat "$STATE/issues.json" ;;
  "label create") echo "$3" >>"$STATE/labels" ;;
  "issue create")
    while (($#)); do
      [[ "$1" != --label ]] || grep -qxF -- "$2" "$STATE/labels" 2>/dev/null \\
        || { echo "could not add label: '$2' not found" >&2; exit 1; }
      shift
    done
    echo https://github.test/o/r/issues/100 ;;
  "run list")
    [[ ! -e "$STATE/runs-fail" ]] || { echo 'HTTP 403: Resource not accessible by integration' >&2; exit 1; }
    cat "$STATE/runs.json" ;;
esac
EOF
      # curl: the fixture at the URL's path, index.html for a folder, and its
      # .headers file for -D.
      cat >"$bin/curl" <<'EOF'
#!/usr/bin/env bash
jq -cn '$ARGS.positional' --args -- "$@" >>"$STATE/curl.jsonl"
url="" headers=""
while (($#)); do
  case "$1" in
    -D) headers="$2"; shift ;;
    https://*) url="\${1#https://}" ;;
  esac
  shift
done
[[ "$url" != */ ]] || url+=index.html
[[ -f "$FIX/$url" ]] || { echo 'curl: (22) The requested URL returned error: 404' >&2; exit 22; }
[[ -z "$headers" ]] || cp "$FIX/$url.headers" "$headers"
cat "$FIX/$url"
EOF
      cat >"$bin/date" <<EOF
#!/usr/bin/env bash
[[ "\\$*" != +%s ]] || { echo "\\$DEPS_TEST_NOW"; exit; }
exec "$real_date" "\\$@"
EOF
      chmod +x "$bin/gh" "$bin/curl" "$bin/date"
      DEPS_TEST_NOW="$(date -u -d 2026-11-14T12:00:00Z +%s)"
      export PATH="$bin:$PATH" FIX STATE DEPS_TEST_NOW DEPS_GIT_BASE="file://$BATS_TEST_TMPDIR/upstream"
    }
    setup

    fail() {
      printf 'FAIL: %s\\n' "$*" >&2
      return 1
    }

    # git:owner/plugins, served over file:// with filters on, as GitHub serves it: a
    # statechart skill, its tests, a license, and a README bercail does not copy.
    # Sets PLUGINS and BASE, its first commit.
    upstream() {
      PLUGINS="$BATS_TEST_TMPDIR/upstream/owner/plugins"
      git init -q -b main "$PLUGINS"
      git -C "$PLUGINS" config uploadpack.allowFilter true
      BASE="$(commit base pstack/skills/statechart/SKILL.md pstack/skills/statechart/scripts/run.ts \\
        pstack/skills/statechart/scripts/test/run.test.ts pstack/LICENSE README.md)"
    }

    # A commit to the upstream, with subject $1, that changes each file after it. Prints its sha.
    commit() {
      local subject="$1" file
      shift
      for file in "$@"; do
        mkdir -p "$(dirname "$PLUGINS/$file")"
        printf '%s\\n' "$subject" >>"$PLUGINS/$file"
      done
      git -C "$PLUGINS" add -A
      git -C "$PLUGINS" -c user.name=test -c user.email=test@example.com commit -qm "$subject"
      git -C "$PLUGINS" rev-parse HEAD
    }

    # The statechart entry as lib/deps.json has it, at known $1, on git:owner/plugins.
    vendored() {
      entry pstack-statechart git:owner/plugins "$1" '["skills/statechart/UPSTREAM.md"]' \\
        | jq -c '.paths = ["pstack/skills/statechart", ":!pstack/skills/statechart/scripts/test", "pstack/LICENSE"]'
    }

    # A manifest entry: name, source, known, then pinned_in as a JSON array.
    entry() {
      jq -cn --arg name "$1" --arg source "$2" --arg known "$3" --argjson pinned "\${4:-[]}" \\
        '{name: $name, source: $source, min: null, why: null, known: $known, pinned_in: $pinned, notes: null}'
    }

    manifest() {
      printf '%s\\n' "$@" | jq -s . >"$REPO/lib/deps.json"
    }

    # An open issue with label deps and each label from $3 on.
    open_issue() {
      jq --argjson n "$1" --arg title "$2" \\
        '. + [{number: $n, title: $title, labels: ([{name: "deps"}] + ($ARGS.positional | map({name: .})))}]' \\
        "$STATE/issues.json" --args -- "\${@:3}" >"$STATE/issues.next"
      mv "$STATE/issues.next" "$STATE/issues.json"
    }

    # Runs the tracker as deps.yml does. Sets out and rc.
    track() {
      if out="$(GITHUB_STEP_SUMMARY="$STATE/summary.md" GITHUB_RUN_ID=42 GITHUB_SERVER_URL=https://github.test \\
        GITHUB_REPOSITORY=o/r bash "$REPO/.github/scripts/deps-track.sh" "$@" 2>&1)"; then rc=0; else rc=$?; fi
    }

    # The gh calls whose first two words are $1, one JSON argv a line.
    gh_calls() {
      [[ -f "$STATE/gh.jsonl" ]] || return 0
      jq -c --arg cmd "$1" 'select(.[0:2] | join(" ") == $cmd)' "$STATE/gh.jsonl"
    }

    # The value after flag $2 in the argv $1.
    arg() {
      jq -r --arg flag "$2" '. as $a | [range(length) | select($a[.] == $flag) | $a[. + 1]] | join(" ")' <<<"$1"
    }

    # No issue was opened, edited, commented on or closed.
    assert_no_writes() {
      local cmd
      for cmd in "issue create" "issue edit" "issue comment" "issue close"; do
        [[ -z "$(gh_calls "$cmd")" ]] || fail "$1: gh $cmd ran: $(gh_calls "$cmd")"
      done
    }

    # lib/deps.json's own entry for TOOL, with known set to KNOWN.
    real_entry() {
      jq -c --arg name "$1" --arg known "$2" '.[] | select(.name == $name) | .known = $known' "$ROOT/lib/deps.json"
    }

    # An Apache index of ftp.gnu.org/gnu/bash/ linking each name, in a fixture root
    # of the test's own that FIX then points at.
    gnu_listing() {
      FIX="$BATS_TEST_TMPDIR/fix"
      local name
      mkdir -p "$FIX/ftp.gnu.org/gnu/bash"
      {
        printf '<html>\\n <body>\\n  <table>\\n'
        for name; do printf '<tr><td><a href="%s">%s</a></td></tr>\\n' "$name" "$name"; done
        printf '</table>\\n</body></html>\\n'
      } >"$FIX/ftp.gnu.org/gnu/bash/index.html"
    }
  }`);
  const diagnostics = () => readFileSync(join(dir, "diagnostics"), "utf8");
  // A bare line, in the case shell under its errexit, as Bats ran it.
  async function direct(body: string) {
    try {
      await shell.direct(body);
    } catch (error) {
      throw new Error(`${String(error)}\n${diagnostics()}`);
    }
  }
  async function check(body: string) {
    expect(await shell.predicate(body), diagnostics()).toBe(true);
  }
  return { direct, check, assignOut: shell.assignOut };
}

it("a release newer than known opens one issue, labelled deps and deps:<tool>", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`manifest "$(entry tuicr github:agavra/tuicr 0.27.0)"
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct(String.raw`declare create
    create="$(gh_calls "issue create")"`);
  await check('[[ "$(wc -l <<<"$create")" -eq 1 ]] || fail "one issue: $create"');
  await check('[[ "$(arg "$create" --title)" == "deps: tuicr 0.28.0" ]] || fail "title: $create"');
  await check('[[ "$(arg "$create" --label)" == "deps deps:tuicr" ]] || fail "labels: $create"');
  await check(
    '[[ "$(arg "$create" --body)" == *"0.27.0 → **0.28.0**, released 2026-10-26."* ]] || fail "delta: $create"',
  );
  await check(
    '[[ "$(arg "$create" --body)" == *"https://github.com/agavra/tuicr/releases/tag/v0.28.0"* ]] || fail "notes link: $create"',
  );
  await check(
    String.raw`[[ -n "$(gh_calls "label create" | grep -F '"deps:tuicr"')" ]] || fail "deps:tuicr is created on first use: $(gh_calls "label create")"`,
  );
});

it("a tool at its known version opens nothing", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`manifest "$(entry tuicr github:agavra/tuicr 0.28.0)"
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct('assert_no_writes "up to date"');
  await check('[[ "$out" == *"tuicr: up to date"* ]] || fail "$out"');
});

it("a newer release moves the open issue on instead of opening a second", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`manifest "$(entry tuicr github:agavra/tuicr 0.26.0)"
    open_issue 7 "deps: tuicr 0.27.0" deps:tuicr
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await check('[[ -z "$(gh_calls "issue create")" ]] || fail "a second issue: $(gh_calls "issue create")"');
  await direct(String.raw`declare edit comment
    edit="$(gh_calls "issue edit")" comment="$(gh_calls "issue comment")"`);
  await check(
    String.raw`[[ "$(jq -r '.[2]' <<<"$edit")" == 7 && "$(arg "$edit" --title)" == "deps: tuicr 0.28.0" ]] || fail "retitled: $edit"`,
  );
  await check('[[ "$(arg "$edit" --body)" == *"0.26.0 → **0.28.0**"* ]] || fail "body: $edit"');
  await check(String.raw`[[ "$(jq -r '.[2]' <<<"$comment")" == 7 && "$(arg "$comment" --body)" == "0.27.0 is superseded by 0.28.0: "* ]] \
      || fail "comment: $comment"`);
});

it("known catching up closes the tool's issue", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`manifest "$(entry tuicr github:agavra/tuicr 0.28.0)"
    open_issue 7 "deps: tuicr 0.28.0" deps:tuicr
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct(String.raw`declare close
    close="$(gh_calls "issue close")"`);
  await check(String.raw`[[ "$(jq -r '.[2]' <<<"$close")" == 7 ]] || fail "closed #7: $close"`);
  await check('[[ "$(arg "$close" --comment)" == "lib/deps.json knows tuicr 0.28.0 now." ]] || fail "comment: $close"');
  await check(
    '[[ -z "$(gh_calls "issue create")$(gh_calls "issue edit")" ]] || fail "only a close: $(cat "$STATE/gh.jsonl")"',
  );
});

it("a release out a minute ago opens its issue on the first run that sees it", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`manifest "$(entry tuicr github:agavra/tuicr 0.27.0)"
    # tuicr 0.28.0 came out 2026-10-26T08:14:24Z.
    DEPS_TEST_NOW="$(date -u -d '2026-10-26T08:15:24Z' +%s)" track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await check('[[ "$(arg "$(gh_calls "issue create")" --title)" == "deps: tuicr 0.28.0" ]] || fail "$out"');
  await check('[[ "$out" == *"tuicr: opened an issue"* ]] || fail "$out"');
});

it("a prerelease opens nothing", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`# Node's newest 27 is v27.0.0-alpha.0.1.0.
    manifest "$(entry node node:27 26.13.1)"
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct('assert_no_writes "prerelease"');
  await check('[[ "$out" == *"node: prerelease, ignored"* ]] || fail "$out"');
});

it("a failed lookup opens the tracker issue, still checks the rest, and exits 1", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`# tuicr is up to date, so no tool issue creates the deps label first.
    manifest "$(entry gone npm:no-such-package 1.0.0)" "$(entry tuicr github:agavra/tuicr 0.28.0)"
    track check`);
  await check('[[ "$rc" -eq 1 ]] || fail "rc $rc: $out"');
  await direct(String.raw`declare tracker
    tracker="$(gh_calls "issue create" | jq -c 'select(index("deps: tracker failing"))')"`);
  await check('[[ -n "$tracker" ]] || fail "no tracker issue: $(gh_calls "issue create")"');
  await check('[[ "$(arg "$tracker" --label)" == "deps deps:tracker" ]] || fail "labels: $tracker"');
  await check(String.raw`[[ "$(arg "$tracker" --body)" == *"- gone: npm:no-such-package: curl: (22) The requested URL returned error: 404"* ]] \
      || fail "names the source and its error: $tracker"`);
  await check(
    '[[ "$(arg "$tracker" --body)" == *"https://github.test/o/r/actions/runs/42"* ]] || fail "links the run: $tracker"',
  );
  await check('[[ "$out" == *"tuicr: up to date"* ]] || fail "tuicr was not checked: $out"');
  await check(String.raw`grep -qF '| gone | 1.0.0 |  | **failed:** npm:no-such-package: curl: (22)' "$STATE/summary.md" \
      || fail "the run summary lists the failure: $out"`);
});

it("a failure while the tracker issue is open updates it instead of opening another", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`manifest "$(entry gone npm:no-such-package 1.0.0)"
    open_issue 9 "deps: tracker failing" deps:tracker
    track check`);
  await check('[[ "$rc" -eq 1 ]] || fail "rc $rc: $out"');
  await check('[[ -z "$(gh_calls "issue create")" ]] || fail "a second tracker issue: $(gh_calls "issue create")"');
  await check(
    String.raw`[[ "$(gh_calls "issue edit" | jq -r '.[2]')" == 9 ]] || fail "updated #9: $(gh_calls "issue edit")"`,
  );
});

it("a clean run closes the tracker issue", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`manifest "$(entry tuicr github:agavra/tuicr 0.28.0)"
    open_issue 9 "deps: tracker failing" deps:tracker
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct(String.raw`declare close
    close="$(gh_calls "issue close")"`);
  await check(String.raw`[[ "$(jq -r '.[2]' <<<"$close")" == 9 ]] || fail "closed #9: $close"`);
  await check(
    '[[ "$(arg "$close" --comment)" == "Every lookup worked in https://github.test/o/r/actions/runs/42." ]] || fail "comment: $close"',
  );
});

it("the Workers compatibility date is the one the site's locked workerd supports, read with no network", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`mkdir "$REPO/site"
    printf '{"packages": {"node_modules/workerd": {"version": "1.20261118.1"}}}\n' >"$REPO/site/package-lock.json"
    manifest "$(real_entry workers-compatibility-date 2026-07-01)"
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await check(
    '[[ ! -e "$STATE/curl.jsonl" && -z "$(gh_calls "api repos")" ]] || fail "looked up: $(cat "$STATE"/*.jsonl)"',
  );
  await direct(String.raw`declare create
    create="$(gh_calls "issue create")"`);
  await check(
    '[[ "$(arg "$create" --title)" == "deps: workers-compatibility-date 2026-11-18" ]] || fail "title: $create"',
  );
  await check(String.raw`[[ "$(arg "$create" --body)" == *"2026-07-01 → **2026-11-18**"*"https://github.com/cloudflare/workerd/releases/tag/v1.20261118.1"* ]] \
      || fail "delta and link: $create"`);
});

it("a compatibility date at the locked workerd's is up to date", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`printf '{"packages": {"node_modules/workerd": {"version": "1.20261118.1"}}}\n' >"$REPO/package-lock.json"
    manifest "$(entry workers-compatibility-date workerd:package-lock.json 2026-11-18)"
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct('assert_no_writes "up to date"');
  await check('[[ "$out" == *"workers-compatibility-date: up to date"* ]] || fail "$out"');
});

it("a lockfile without workerd fails the compatibility date's row", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`printf '{"packages": {}}\n' >"$REPO/package-lock.json"
    manifest "$(entry workers-compatibility-date workerd:package-lock.json 2026-07-01)"
    track check`);
  await check('[[ "$rc" -eq 1 ]] || fail "rc $rc: $out"');
  await check(String.raw`[[ "$out" == *"workers-compatibility-date: **failed:** workerd:package-lock.json: package-lock.json locks no workerd"* ]] \
      || fail "$out"`);
});

it("an action's issue names the commit to pin it to", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`manifest "$(entry actions/checkout action:actions/checkout 7.0.0)"
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct(String.raw`declare create
    create="$(gh_calls "issue create")"`);
  await check('[[ "$(arg "$create" --title)" == "deps: actions/checkout 7.0.1" ]] || fail "title: $create"');
  await check(`[[ "$(arg "$create" --body)" == *'\`uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\`'* ]] \\
      || fail "the SHA to move to: $create"`);
});

it("an npm release comes from the registry, with its publish time", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`manifest "$(real_entry cf 0.15.0)"
    # 1.0.0 came out 2026-12-08T19:07:20Z.
    DEPS_TEST_NOW="$(date -u -d 2026-12-09T12:00:00Z +%s)" track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct(String.raw`declare create
    create="$(gh_calls "issue create")"`);
  await check('[[ "$(arg "$create" --title)" == "deps: cf 1.0.0" ]] || fail "title: $create"');
  await check(`[[ "$(arg "$create" --body)" == *"released 2026-12-08."*"https://www.npmjs.com/package/cf/v/1.0.0"*'\`site/package.json:"cf"\`'* ]] \\
      || fail "date, link and pin: $create"`);
  await check(
    String.raw`[[ "$(jq -r 'index("--max-time") as $i | .[$i + 1]' "$STATE/curl.jsonl")" == 20 ]] || fail "bounded: $(cat "$STATE/curl.jsonl")"`,
  );
});

it("a Herdr release is dated by latest.json's Last-Modified", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`manifest "$(entry herdr-app herdr:app 0.1.14)"
    # latest.json for 0.1.15 was last modified Tue, 10 Nov 2026 19:24:23 GMT.
    DEPS_TEST_NOW="$(date -u -d '2026-11-10T20:24:23Z' +%s)" track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct(String.raw`declare create
    create="$(gh_calls "issue create")"`);
  await check('[[ "$(arg "$create" --title)" == "deps: herdr-app 0.1.15" ]] || fail "title: $create"');
  await check(
    '[[ "$(arg "$create" --body)" == *"released 2026-11-10."*"> Herdr 0.1.15"* ]] || fail "date and notes: $create"',
  );
});

it("a Blood release comes from its latest.json, with its date and notes", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`manifest "$(entry bgrep blood:bgrep 0.1.6)"
    # 0.1.7 came out 2026-12-11T05:09:05Z.
    DEPS_TEST_NOW="$(date -u -d 2026-12-12T12:00:00Z +%s)" track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct(String.raw`declare create
    create="$(gh_calls "issue create")"`);
  await check('[[ "$(arg "$create" --title)" == "deps: bgrep 0.1.7" ]] || fail "title: $create"');
  await check(String.raw`[[ "$(arg "$create" --body)" == *"released 2026-12-11."*"https://blood-lang.org/changelog#bgrep"*"> - Fixed a Windows crash"* ]] \
      || fail "date, link and notes: $create"`);
});

it("GNU Bash is its newest release and official patch, dated by the patch", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`manifest "$(real_entry bash 5.3.19)"
    # bash53-020 was last modified Mon, 14 Sep 2026 18:16:33 GMT.
    DEPS_TEST_NOW="$(date -u -d 2026-09-15T12:00:00Z +%s)" track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct(String.raw`declare create
    create="$(gh_calls "issue create")"`);
  await check('[[ "$(arg "$create" --title)" == "deps: bash 5.3.20" ]] || fail "title: $create"');
  await check(
    '[[ "$(arg "$create" --body)" == *"5.3.19 → **5.3.20**, released 2026-09-14."* ]] || fail "delta: $create"',
  );
  await check(`[[ "$(arg "$create" --body)" == *"https://ftp.gnu.org/gnu/bash/bash-5.3-patches/bash53-020"*'\`packaging/build-bash.sh:version=\`'* ]] \\
      || fail "link and pin: $create"`);
});

it("a GNU Bash release with no patches yet is <release>.0, and its rc is ignored", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`gnu_listing bash-5.3.tar.gz bash-5.4-rc1.tar.gz bash-5.4.tar.gz bash-5.4.tar.gz.sig
    : >"$FIX/ftp.gnu.org/gnu/bash/bash-5.4.tar.gz"
    printf 'HTTP/1.1 200 OK\r\nLast-Modified: Mon, 07 Dec 2026 10:00:00 GMT\r\n\r\n' >"$FIX/ftp.gnu.org/gnu/bash/bash-5.4.tar.gz.headers"
    manifest "$(entry bash gnu:bash 5.3.20)"
    DEPS_TEST_NOW="$(date -u -d 2026-12-08T12:00:00Z +%s)" track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct(String.raw`declare create
    create="$(gh_calls "issue create")"`);
  await check('[[ "$(arg "$create" --title)" == "deps: bash 5.4.0" ]] || fail "title: $create"');
  await check(
    '[[ "$(arg "$create" --body)" == *"released 2026-12-07."*"https://ftp.gnu.org/gnu/bash/bash-5.4.tar.gz"* ]] || fail "date and link: $create"',
  );
});

it("a GNU snapshot tarball is ignored: the patches folder gives the level", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`gnu_listing bash-5.3.tar.gz bash-5.3.20.tar.gz bash-5.3-patches/
    declare patches="$FIX/ftp.gnu.org/gnu/bash/bash-5.3-patches"
    mkdir -p "$patches"
    printf '<a href="bash53-020">bash53-020</a>\n<a href="bash53-021">bash53-021</a>\n' >"$patches/index.html"
    : >"$patches/bash53-021"
    printf 'HTTP/1.1 200 OK\r\nLast-Modified: Mon, 07 Dec 2026 10:00:00 GMT\r\n\r\n' >"$patches/bash53-021.headers"
    manifest "$(entry bash gnu:bash 5.3.20)"
    DEPS_TEST_NOW="$(date -u -d 2026-12-08T12:00:00Z +%s)" track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await check(
    '[[ "$(arg "$(gh_calls "issue create")" --title)" == "deps: bash 5.3.21" ]] || fail "title: $(gh_calls "issue create") $out"',
  );
});

it("a GNU listing with only a release candidate fails the row", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`gnu_listing bash-5.4-rc1.tar.gz bash-5.4-rc1.tar.gz.sig
    manifest "$(entry bash gnu:bash 5.3.20)"
    track check`);
  await check('[[ "$rc" -eq 1 ]] || fail "rc $rc: $out"');
  await check(
    '[[ "$out" == *"bash: **failed:** gnu:bash: no bash-X.Y.tar.gz in https://ftp.gnu.org/gnu/bash/"* ]] || fail "$out"',
  );
});

it("a GNU patches folder that cannot be read fails the row with curl's error", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`gnu_listing bash-5.3.tar.gz bash-5.3-patches/
    manifest "$(entry bash gnu:bash 5.3.20)"
    track check`);
  await check('[[ "$rc" -eq 1 ]] || fail "rc $rc: $out"');
  await check(
    '[[ "$out" == *"bash: **failed:** gnu:bash: curl: (22) The requested URL returned error: 404"* ]] || fail "$out"',
  );
});

it("a GNU patches folder with no patch it can read fails the row instead of reading patch level 0", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`gnu_listing bash-5.4.tar.gz bash-5.4-patches/
    mkdir -p "$FIX/ftp.gnu.org/gnu/bash/bash-5.4-patches"
    printf '<a href="bash54-0001">bash54-0001</a>\n' >"$FIX/ftp.gnu.org/gnu/bash/bash-5.4-patches/index.html"
    manifest "$(entry bash gnu:bash 5.3.20)"
    track check`);
  await check('[[ "$rc" -eq 1 ]] || fail "rc $rc: $out"');
  await check(
    '[[ "$out" == *"bash: **failed:** gnu:bash: no bash54-NNN in https://ftp.gnu.org/gnu/bash/bash-5.4-patches/"* ]] || fail "$out"',
  );
  await check(
    String.raw`[[ -z "$(gh_calls "issue create" | jq -c 'select(index("deps:bash"))')" ]] || fail "opened a bash issue: $(gh_calls "issue create")"`,
  );
});

it("Node is tracked within its major", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`manifest "$(entry node node:26 26.13.0)"
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await check(
    '[[ "$(arg "$(gh_calls "issue create")" --title)" == "deps: node 26.13.1" ]] || fail "$(gh_calls "issue create")"',
  );
});

it("a git: source whose copied paths moved past known opens one vendor issue with the log, diffstat and compare link", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`upstream
    declare target create body
    target="$(commit 'run.ts reads CRLF (#12)' pstack/skills/statechart/scripts/run.ts)"
    manifest "$(vendored "$BASE")"
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct('create="$(gh_calls "issue create")"');
  await check('[[ "$(wc -l <<<"$create")" -eq 1 ]] || fail "one issue: $create"');
  await check('[[ "$(arg "$create" --title)" == "vendor: pstack-statechart $target" ]] || fail "title: $create"');
  await check('[[ "$(arg "$create" --label)" == "deps deps:pstack-statechart vendor" ]] || fail "labels: $create"');
  await direct('body="$(arg "$create" --body)"');
  await check(
    `[[ "$body" == "**pstack-statechart** \\\`\${BASE:0:12}\\\` → \\\`\${target:0:12}\\\`."* ]] || fail "delta: $body"`,
  );
  await check('[[ "$body" == *"$(git -C "$PLUGINS" log -1 --oneline "$target")"* ]] || fail "the log: $body"');
  await check('[[ "$body" == *" pstack/skills/statechart/scripts/run.ts | 1 +"* ]] || fail "the diffstat: $body"');
  await check(
    '[[ "$body" == *"https://github.com/owner/plugins/compare/$BASE...$target"* ]] || fail "compare link: $body"',
  );
  await check(
    `[[ "$body" == *'- \`skills/statechart/UPSTREAM.md\`'* && "$body" == *"set \\\`known\\\` to $target"* ]] || fail "pinned_in and the step: $body"`,
  );
  await check('[[ "$out" == *"pstack-statechart: opened an issue"* ]] || fail "$out"');
});

it("a git: source is current when the commits past known leave its paths alone", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`upstream
    declare known
    # known is past the last commit to touch the paths, and the tip is past known.
    known="$(commit docs README.md)"
    commit 'more docs' README.md >/dev/null
    manifest "$(vendored "$known")"
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct('assert_no_writes "current"');
  await check('[[ "$out" == *"pstack-statechart: up to date"* ]] || fail "$out"');
});

it("a commit that changes only upstream's tests opens no vendor issue", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`upstream
    commit 'more tests' pstack/skills/statechart/scripts/test/run.test.ts >/dev/null
    manifest "$(vendored "$BASE")"
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct('assert_no_writes "test-only"');
  await check('[[ "$out" == *"pstack-statechart: up to date"* ]] || fail "$out"');
});

it("a commit that changes only the license opens a vendor issue for it, not for a later test-only tip", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`upstream
    declare target create body
    target="$(commit 'license year' pstack/LICENSE)"
    commit 'more tests' pstack/skills/statechart/scripts/test/run.test.ts >/dev/null
    manifest "$(vendored "$BASE")"
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct('create="$(gh_calls "issue create")"');
  await check('[[ "$(arg "$create" --title)" == "vendor: pstack-statechart $target" ]] || fail "title: $create"');
  await check('[[ "$(arg "$create" --label)" == "deps deps:pstack-statechart vendor" ]] || fail "labels: $create"');
  await direct('body="$(arg "$create" --body)"');
  await check(
    '[[ "$body" == *" pstack/LICENSE | 1 +"* && "$body" == *" 1 file changed"* ]] || fail "the diffstat: $body"',
  );
  await check(
    String.raw`[[ "$body" != *"more tests"* && "$body" != *run.test.ts* ]] || fail "upstream's tests are left out: $body"`,
  );
});

it("a known that upstream's rewritten history no longer holds fails the lookup and opens no vendor issue", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`upstream
    declare gone create
    gone="$(commit 'force-pushed away' pstack/skills/statechart/SKILL.md)"
    git -C "$PLUGINS" reset -q --hard "$BASE"
    commit rewritten pstack/skills/statechart/SKILL.md >/dev/null
    manifest "$(vendored "$gone")"
    track check`);
  await check('[[ "$rc" -eq 1 ]] || fail "rc $rc: $out"');
  await direct('create="$(gh_calls "issue create")"');
  await check(
    '[[ "$(wc -l <<<"$create")" -eq 1 && "$(arg "$create" --title)" == "deps: tracker failing" ]] || fail "only the tracker issue: $create"',
  );
  await check(String.raw`[[ "$(arg "$create" --body)" == *"- pstack-statechart: git:owner/plugins: known $gone is not on its default branch: upstream rewrote its history, or known is wrong"* ]] \
      || fail "names the entry and why: $create"`);
});

it("a newer target retitles the open vendor issue and comments on it instead of opening a second", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`upstream
    declare first second edit comment body
    first="$(commit first pstack/skills/statechart/scripts/run.ts)"
    second="$(commit second pstack/skills/statechart/SKILL.md)"
    open_issue 7 "vendor: pstack-statechart $first" deps:pstack-statechart vendor
    manifest "$(vendored "$BASE")"
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await check('[[ -z "$(gh_calls "issue create")" ]] || fail "a second issue: $(gh_calls "issue create")"');
  await direct('edit="$(gh_calls "issue edit")" comment="$(gh_calls "issue comment")"');
  await check(
    String.raw`[[ "$(jq -r '.[2]' <<<"$edit")" == 7 && "$(arg "$edit" --title)" == "vendor: pstack-statechart $second" ]] || fail "retitled: $edit"`,
  );
  await direct('body="$(arg "$edit" --body)"');
  await check(String.raw`[[ "$body" == *"$(git -C "$PLUGINS" log -1 --oneline "$second")"* && "$body" == *"$(git -C "$PLUGINS" log -1 --oneline "$first")"* \
      && "$body" == *" 2 files changed"* ]] || fail "the body covers both commits: $body"`);
  await check(
    '[[ "$body" == *"https://github.com/owner/plugins/compare/$BASE...$second"* ]] || fail "compare link: $body"',
  );
  await check(String.raw`[[ "$(jq -r '.[2]' <<<"$comment")" == 7 ]] || fail "commented on #7: $comment"`);
  await check(String.raw`[[ "$(arg "$comment" --body)" == "$first is superseded by $second: https://github.com/owner/plugins/compare/$first...$second" ]] \
      || fail "comment: $comment"`);
});

it("known reaching past the vendor issue's target closes it", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`upstream
    declare target known close
    target="$(commit first pstack/skills/statechart/scripts/run.ts)"
    # The move pinned the tip, past the commit the issue names.
    known="$(commit docs README.md)"
    open_issue 7 "vendor: pstack-statechart $target" deps:pstack-statechart vendor
    manifest "$(vendored "$known")"
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct('close="$(gh_calls "issue close")"');
  await check(String.raw`[[ "$(jq -r '.[2]' <<<"$close")" == 7 ]] || fail "closed #7: $close"`);
  await check(
    '[[ "$(arg "$close" --comment)" == "lib/deps.json knows pstack-statechart $known now." ]] || fail "comment: $close"',
  );
  await check(
    '[[ -z "$(gh_calls "issue create")$(gh_calls "issue edit")$(gh_calls "issue comment")" ]] || fail "only a close: $(cat "$STATE/gh.jsonl")"',
  );
});

it("an open vendor issue whose commit is not on upstream's branch fails the lookup and stays open", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`upstream
    declare missing=0123456789abcdef0123456789abcdef01234567
    open_issue 7 "vendor: pstack-statechart $missing" deps:pstack-statechart vendor
    manifest "$(vendored "$BASE")"
    track check`);
  await check('[[ "$rc" -eq 1 ]] || fail "rc $rc: $out"');
  await check('[[ -z "$(gh_calls "issue close")" ]] || fail "closed: $(gh_calls "issue close")"');
  await check(String.raw`[[ "$(arg "$(gh_calls "issue create")" --body)" == *"- pstack-statechart: git:owner/plugins: #7's title ends in $missing, not a commit on its default branch"* ]] \
      || fail "the tracker issue says why: $(gh_calls "issue create")"`);
});

it("an open issue whose title does not end in a full commit is left alone, even when git could read it", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`upstream
    open_issue 7 "Release notes HEAD" deps:pstack-statechart
    manifest "$(vendored "$BASE")"
    track check`);
  await check('[[ "$rc" -eq 1 ]] || fail "rc $rc: $out"');
  await check(
    '[[ -z "$(gh_calls "issue close")$(gh_calls "issue edit")$(gh_calls "issue comment")" ]] || fail "wrote to #7: $(cat "$STATE/gh.jsonl")"',
  );
  await check(String.raw`[[ "$(arg "$(gh_calls "issue create")" --body)" == *"- pstack-statechart: git:owner/plugins: #7's title ends in HEAD, not a commit on its default branch"* ]] \
      || fail "the tracker issue says why: $(gh_calls "issue create")"`);
});

it("an open vendor issue already at the target is left as it is", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`upstream
    declare target
    target="$(commit first pstack/skills/statechart/scripts/run.ts)"
    open_issue 7 "vendor: pstack-statechart $target" deps:pstack-statechart vendor
    manifest "$(vendored "$BASE")"
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await direct('assert_no_writes "at the target"');
  await check('[[ "$out" == *"pstack-statechart: #7 open"* ]] || fail "$out"');
});

it("a merge onto the default branch that brings in a copied change is the target, not the side branch's commit", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`upstream
    declare merge
    git -C "$PLUGINS" checkout -q -b side
    commit 'side change' pstack/skills/statechart/scripts/run.ts >/dev/null
    git -C "$PLUGINS" checkout -q main
    commit docs README.md >/dev/null
    git -C "$PLUGINS" -c user.name=test -c user.email=test@example.com merge -q --no-ff -m 'merge side (#3)' side
    merge="$(git -C "$PLUGINS" rev-parse HEAD)"
    manifest "$(vendored "$BASE")"
    track check`);
  await check('[[ "$rc" -eq 0 ]] || fail "rc $rc: $out"');
  await check(
    '[[ "$(arg "$(gh_calls "issue create")" --title)" == "vendor: pstack-statechart $merge" ]] || fail "title: $(gh_calls "issue create")"',
  );
});

it("a pathspec git cannot read fails the lookup and the run goes on to the next entry", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`upstream
    manifest "$(vendored "$BASE" | jq -c '.paths = [":(not-a-magic)src"]')" "$(entry tuicr github:agavra/tuicr 0.28.0)"
    track check`);
  await check('[[ "$rc" -eq 1 ]] || fail "rc $rc: $out"');
  await check(String.raw`[[ "$(arg "$(gh_calls "issue create")" --body)" == *"- pstack-statechart: git:owner/plugins: "*"not-a-magic"* ]] \
      || fail "the tracker issue names git's error: $(gh_calls "issue create")"`);
  await check('[[ "$out" == *"tuicr: up to date"* ]] || fail "tuicr was not checked: $out"');
});

it("pins takes a git: entry with paths, and fails one whose known is not a full commit or paths on another source", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`manifest "$(vendored 3dbd22ff12742fb28c9700b9760baa29ed41dc13)"
    track pins`);
  await check('[[ "$rc" -eq 0 && -z "$out" ]] || fail "a full commit, rc $rc: $out"');
  await direct(String.raw`manifest "$(vendored 3dbd22f)"
    track pins`);
  await check(
    '[[ "$rc" -eq 1 && "$out" == "::error file=lib/deps.json::every entry needs"* ]] || fail "a short commit, rc $rc: $out"',
  );
  await direct(String.raw`manifest "$(entry tuicr github:agavra/tuicr 0.28.0 | jq -c '.paths = ["src"]')"
    track pins`);
  await check(
    '[[ "$rc" -eq 1 && "$out" == "::error file=lib/deps.json::every entry needs"* ]] || fail "paths on github:, rc $rc: $out"',
  );
  await direct(String.raw`manifest "$(vendored 3dbd22ff12742fb28c9700b9760baa29ed41dc13 | jq -c '.paths = false')"
    track pins`);
  await check(
    '[[ "$rc" -eq 1 && "$out" == "::error file=lib/deps.json::every entry needs"* ]] || fail "paths not a list, rc $rc: $out"',
  );
});

it("pins fails an entry with no feed", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`manifest "$(entry java none 25)"
    track pins`);
  await check('[[ "$rc" -eq 1 && "$out" == "::error file=lib/deps.json::every entry needs"* ]] || fail "rc $rc: $out"');
});

it("a pin that disagrees with known fails pins and warns in check, naming the file and line", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`mkdir -p "$REPO/.github/workflows"
    printf 'jobs:\n  lint:\n    env:\n      TUICR_VERSION: 0.27.0\n' >"$REPO/.github/workflows/ci.yml"
    manifest "$(entry tuicr github:agavra/tuicr 0.28.0 '[".github/workflows/ci.yml:TUICR_VERSION"]')"
    declare want='::warning file=.github/workflows/ci.yml,line=4::tuicr: .github/workflows/ci.yml pins 0.27.0; lib/deps.json knows 0.28.0'
    track pins`);
  await check('[[ "$rc" -eq 1 && "$out" == "$want" ]] || fail "pins, rc $rc: $out"');
  await direct("track check");
  await check('[[ "$rc" -eq 0 && "$out" == *"$want"* ]] || fail "check, rc $rc: $out"');
});

it("pins fails on a manifest entry without a field", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`manifest '{"name": "tuicr", "source": "github:agavra/tuicr", "known": "0.28.0", "pinned_in": []}'
    track pins`);
  await check('[[ "$rc" -eq 1 && "$out" == "::error file=lib/deps.json::every entry needs"* ]] || fail "rc $rc: $out"');
});

it("this tree's pins agree with lib/deps.json", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct('if out="$(bash "$ROOT/.github/scripts/deps-track.sh" pins 2>&1)"; then rc=0; else rc=$?; fi');
  await check('[[ "$rc" -eq 0 && -z "$out" ]] || fail "rc $rc: $out"');
});

it("stale warns when deps.yml last succeeded over 3 days ago", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`printf '[{"createdAt": "2026-11-10T07:17:00Z"}]\n' >"$STATE/runs.json"
    track stale`);
  await check(String.raw`[[ "$rc" -eq 0 && "$out" == "::warning::the dependency tracker (deps.yml) last succeeded 4 days ago, on 2026-11-10:"* ]] \
      || fail "rc $rc: $out"`);
  await check(
    String.raw`[[ "$(gh_calls "run list")" == '["run","list","--workflow","deps.yml","--status","success",'* ]] || fail "$(gh_calls "run list")"`,
  );
});

it("stale says nothing when deps.yml succeeded in the last 3 days", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`printf '[{"createdAt": "2026-11-12T07:17:00Z"}]\n' >"$STATE/runs.json"
    track stale`);
  await check('[[ "$rc" -eq 0 && -z "$out" ]] || fail "rc $rc: $out"');
});

it("stale warns without failing when deps.yml never succeeded", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct("track stale");
  await check(
    '[[ "$rc" -eq 0 && "$out" == "::warning::the dependency tracker (deps.yml) has never succeeded"* ]] || fail "rc $rc: $out"',
  );
});

it("stale warns without failing when gh cannot list the runs", async (ctx) => {
  const { check, direct } = await fixture(ctx);
  await direct(String.raw`: >"$STATE/runs-fail"
    track stale`);
  await check(String.raw`[[ "$rc" -eq 0 && "$out" == "::warning::could not read deps.yml's runs: HTTP 403: Resource not accessible by integration" ]] \
      || fail "rc $rc: $out"`);
});

it("doctor reads tuicr's minimum from lib/deps.json", async (ctx) => {
  const { assignOut, check, direct } = await fixture(ctx);
  await direct(String.raw`declare lib="$BATS_TEST_TMPDIR/lib" bin="$BATS_TEST_TMPDIR/tuicr-bin"
    mkdir -p "$lib" "$bin"
    cp "$ROOT/lib/deps.sh" "$lib/"
    jq 'map(if .name == "tuicr" then .min = "9.9.9" else . end)' "$ROOT/lib/deps.json" >"$lib/deps.json"
    printf '#!/bin/sh\necho "tuicr 1.0.0"\n' >"$bin/tuicr"
    chmod +x "$bin/tuicr"
    # shellcheck source=lib/detect.sh disable=SC1091
    source "$ROOT/lib/detect.sh"
    # shellcheck source=/dev/null
    source "$lib/deps.sh"
    log() { printf '%s\n' "$*"; }`);
  await assignOut('PATH="$bin:$PATH" doctor_dependencies 2>&1');
  await check(
    'grep -q "^  outdated  tuicr (.*; found 1.0.0, required >=9.9.9) (configured review)$" <<<"$out" || fail "$out"',
  );
});

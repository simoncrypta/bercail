// Policy, doctor and the desk's op shim use a dummy token. Keep captures and
// comparisons in Bash: even a failed assertion must not print the token.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, type TestContext, vi } from "vite-plus/test";
import { BATS_RUN } from "./bats_run.ts";
import { DOCTOR, shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture(ctx: TestContext) {
  const { dir, bin, env, need, source } = shellChild();
  writeFileSync(join(bin, "node"), `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`);
  need(ctx, "git", "jq");
  env.BATS_TEST_TMPDIR = dir;
  delete env.OP_SERVICE_ACCOUNT_TOKEN;
  const sys = join(dir, "sys");
  mkdirSync(sys);
  onTestFinished(() => chmodSync(sys, 0o755));
  const { direct, predicate, localOut } = await source(`{
    export GIT_CONFIG_GLOBAL="$BATS_TEST_TMPDIR/gitconfig" GIT_CONFIG_NOSYSTEM=1
    git config --global user.name test
    git config --global user.email test@example.com
    BIN="$BATS_TEST_TMPDIR/bin"
    SYS="$BATS_TEST_TMPDIR/sys"
    sys_op() {
      chmod u+w "$SYS"
      rm -f "$SYS/op"
      cat >"$SYS/op"
      if [[ -s "$SYS/op" ]]; then chmod 555 "$SYS/op"; else rm "$SYS/op"; fi
      chmod 555 "$SYS"
    }
    sys_op <<EOF
#!/usr/bin/env bash
printf '%s' "\\\${OP_SERVICE_ACCOUNT_TOKEN:-}" >"$BATS_TEST_TMPDIR/op.token"
# Only op run takes a --: what follows is its child.
for ((i = 1; i <= \\$#; i++)); do [[ "\\\${!i}" == -- ]] && exec "\\\${@:i+1}"; done
case "\\$1" in
  whoami) [[ -z "\\\${OP_SERVICE_ACCOUNT_TOKEN:-}" ]] || printf '{"user_type":"SERVICE_ACCOUNT"}\\n' ;;
esac
EOF
    export PATH="$BIN:/usr/bin:/bin"
    for tool in curl mise brew wget hc herdr-app op pi claude; do
      command -v "$tool" >/dev/null 2>&1 || continue
      printf '#!/bin/sh\\necho "%s $*" >>"$BATS_TEST_TMPDIR/blocked"\\nexit 127\\n' "$tool" >"$BIN/$tool"
      chmod +x "$BIN/$tool"
    done
    SHIM="$BATS_TEST_TMPDIR/op-shim/op"
    mkdir -p "\${SHIM%/*}"
    sed "s|^for candidate in /usr/bin/op /usr/local/bin/op /opt/homebrew/bin/op; do$|for candidate in $SYS/op; do|" "$ROOT/bstack/pi/op-shim/op" >"$SHIM"
    chmod +x "$SHIM"
    grep -q "^for candidate in $SYS/op; do$" "$SHIM"
    TOKEN="ops_dummy-$RANDOM$RANDOM"
    export BERCAIL_CONFIG="$BATS_TEST_TMPDIR/config.toml"
    REPO="$BATS_TEST_TMPDIR/work/repo"
    git_init() {
      local dir="$1"
      mkdir -p "$dir"
      git -C "$dir" init -q
      git -C "$dir" config user.email test@example.com
      git -C "$dir" config user.name test
      printf 'base\\n' >"$dir/file.txt"
      git -C "$dir" add file.txt
      git -C "$dir" commit -qm base
    }
    git_init "$REPO"
    SECRETS="$BATS_TEST_TMPDIR/secrets"
    mkdir -m 700 "$SECRETS"
    SECRET="$SECRETS/repo-agents.op"
    printf '%s\\n' "$TOKEN" >"$SECRET"
    chmod 600 "$SECRET"
    printf '[desk_secrets."%s"]\\nop_service_account = "%s"\\n' "$REPO" "$SECRET" >"$BERCAIL_CONFIG"

    secret_json() { "$ROOT/bin/bercail" policy show --json "$1" | jq -c .desk_secret; }
    problem() { "$ROOT/bin/bercail" policy show --json "$REPO" | jq -r .desk_secret.problem; }
    shim() { BERCAIL_OP_SERVICE_ACCOUNT="$SECRET" "$SHIM" "$@"; }
    capture() { ${BATS_RUN}; }
  }`);
  return { dir, env, direct, predicate, localOut };
}

it("policy show --json names the desk secret of a repo, and of its linked worktrees", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  await direct(`git -C "$REPO" worktree add -q "$BATS_TEST_TMPDIR/work/repo.feature"
    want="$(jq -cn --arg file "$SECRET" '{file: $file, problem: ""}')"`);
  expect(await predicate('[[ "$(secret_json "$REPO")" == "$want" ]]')).toBe(true);
  expect(await predicate('[[ "$(secret_json "$BATS_TEST_TMPDIR/work/repo.feature")" == "$want" ]]')).toBe(true);
  await direct('git_init "$BATS_TEST_TMPDIR/work/other"');
  expect(await predicate('[[ "$(secret_json "$BATS_TEST_TMPDIR/work/other")" == null ]]')).toBe(true);
});

it.skipIf(process.getuid?.() === 0)("compiled policy show refuses a desk secret it cannot stat", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  await direct('chmod 000 "$SECRETS"');
  const refused = await predicate(
    `[[ "$(node "$ROOT/src/main.ts" policy show --json "$REPO" | jq -r .desk_secret.problem)" == "$SECRET does not exist" ]]`,
  );
  await direct('chmod 700 "$SECRETS"');
  expect(refused).toBe(true);
});

it("a desk secret that is loose, empty, a link, in an open folder or in a repo is refused", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  await direct('chmod 640 "$SECRET"');
  expect(await predicate('[[ "$(problem)" == *"readable by others; chmod 600 it" ]]')).toBe(true);
  await direct('chmod 600 "$SECRET"\nchmod 750 "$SECRETS"');
  expect(await predicate('[[ "$(problem)" == "$SECRETS is open to others; chmod 700 it" ]]')).toBe(true);
  await direct('chmod 700 "$SECRETS"\n: >"$SECRET"');
  expect(await predicate('[[ "$(problem)" == "$SECRET is empty" ]]')).toBe(true);
  await direct('rm "$SECRET"');
  expect(await predicate('[[ "$(problem)" == "$SECRET does not exist" ]]')).toBe(true);
  await direct(String.raw`printf '%s\n' "$TOKEN" >"$SECRETS/real"
    chmod 600 "$SECRETS/real"
    ln -s "$SECRETS/real" "$SECRET"`);
  expect(await predicate('[[ "$(problem)" == "$SECRET is not a regular file" ]]')).toBe(true);
  await direct(String.raw`rm "$SECRET"
    mkdir -m 700 "$REPO/.secrets"
    printf '%s\n' "$TOKEN" >"$REPO/.secrets/t.op"
    chmod 600 "$REPO/.secrets/t.op"
    printf '[desk_secrets."%s"]\nop_service_account = "%s"\n' "$REPO" "$REPO/.secrets/t.op" >"$BERCAIL_CONFIG"`);
  expect(await predicate('[[ "$(problem)" == *"inside a git checkout"* ]]')).toBe(true);
});

it("the op shim gives the token to op's environment and nothing else", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  await direct("capture shim whoami --format json");
  expect(await predicate(`[[ "$status" -eq 0 && "$output" == '{"user_type":"SERVICE_ACCOUNT"}' ]]`)).toBe(true);
  expect(await predicate('[[ "$(cat "$BATS_TEST_TMPDIR/op.token")" == "$TOKEN" ]]')).toBe(true);
  expect(await predicate('[[ -z "${OP_SERVICE_ACCOUNT_TOKEN:-}" ]]')).toBe(true);
  await direct('capture "$SHIM" whoami');
  expect(await predicate('[[ "$status" -eq 0 && -z "$output" && ! -s "$BATS_TEST_TMPDIR/op.token" ]]')).toBe(true);
});

it("the op shim keeps the token out of an inherited shell trace", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  await direct('capture --separate-stderr env SHELLOPTS=xtrace BERCAIL_OP_SERVICE_ACCOUNT="$SECRET" "$SHIM" whoami');
  expect(await predicate('[[ $status == 0 && $(<"$BATS_TEST_TMPDIR/op.token") == "$TOKEN" ]]')).toBe(true);
  expect(await predicate('[[ "$stderr" != *"$TOKEN"* ]]')).toBe(true);
});

it("a refused desk read names the service account and target without replaying op's error", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  await direct(String.raw`sys_op <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$BATS_TEST_TMPDIR/op.argv"
[[ -n "$OP_SERVICE_ACCOUNT_TOKEN" ]] || exit 99
if [[ "$*" == 'user get --me --format json' ]]; then
  printf '{"name":"Build desk","type":"SERVICE_ACCOUNT","email":"private@example.com"}\n'
  exit 0
fi
printf '[ERROR] could not read secret: Authentication: (403) (Forbidden), %s\n' "$OP_SERVICE_ACCOUNT_TOKEN" >&2
exit 17
EOF
    capture --separate-stderr shim --format json read -n 'op://Example Vault/Test gateway/hidden-field?attr=value'`);
  expect(await predicate('[[ $status == 17 && -z "$output" && "$stderr" == *403* ]]')).toBe(true);
  expect(await predicate('[[ "$stderr" == *"service account"*"Build desk"*"Test gateway"*"Example Vault"* ]]')).toBe(
    true,
  );
  expect(
    await predicate(
      '[[ "$stderr" == *"Ask "* && "$stderr" != *"$TOKEN"* && "$stderr" != *hidden-field* && "$stderr" != *private@* ]]',
    ),
  ).toBe(true);
  expect(
    await predicate(
      `[[ "$(<"$BATS_TEST_TMPDIR/op.argv")" != *"$TOKEN"* && $(wc -l <"$BATS_TEST_TMPDIR/op.argv") == 2 ]]`,
    ),
  ).toBe(true);
});

it("a refused item get still identifies the configured account if its name is unavailable", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  await direct(String.raw`sys_op <<'EOF'
#!/usr/bin/env bash
if [[ "$1" == user ]]; then
  printf '{"name":"Incomplete"}\n'
  exit 6
elif [[ "$1" == item ]]; then
  printf '403 Forbidden: private details\n' >&2
else
  printf '[ERROR] 403 on GET /private/details\n' >&2
fi
exit 9
EOF
    capture --separate-stderr shim item get Gateway --vault=Example --fields password`);
  expect(await predicate('[[ $status == 9 && -z "$output" && "$stderr" == *403* ]]')).toBe(true);
  expect(
    await predicate(
      '[[ "$stderr" == *repo-agents.op*Example* && "$stderr" != *"private details"* && "$stderr" != *password* ]]',
    ),
  ).toBe(true);
  await direct("capture --separate-stderr shim read op://Example/Gateway/key");
  expect(await predicate('[[ $status == 9 && "$stderr" == *repo-agents.op*Gateway* && "$stderr" != *private* ]]')).toBe(
    true,
  );
});

it("a lookup reads through an inherited timeout and rejects a NUL-truncated name", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  await direct(String.raw`mkfifo "$BATS_TEST_TMPDIR/hold"
    sys_op <<'EOF'
#!/usr/bin/env bash
if [[ $1 == read ]]; then echo '403 Forbidden' >&2; exit 17; fi
if [[ $TMOUT == 1 ]]; then
  # Keep the pipe open past the shell's one-second read timeout.
  exec 9<>"$BATS_TEST_TMPDIR/hold"
  read -r -t 2 <&9
  printf '{"name":"Slow desk"}\n'
else
  printf '{"name":"Partial"}\0invalid'
fi
EOF
    TMOUT=1 capture --separate-stderr shim read op://Example/Gateway/key`);
  expect(await predicate('[[ $status == 17 && "$stderr" == *"Slow desk"* ]]')).toBe(true);
  await direct("TMOUT=0 capture --separate-stderr shim read op://Example/Gateway/key");
  expect(await predicate('[[ $status == 17 && "$stderr" == *repo-agents.op* ]]')).toBe(true);
});

it("a refusal names a vault and item with punctuation, and never a sharing link", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  await direct(String.raw`printf '#!/bin/sh\necho "unexpected status 403" >&2\nexit 1\n' | sys_op
    capture --separate-stderr shim item get "Sam's key" --vault 'Dev (staging)'`);
  expect(await predicate(`[[ "$stderr" == *"item 'Sam's key' in vault 'Dev (staging)'"* ]]`)).toBe(true);
  await direct("capture --separate-stderr shim item get 'https://share.example/s#hidden'");
  expect(await predicate('[[ $status == 1 && "$stderr" == *403* && "$stderr" != *hidden* ]]')).toBe(true);
});

it("TERM during a read stops op and ends the shim by TERM even if op exits 5", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  // op blocks on a FIFO nobody writes, so only the signal can end it.
  await direct(String.raw`mkfifo "$BATS_TEST_TMPDIR/ready" "$BATS_TEST_TMPDIR/hold"
    sys_op <<'EOF'
#!/usr/bin/env bash
trap 'exit 5' TERM
exec 9<>"$BATS_TEST_TMPDIR/hold"
echo $$ >"$BATS_TEST_TMPDIR/ready"
read -r -t 60 <&9
echo late-value
EOF
    BERCAIL_OP_SERVICE_ACCOUNT="$SECRET" "$SHIM" read op://Example/Gateway/key >"$BATS_TEST_TMPDIR/value" &
    shim_pid=$!
    read -r -t 20 op_pid <>"$BATS_TEST_TMPDIR/ready"
    kill -TERM "$shim_pid"
    status=0
    wait "$shim_pid" || status=$?`);
  expect(await predicate('[[ $status == 143 && ! -s "$BATS_TEST_TMPDIR/value" ]]')).toBe(true);
  expect(await predicate('! kill -0 "$op_pid" 2>/dev/null')).toBe(true);
});

it.for(["SIGHUP", "SIGINT", "SIGTERM"] as const)(
  "%s to the shim alone ends the account lookup before the shim dies by that signal",
  async (signal, ctx) => {
    const { dir, env, direct, predicate } = await fixture(ctx);
    await direct(String.raw`mkfifo "$BATS_TEST_TMPDIR/ready" "$BATS_TEST_TMPDIR/hold"
    sys_op <<'EOF'
#!/usr/bin/env bash
if [[ "$1" == user ]]; then
  # With stdout closed the signal can interrupt wait, not just the pipe read.
  [[ $TEST_SIGNAL != SIGTERM ]] || exec 1>&-
  trap 'touch "$BATS_TEST_TMPDIR/stopped"; exit 5' TERM
  exec 9<>"$BATS_TEST_TMPDIR/hold"
  echo $$ >"$BATS_TEST_TMPDIR/ready"
  read -r -t 10 <&9
  exit 0
fi
echo '403 Forbidden' >&2
exit 1
EOF`);
    // Bash starts background jobs with INT ignored. Spawn directly to observe the actual signal.
    const shim = spawn(join(dir, "op-shim/op"), ["read", "op://Example/Gateway/key"], {
      env: { ...env, TEST_SIGNAL: signal, BERCAIL_OP_SERVICE_ACCOUNT: join(dir, "secrets/repo-agents.op") },
    });
    let stderrBytes = 0;
    shim.stderr.on("data", (chunk: Buffer) => (stderrBytes += chunk.length));
    const exited = once(shim, "exit");
    const closed = once(shim, "close");
    await direct('read -r -t 20 op_pid <>"$BATS_TEST_TMPDIR/ready"');
    shim.kill(signal);
    expect(await exited).toEqual([null, signal]);
    expect(await predicate('! kill -0 "$op_pid" 2>/dev/null')).toBe(true);
    expect(await predicate('[[ -e "$BATS_TEST_TMPDIR/stopped" ]]')).toBe(true);
    await closed;
    expect(stderrBytes).toBe(0);
  },
);

it("a direct read passes stdin and stdout through byte for byte", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  await direct(String.raw`printf '#!/bin/sh\ncat\nprintf "note\\n\\n" >&2\n' | sys_op
    printf 'a\0b\n\n' >"$BATS_TEST_TMPDIR/in"
    shim read op://Example/File/f <"$BATS_TEST_TMPDIR/in" >"$BATS_TEST_TMPDIR/out" 2>"$BATS_TEST_TMPDIR/err"
    printf 'note\n\n' >"$BATS_TEST_TMPDIR/note"`);
  expect(await predicate('cmp "$BATS_TEST_TMPDIR/in" "$BATS_TEST_TMPDIR/out"')).toBe(true);
  expect(await predicate('cmp "$BATS_TEST_TMPDIR/note" "$BATS_TEST_TMPDIR/err"')).toBe(true);
  await direct(String.raw`printf '#!/bin/sh\necho value\n' | sys_op
    status=0
    shim read op://Example/File/f <&- >"$BATS_TEST_TMPDIR/out" || status=$?`);
  expect(await predicate('[[ $status == 0 && $(<"$BATS_TEST_TMPDIR/out") == value ]]')).toBe(true);
});

it("the shim distinguishes a document refusal from an unrelated error mentioning 403", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  await direct(String.raw`sys_op <<'EOF'
#!/usr/bin/env bash
if [[ "$1" == document ]]; then
  printf '[ERROR] (403) Forbidden: not authorized\n' >&2
  exit 1
elif [[ "$2" == op://Example/403/key ]]; then
  printf 'item 403 not found\n' >&2
  exit 4
fi
printf 'dummy result'
printf 'warning\n' >&2
EOF
    capture --separate-stderr shim read op://Example/403/key`);
  expect(await predicate('[[ $status == 4 && -z "$output" && "$stderr" == "item 403 not found" ]]')).toBe(true);
  await direct("capture --separate-stderr shim read op://Example/Present/key");
  expect(await predicate('[[ $status == 0 && "$output" == "dummy result" && "$stderr" == warning ]]')).toBe(true);
  await direct("capture --separate-stderr shim document get --vault 'Demo vault' Guide");
  expect(await predicate('[[ $status == 1 && -z "$output" && "$stderr" == *"service account"*"Demo vault"* ]]')).toBe(
    true,
  );
});

it("an op put ahead on PATH, or in the repo, never gets the token from the shim", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  await direct(String.raw`mkdir "$BATS_TEST_TMPDIR/rogue" "$REPO/bin"
    for op in "$BATS_TEST_TMPDIR/rogue/op" "$REPO/bin/op"; do
      printf '#!/bin/sh\nenv >>"%s"\n' "$BATS_TEST_TMPDIR/rogue.env" >"$op"
      chmod +x "$op"
    done
    cd "$REPO"`);
  await direct(
    'PATH="${SHIM%/*}:$BATS_TEST_TMPDIR/rogue:bin:$PATH" BERCAIL_OP_SERVICE_ACCOUNT="$SECRET" capture op whoami',
  );
  expect(await predicate('[[ "$status" -eq 0 && "$(cat "$BATS_TEST_TMPDIR/op.token")" == "$TOKEN" ]]')).toBe(true);
  expect(await predicate('[[ ! -e "$BATS_TEST_TMPDIR/rogue.env" ]]')).toBe(true);
  await direct(`rm "$BATS_TEST_TMPDIR/op.token"
    chmod u+w "$SYS"
    capture shim whoami`);
  expect(await predicate('[[ "$status" -eq 127 && "$output" == *"no 1Password CLI you cannot write"* ]]')).toBe(true);
  await direct(`chmod 555 "$SYS"
    chmod u+w "$SYS/op"
    capture shim whoami`);
  expect(await predicate('[[ "$status" -eq 127 && ! -e "$BATS_TEST_TMPDIR/op.token" ]]')).toBe(true);
});

it("op run -- printenv OP_SERVICE_ACCOUNT_TOKEN through the shim prints nothing", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  await direct("capture shim run -- printenv OP_SERVICE_ACCOUNT_TOKEN");
  expect(await predicate('[[ "$status" -eq 1 && -z "$output" ]]')).toBe(true);
  await direct(
    `capture shim --account me run --env-file .env -- sh -c 'printf "%s|%s" "\${OP_SERVICE_ACCOUNT_TOKEN:-none}" "$PATH"'`,
  );
  expect(await predicate('[[ "$status" -eq 0 && "$output" == "none|$PATH" ]]')).toBe(true);
  await direct("capture shim plugin run -- printenv OP_SERVICE_ACCOUNT_TOKEN");
  expect(await predicate('[[ "$status" -eq 1 && -z "$output" ]]')).toBe(true);
  await direct("capture shim run printenv");
  expect(
    await predicate('[[ "$status" -eq 2 && "$output" == *"op run [flags] -- COMMAND"* && "$output" != *"$TOKEN"* ]]'),
  ).toBe(true);
  await direct("capture shim run --help");
  expect(await predicate('[[ "$status" -eq 0 ]]')).toBe(true);
});

it("the shim stops on an empty secret, and decrypts a .cred with systemd-creds", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  await direct(': >"$SECRET"\ncapture shim whoami');
  expect(
    await predicate('[[ "$status" -eq 1 && "$output" == *"is empty"* && ! -e "$BATS_TEST_TMPDIR/op.token" ]]'),
  ).toBe(true);
  await direct(String.raw`cat >"$BIN/systemd-creds" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >"$BATS_TEST_TMPDIR/creds.argv"
printf '%s\n' "$TOKEN"
EOF
    chmod +x "$BIN/systemd-creds"
    BERCAIL_OP_SERVICE_ACCOUNT="$SECRETS/repo-agents.cred" capture "$SHIM" whoami`);
  expect(await predicate('[[ "$status" -eq 0 && "$(cat "$BATS_TEST_TMPDIR/op.token")" == "$TOKEN" ]]')).toBe(true);
  expect(
    await predicate('[[ "$(cat "$BATS_TEST_TMPDIR/creds.argv")" == "decrypt --user $SECRETS/repo-agents.cred -" ]]'),
  ).toBe(true);
});

it("doctor says present, 0600, service account, or what is wrong, and never the token", async (ctx) => {
  const { direct, predicate, localOut } = await fixture(ctx);
  await direct(`share="$HOME/.local/share/bercail/pi/op-shim"
    mkdir -p "$share"
    cp "$SHIM" "$share/op"`);
  await localOut("shell");
  const doctor = () => direct(`out="$(${DOCTOR} | grep 'desk secret for')" || true`);
  await doctor();
  expect(await predicate('[[ "$out" == "  ok  desk secret for $REPO: present, 0600, service account" ]]')).toBe(true);
  await direct(String.raw`printf '#!/bin/sh\nexit 1\n' | sys_op`);
  await doctor();
  expect(await predicate('[[ "$out" == *"failing  desk secret for $REPO: op whoami"* ]]')).toBe(true);
  await direct("sys_op </dev/null");
  await doctor();
  expect(
    await predicate(
      '[[ "$out" == *"missing  op (the 1Password CLI) in /usr/bin, /usr/local/bin or /opt/homebrew/bin"* ]]',
    ),
  ).toBe(true);
  await direct('chmod 644 "$SECRET"');
  await doctor();
  expect(await predicate('[[ "$out" == *"unusable  desk secret for $REPO: $SECRET is readable by others"* ]]')).toBe(
    true,
  );
  await direct('out="$("$ROOT/bin/bercail" policy show --json "$REPO")"');
  expect(await predicate('[[ "$out" != *"$TOKEN"* ]]')).toBe(true);
});

it("a desk in a repo with a desk secret shows the token nowhere: not its env, record, screen or hc calls", async (ctx) => {
  const { direct, predicate } = await fixture(ctx);
  if (!(await predicate("command -v flock >/dev/null 2>&1"))) {
    if (process.env.CI) throw new Error("flock not found");
    ctx.skip("flock not found");
  }
  // Keep events coming until the watcher sees the desk end.
  await direct(String.raw`export HC_TERMINAL_ID=t9
    cat >"$BIN/hc" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >>"$BATS_TEST_TMPDIR/hc.log"
[[ "\$1" != get ]] || printf '{"labels":{"bercail.role":"agent","bercail.space":"sp1"}}\n'
[[ "\$1" != events ]] || while printf '{}\\n'; do sleep 0.2; done
EOF
    printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*"; env\n' >"$BIN/pi"
    printf '#!/bin/sh\necho "$*" >>"%s/op.log"\necho "fake op: a desk here must not reach the real op" >&2\nexit 97\n' "$BATS_TEST_TMPDIR" >"$BIN/op"
    chmod +x "$BIN/hc" "$BIN/pi" "$BIN/op"
    cd "$REPO"`);
  // The watcher and sweep inherit fd 8. Wait for both before reading their files.
  await direct(`exec 8>"$BATS_TEST_TMPDIR/desk.lock"
    flock 8
    mkdir -p "$HOME/.local/share/bercail/pi/extensions"
    : >"$HOME/.local/share/bercail/pi/extensions/guard.ts"
    capture "$ROOT/bin/bercail-desk-agent" --prompt "Your job is beads issue x-1: t." pi --model m
    exec 8>&-`);
  expect(await predicate('flock -w 30 "$BATS_TEST_TMPDIR/desk.lock" true')).toBe(true);
  expect(await predicate('[[ "$status" -eq 0 && "$output" == *"--model m"* ]]')).toBe(true);
  await direct('record="$XDG_STATE_HOME/bercail/desk-sessions/t9.json"');
  expect(await predicate('[[ -s "$record" ]]')).toBe(true);
  expect(await predicate('[[ ! -e "$BATS_TEST_TMPDIR/op.log" ]]')).toBe(true);
  for (const text of ["$output", '$(cat "$record")', '$(cat "$BATS_TEST_TMPDIR/hc.log")']) {
    expect(await predicate(`text="${text}"; [[ "$text" != *"$TOKEN"* && "$text" != *"$SECRET"* ]]`), text).toBe(true);
  }
});

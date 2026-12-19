import { once } from "node:events";
import { chmodSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { isolate } from "./shell.ts";

// Like Bats, keep a private parent, a case under the umask, and the desktop
// guards on PATH even when the case doesn't put its own bin there.
export function shellChild() {
  const { dir: parent, env, need, start } = isolate();
  const dir = join(parent, "case");
  const bin = join(dir, "bin");
  for (const name of ["", "home", "tmp", "system-tmp", "bin"]) mkdirSync(join(dir, name));
  renameSync(join(parent, "run"), join(dir, "run"));
  const guards = join(parent, "bin");
  for (const name of ["", ...readdirSync(guards)]) chmodSync(join(guards, name), 0o777 & ~process.umask());
  for (const name of ["node", "systemd-run"]) renameSync(join(guards, name), join(bin, name));
  for (const [key, value] of Object.entries(env)) {
    if (key !== "PATH" && value?.startsWith(`${parent}/`)) env[key] = dir + value.slice(parent.length);
  }

  // Source once, before the case edits any files or exports its overrides.
  async function source(script: string) {
    const child = start(["bash", "-s"], "pipe");
    const replies = child.stdout.setEncoding("utf8")[Symbol.asyncIterator]();
    // Its own end, not its stdout's: a background child can hold stdout open.
    const exited = once(child, "exit").then(() => ({ value: "", done: true }) as const);
    const overrides: NodeJS.ProcessEnv = {};
    const quote = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

    // Only the caller can write the marker. Bash variables can't contain NUL,
    // so even a multiline command substitution has an unambiguous end.
    async function action(command: string, ...args: string[]) {
      const exports = Object.entries(overrides).map(([key, value]) =>
        value === undefined ? `unset ${key}` : `export ${key}=${quote(value)}`,
      );
      child.stdin!.write(`{
        set -- ${args.map(quote).join(" ")}
        ${exports.join("\n")}
        out=
        ${command}
        printf 'after rc=%s\\n%s\\0' "$rc" "$out"
      } </dev/null 2>/dev/null\n`);
      let reply = "";
      while (!reply.endsWith("\0")) {
        const { value, done } = await Promise.race([replies.next(), exited]);
        if (done) throw new Error(`Bash exited before returning from ${command} ${args.join(" ")}`);
        reply += value;
      }
      const match = /^after rc=(\d+)\n(.*)\0$/s.exec(reply);
      if (!match) throw new Error(`Unexpected Bash reply: ${reply}`);
      return { status: Number(match[1]), output: match[2] };
    }
    // errexit on once, as Bats starts a test; after that the shell keeps
    // whatever option state the sourced code leaves.
    await action(`set -e\ncd "$ROOT"\n${script} >/dev/null\nrc=0`);
    // Direct predicates must return. A substitution (including Bats run) can
    // exit with an ordinary failure status as long as its caller survives.
    // Each runs as a condition, as Bats' && and run did, so set -e inside it doesn't apply.
    const ok = async (...args: string[]) =>
      (await action('if "$@" >/dev/null; then rc=0; else rc=$?; fi', ...args)).status === 0;
    const bash = (body: string, ...args: string[]) =>
      action(`if out="$(\nexec 2>&1\n${body}\n)"; then rc=0; else rc=$?; fi`, ...args);
    // A bare call (unlike `call || fail`), in the caller under its errexit.
    // Keep assignments there too: the next action sees what this one changed.
    const direct = async (body: string, ...args: string[]) =>
      (await action(`{\n${body}\n} >/dev/null\nrc=$?`, ...args)).output;
    const predicate = async (body: string, ...args: string[]) =>
      (await action(`if {\n${body}\n} >/dev/null; then rc=0; else rc=$?; fi`, ...args)).status === 0;
    return { env: overrides, ok, bash, direct, predicate };
  }
  return { dir, bin, env, need, source };
}

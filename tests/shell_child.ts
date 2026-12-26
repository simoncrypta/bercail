import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { onTestFinished } from "vite-plus/test";
import { isolate } from "./shell.ts";

// bercail doctor for a case's shell, from its folder: in a checkout it would
// read that repo. It asks no hc, and the case's PATH must shadow the host's pi,
// claude and op.
export const DOCTOR = `/usr/bin/env -C "$BATS_TEST_TMPDIR" SHELL=/bin/bash HC_BIN=/bin/false '${process.execPath.replaceAll("'", "'\\''")}' "$ROOT/src/main.ts" doctor`;

// Like Bats, keep a private parent, a case under the umask, and the desktop
// guards on PATH even when the case doesn't put its own bin there.
export function shellChild() {
  const { dir: parent, env, need, start } = isolate();
  const dir = join(parent, "case");
  const bin = join(dir, "bin");
  // Where Bats left a stream on the test's own output: a regular file, never
  // /dev/null, and never the marker's stdout.
  const diagnostics = join(dir, "diagnostics");
  // Bats prints a failed test's output. Vitest runs onTestFinished last first,
  // so this reads the file before isolate() removes the folder.
  onTestFinished(({ task }) => {
    if (task.result?.state === "fail" && existsSync(diagnostics))
      console.error(`${diagnostics}:\n${readFileSync(diagnostics, "utf8")}`);
  });
  for (const name of ["", "home", "tmp", "system-tmp", "proc", "bin"]) mkdirSync(join(dir, name));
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
    const ambient = quote(diagnostics);

    // Keep stderr apart from stdout unless the case redirects it, as in Bats.
    // Reserve _sc_rc and _sc_out for replies. The case owns rc and out.
    // Only the caller can write the marker. Bash variables can't contain NUL,
    // so even a multiline command substitution has an unambiguous end.
    async function action(command: string, ...args: string[]) {
      const exports = Object.entries(overrides).map(([key, value]) =>
        value === undefined ? `unset ${key}` : `export ${key}=${quote(value)}`,
      );
      child.stdin!.write(`{
        set -- ${args.map(quote).join(" ")}
        ${exports.join("\n")}
        _sc_out=
        ${command}
        printf 'after rc=%s\\n%s\\0' "$_sc_rc" "\${_sc_out-}"
      } </dev/null 2>>${ambient}\n`);
      let reply = "";
      while (!reply.endsWith("\0")) {
        const { value, done } = await Promise.race([replies.next(), exited]);
        // Its last 4 KiB: what killed it is at the end, and the failure prints the whole file.
        if (done)
          throw new Error(
            `Bash exited before returning from ${command} ${args.join(" ")}\n${diagnostics} ends:\n` +
              (existsSync(diagnostics) ? readFileSync(diagnostics, "utf8").slice(-4096) : ""),
          );
        reply += value;
      }
      const match = /^after rc=(\d+)\n(.*)\0$/s.exec(reply);
      if (!match) throw new Error(`Unexpected Bash reply: ${reply}`);
      return { status: Number(match[1]), output: match[2] };
    }
    // errexit on once, as Bats starts a test; after that the shell keeps
    // whatever option state the sourced code leaves.
    await action(`set -e\ncd "$ROOT"\n${script} >>${ambient}\n_sc_rc=0`);
    // Direct predicates must return. A substitution (including Bats run) can
    // exit with an ordinary failure status as long as its caller survives.
    // Each runs as a condition, as Bats' && and run did, so set -e inside it doesn't apply.
    const ok = async (...args: string[]) =>
      (await action(`if "$@" >>${ambient}; then _sc_rc=0; else _sc_rc=$?; fi`, ...args)).status === 0;
    const stdout = (body: string, ...args: string[]) =>
      action(`if _sc_out="$(\n${body}\n)"; then _sc_rc=0; else _sc_rc=$?; fi`, ...args);
    // A plain $(… 2>&1), as in a Bats test: the case's options carry in.
    const bash = (body: string, ...args: string[]) => stdout(`exec 2>&1\n${body}`, ...args);
    // Bats run: both streams merged, and e, E and T cleared, so a child bash
    // under exported SHELLOPTS and inherit_errexit starts without errexit.
    const run = (body: string, ...args: string[]) => bash(`set +eET\n${body}`, ...args);
    // Bats' if out="$(…)": the case's out is set, as the next call will see it.
    const assignOut = (body: string, ...args: string[]) =>
      action(`if out="$(\n${body}\n)"; then _sc_rc=0; else _sc_rc=$?; fi\n_sc_out=$out`, ...args);
    // A bare call (unlike `call || fail`), in the caller under its errexit.
    // Assign _sc_out in the body only when TypeScript needs a value back.
    const direct = async (body: string, ...args: string[]) =>
      (await action(`{\n${body}\n} >>${ambient}\n_sc_rc=$?`, ...args)).output;
    // Bats' local out shadows the value but inherits its export flag. Until
    // assignment a child process still gets the exported outer value.
    const localOut = (reader: "shell" | "child") =>
      direct(
        `if [[ -v out && \${out@a} != *x* ]]; then unset out
         elif [[ $1 == shell && -v out ]]; then unset out; export out
         fi`,
        reader,
      );
    const predicate = async (body: string, ...args: string[]) =>
      (await action(`if {\n${body}\n} >>${ambient}; then _sc_rc=0; else _sc_rc=$?; fi`, ...args)).status === 0;
    return { env: overrides, ok, bash, run, stdout, localOut, assignOut, direct, predicate };
  }
  return { dir, bin, env, need, source };
}

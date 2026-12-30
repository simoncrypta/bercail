// bin/bercail-dolt, bercail's dolt on PATH: a Dolt server never gets the scratch
// TMPDIR of the agent that started it. A stand-in for the real dolt.
import { copyFileSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

const SERVE = ["sql-server", "--config", "x.yaml"];

function launcher() {
  const { dir, home, env, run, need } = isolate();
  const local = join(home, ".local/bin");
  const real = join(dir, "real");
  for (const path of [local, real]) mkdirSync(path, { recursive: true });
  copyFileSync(join(ROOT, "bin/bercail-dolt"), join(local, "dolt"));
  writeFileSync(join(real, "dolt"), '#!/bin/sh\necho "$$ tmp=${TMPDIR-unset} $*"\n', { mode: 0o755 });
  env.PATH = `${local}:${real}:/usr/bin:/bin`;
  const scratch = join(env.BERCAIL_SCRATCH_ROOT!, "123");
  return { dir, local, real, scratch, env, run, need };
}

it("drops a scratch TMPDIR for a server only, and execs the next dolt with its arguments and pid", () => {
  const { dir, scratch, run } = launcher();
  const seen = (tmp: string, ...args: string[]) =>
    run(["env", `TMPDIR=${tmp}`, "sh", "-c", 'echo "$$"; exec dolt "$@"', "sh", ...args])
      .output.trim()
      .split("\n");
  const [pid, server] = seen(scratch, ...SERVE);
  expect(server).toBe(`${pid} tmp=unset sql-server --config x.yaml`);
  expect(seen(scratch, "version")[1]).toContain(`tmp=${scratch} version`);
  expect(seen(scratch, "sql", "-q", "sql-server")[1]).toContain(`tmp=${scratch} sql`);
  expect(seen(join(dir, "tmp"), ...SERVE)[1]).toContain(`tmp=${dir}/tmp sql-server`);
});

it("says there is no other dolt instead of running itself again, through a link or a shim", () => {
  const { dir, local, real, run } = launcher();
  const linked = join(dir, "linked");
  mkdirSync(linked);
  symlinkSync(join(local, "dolt"), join(linked, "dolt"));
  // As mise's shim does with no version set: the next dolt on PATH, which is the launcher.
  writeFileSync(join(real, "dolt"), `#!/bin/sh\nexec ${local}/dolt "$@"\n`, { mode: 0o755 });
  const child = join(dir, "child");
  mkdirSync(child);
  writeFileSync(join(child, "dolt"), `#!/bin/sh\n${local}/dolt "$@"\nexit $?\n`, { mode: 0o755 });
  for (const path of [`${local}:${linked}`, `${local}:${real}`, `${local}:${child}`]) {
    const { status, output } = run(["dolt", ...SERVE], { env: { PATH: `${path}:/usr/bin:/bin` } });
    expect(status, output).toBe(127);
    expect(output).toContain("error: no dolt on PATH besides bercail's");
  }
});

it("reads PATH as the shell does: no globs, and an empty entry is this folder", () => {
  const { dir, local, real, run } = launcher();
  const at = (cwd: string, path: string) =>
    run(["sh", "-c", 'PATH="$1"; export PATH; exec "$2" version', "sh", path, join(local, "dolt")], { cwd });
  expect(at(dir, `${local}:${dir}/rea?:/usr/bin:/bin`).status).toBe(127);
  for (const path of [`${local}::/usr/bin:/bin`, `${local}:`, `:${local}`]) {
    expect(at(real, path).output, path).toContain("version");
  }
});

it("scratch run puts the launcher before a dolt that was first on PATH", (ctx) => {
  const { local, real, run, env, need } = launcher();
  need(ctx, "flock");
  const PATH = `${real}:${local}:/usr/bin:/bin`;
  const scratch = (role = "") =>
    run([join(ROOT, "bin/bercail"), "scratch", "run", "--", "dolt", ...SERVE], { env: { PATH, BERCAIL_ROLE: role } });
  for (const role of ["", "judge", "builder"]) {
    const { status, output } = scratch(role);
    expect(status, output).toBe(0);
    expect(output, role).toContain("tmp=unset sql-server");
  }
  // A dolt of the user's own in ~/.local/bin does not move.
  writeFileSync(join(local, "dolt"), "#!/bin/sh\necho mine\n", { mode: 0o755 });
  expect(scratch().output).toContain(`tmp=${env.BERCAIL_SCRATCH_ROOT}/`);
});

it("uninstall removes the launcher, and leaves a dolt of the user's own", () => {
  const { local, run } = launcher();
  const dolt = join(local, "dolt");
  const uninstall = () => {
    const { status, output } = run([
      "bash",
      "-c",
      `source "$ROOT/lib/common.sh"
      for lib in detect config shell-rc skills uninstall; do source "$ROOT/lib/$lib.sh"; done
      YES=1; uninstall_bercail`,
    ]);
    expect(status, output).toBe(0);
  };
  uninstall();
  expect(existsSync(dolt)).toBe(false);
  writeFileSync(dolt, "#!/bin/sh\n# bercail's dolt is not this one\necho mine\n", { mode: 0o755 });
  uninstall();
  expect(existsSync(dolt)).toBe(true);
});

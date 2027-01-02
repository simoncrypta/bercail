import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { BATS_RUN } from "./bats_run.ts";
import { isolate } from "./shell.ts";

function deploy() {
  const { run, home, dir } = isolate();
  const bin = join(home, ".local/bin");
  mkdirSync(bin, { recursive: true });
  const load = `source "$ROOT/lib/common.sh"
    for n in "\${BERCAIL_LIBS[@]}"; do source "$ROOT/lib/$n.sh"; done`;
  const libs = (script: string, ...args: string[]) => run(["bash", "-c", `${load}\n${script}`, "deploy", ...args]);
  return { bin, dir, run, libs };
}

it("a deploy over a running bercail leaves it reading on in the file it started with", () => {
  const { bin, dir, run } = deploy();
  const installed = join(bin, "bercail");
  // The running script starts the deploy itself. A rewrite in place puts
  // its next read, at the old offset, in the middle of the new comment.
  writeFileSync(installed, '#!/usr/bin/env bash\n"$@" >/dev/null || exit 1\necho old-end\n', { mode: 0o755 });
  const next = `#!/usr/bin/env bash\n#${"0".repeat(200)}\necho new-end\n`;
  writeFileSync(join(dir, "new"), next);
  const result = run([installed, "bash", "-c", 'source "$ROOT/lib/common.sh"; copy_file new "$LOCAL_BIN/bercail"']);
  expect(result.status, result.output).toBe(0);
  expect(result.output).toBe("old-end\n");
  expect(readFileSync(installed, "utf8")).toBe(next);
  expect(statSync(installed).mode & 0o100).not.toBe(0);
  expect(readdirSync(bin)).toEqual(["bercail"]);
});

it("a deploy keeps the mode of the file it replaces, gives a new file the source's under the umask, and writes through a link", () => {
  const { bin, dir, libs } = deploy();
  const src = join(dir, "src");
  const kept = join(bin, "kept");
  const target = join(dir, "dotfile");
  writeFileSync(src, "new\n");
  chmodSync(src, 0o644);
  writeFileSync(kept, "old\n", { mode: 0o600 });
  writeFileSync(target, "old\n");
  symlinkSync(target, join(bin, "linked"));
  const result = libs('umask 027; for name in kept linked new; do copy_file src "$LOCAL_BIN/$name"; done');
  expect(result.status, result.output).toBe(0);
  expect(readFileSync(kept, "utf8")).toBe("new\n");
  expect(statSync(kept).mode & 0o7777).toBe(0o600);
  expect(lstatSync(join(bin, "linked")).isSymbolicLink()).toBe(true);
  expect(readFileSync(target, "utf8")).toBe("new\n");
  expect(statSync(join(bin, "new")).mode & 0o7777).toBe(0o640);
  expect(readdirSync(bin).sort()).toEqual(["kept", "linked", "new"]);
});

it("an update's last steps leave the installed bercail whole for a bercail started during it", () => {
  const { libs } = deploy();
  const result = libs(`export INSTALL_SRC="$ROOT"
    deploy_install_file bin/bercail "$LOCAL_BIN/bercail"
    exec 3<"$LOCAL_BIN/bercail"
    deploy_finalize_permissions
    cmp -s - "$ROOT/bin/bercail" <&3`);
  expect(result.status, result.output).toBe(0);
});

it("a deploy onto a folder, or a link to one, fails and leaves the folder as it was", () => {
  const { bin, dir, libs } = deploy();
  const occupied = join(bin, "occupied");
  const elsewhere = join(dir, "elsewhere");
  writeFileSync(join(dir, "src"), "new\n");
  mkdirSync(occupied);
  writeFileSync(join(occupied, "mine"), "");
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, join(bin, "linked"));
  for (const dest of [occupied, join(bin, "linked")]) {
    const result = libs('copy_file src "$1"', dest);
    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain(`${dest} is a folder where a file goes`);
  }
  expect(readdirSync(occupied)).toEqual(["mine"]);
  expect(readdirSync(elsewhere)).toEqual([]);
  expect(readdirSync(bin).sort()).toEqual(["linked", "occupied"]);
});

// The installed lib/ folder (deploy_lib_folder): each case is a Bash function in
// deploy_lib_cases.bash, which prints why when it fails.
type LibCase = [name: string, fn: string, deploys: number];
const LIB_FOLDER_CASES: LibCase[] = [
  [
    "a bercail that starts, or loads a lib or the compiled bercail late, during an update gets one release",
    "case_1",
    2,
  ],
  [
    "two updates that overlap run one after the other, and leave each folder and a held bercail on one release",
    "case_2",
    3,
  ],
  [
    "a deploy of lib/ moves an older install's folder aside, adds a folder only for a changed release, and drops a folder a day after it is replaced",
    "case_3",
    4,
  ],
  ["a bercail on a release that had no compiled bercail does not run a later release's", "case_4", 2],
  ["a deploy whose release is replaced while it copies, as another download does, publishes nothing", "case_5", 2],
  ["a deploy that dies right after it points lib/ at its folder leaves the folder it replaced for a day", "case_6", 4],
  [
    "an update to a release from before lib/ was a link gives it a folder of its own, not the one a bercail is on",
    "case_7",
    1,
  ],
  [
    "an update stopped between the renames that make an older install's lib/ folder a link leaves a bercail that runs",
    "case_8",
    1,
  ],
];

const PRIVATE_COPY_CASES: LibCase[] = [
  ["killing only the lock owner leaves its copier unable to publish over the next deploy", "case_orphan", 3],
  ["a failed writer is not retried even when it left a complete candidate", "case_failure", 1],
  ["a failed restore reports the exact move to recover the old folder", "case_restore", 1],
  ["a failed sweep leaves the new link in place", "case_sweep", 1],
];

function libCase(engine: string, [name, fn, deploys]: LibCase) {
  it(`${name} (${engine})`, (ctx) => {
    const { run, dir, needCompiled, stub } = isolate();
    if (process.platform === "linux") needCompiled(ctx);
    stub("getconf", "echo glibc 2.35");
    const script = `set -e
      capture() { ${BATS_RUN}; }
      source "$ROOT/tests/deploy_lib_cases.bash"
      "$1"`;
    const result = run(["bash", "-c", script, "case", fn], {
      env: { T: join(dir, "case"), ENGINE: engine },
    });
    expect(result.status, result.output).toBe(0);
    if (process.platform === "linux") {
      const calls = engine === "Bash" ? "lib-probe\n" : "lib-probe\nlib-copy\n";
      expect(readFileSync(join(dir, "case/calls"), "utf8")).toBe(calls.repeat(deploys));
    }
  });
}

for (const c of LIB_FOLDER_CASES) libCase("Bash", c);
if (process.platform === "linux") {
  for (const c of [...LIB_FOLDER_CASES, ...PRIVATE_COPY_CASES]) libCase("Effect", c);
}

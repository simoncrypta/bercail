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
const LIB_FOLDER_CASES: [string, string][] = [
  ["a bercail that starts, or loads a lib or the compiled bercail late, during an update gets one release", "case_1"],
  [
    "two updates that overlap run one after the other, and leave each folder and a held bercail on one release",
    "case_2",
  ],
  [
    "a deploy of lib/ moves an older install's folder aside, adds a folder only for a changed release, and drops a folder a day after it is replaced",
    "case_3",
  ],
  ["a bercail on a release that had no compiled bercail does not run a later release's", "case_4"],
  ["a deploy whose release is replaced while it copies, as another download does, publishes nothing", "case_5"],
  ["a deploy that dies right after it points lib/ at its folder leaves the folder it replaced for a day", "case_6"],
  [
    "an update to a release from before lib/ was a link gives it a folder of its own, not the one a bercail is on",
    "case_7",
  ],
  [
    "an update stopped between the renames that make an older install's lib/ folder a link leaves a bercail that runs",
    "case_8",
  ],
];

for (const [name, fn] of LIB_FOLDER_CASES) {
  it(name, () => {
    const { run, dir } = isolate();
    const script = `set -e
      capture() { ${BATS_RUN}; }
      source "$ROOT/tests/deploy_lib_cases.bash"
      "$1"`;
    const result = run(["bash", "-c", script, "case", fn], {
      env: { T: join(dir, "case") },
    });
    expect(result.status, result.output).toBe(0);
  });
}

import { once } from "node:events";
import { readFileSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

it("a child cannot run Node until the case asks for it", () => {
  const { run, needNode } = isolate();
  const node = ["node", "-p", "process.execPath"];
  expect(run(node)).toEqual({ status: 127, output: expect.stringContaining("add needNode()") });
  needNode();
  expect(run(node)).toEqual({ status: 0, output: `${process.execPath}\n` });
});

it("a background command runs in the case's own environment and process group, all of it reaped at teardown", async () => {
  const { dir, home, start, stub } = isolate();
  // Each leaves a child in its group; one keeps running, the other exits first.
  stub("stays", 'sleep 30 & echo "$! $PWD $HOME"; exec sleep 30');
  stub("exits", 'sleep 30 & echo "$!"');
  const alive = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  // Registered first, so this checks the result of start's cleanup.
  onTestFinished(async () => {
    try {
      expect(stays.signalCode).toBe("SIGKILL");
      // A killed process answers kill 0 until it is reaped.
      await vi.waitFor(() => expect([left, orphan].filter(alive)).toEqual([]));
    } finally {
      for (const pid of [left, orphan]) if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  });
  const stays = start(["stays"]);
  const [line] = await once(stays.stdout, "data");
  const [pid, ...rest] = String(line).trimEnd().split(" ");
  const left = Number(pid);
  expect(rest.join(" ")).toBe(`${dir} ${home}`);
  expect(process.kill(-stays.pid!, 0)).toBe(true);
  const exits = start(["exits"]);
  const [out] = await once(exits.stdout, "data");
  const orphan = Number(String(out).trim());
  await once(exits, "exit");
  expect(alive(orphan)).toBe(true);
});

it("a desktop command absent from the host stays absent", () => {
  const { dir } = isolate();
  symlinkSync("/bin/bash", join(dir, "bash"));
  vi.stubEnv("PATH", dir);
  expect(isolate().run(["bash", "-c", "command -v notify-send"])).toEqual({ status: 1, output: "" });
});

it("a desktop call fails even before a skip; a missing tool skips locally and fails in CI", () => {
  const { run, dir, needNode } = isolate();
  needNode();
  const report = join(dir, "report.json");
  const result = run(
    [
      join(ROOT, "node_modules/.bin/vp"),
      "test",
      "--run",
      "--root",
      join(ROOT, "tests/fixtures/shell"),
      "--no-cache",
      "--reporter=json",
      "--outputFile",
      report,
    ],
    { cwd: ROOT },
  );
  expect(result.status, result.output).toBe(1);
  const cases = JSON.parse(readFileSync(report, "utf8")).testResults[0].assertionResults;
  const outcome = (title: string) => cases.find((c: { title: string }) => c.title === title);
  const failure = (title: string, message: string) => {
    expect(outcome(title)).toMatchObject({ status: "failed", failureMessages: [expect.stringContaining(message)] });
  };
  failure("desktop call", "a test reached the desktop:\nnotify-send message");
  failure("desktop call before skip", "a test reached the desktop:\nnotify-send message");
  expect(outcome("missing locally").status).toBe("skipped");
  failure("missing in CI", "no-such-tool-here not found; CI must provide it");
});

it("a child sees only the case's home, runtime and temp dirs, not the desk's environment", () => {
  const keys = [
    "HC_SOCKET",
    "HERDR_HOME",
    "BERCAIL_ROLE",
    "BEADS_DIR",
    "BD_ACTOR",
    "HANDOFF_PI_BIN",
    "GIT_DIR",
    "npm_config_userconfig",
    "BASH_ENV",
    "PI_CODING_AGENT_DIR",
  ];
  for (const key of keys) vi.stubEnv(key, "from-the-desk");
  // mise's shims and command wrappers run the real mise, which reads HOME.
  vi.stubEnv("PATH", `/desk/mise/shims:/desk/mise/command-wrappers/bin/:${process.env.PATH}`);
  const { run, dir } = isolate();
  const paths = [
    "HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "XDG_RUNTIME_DIR",
    "TMPDIR",
    "BERCAIL_TMP_ROOT",
    "BERCAIL_SCRATCH_ROOT",
    "BERCAIL_PROC_DIR",
  ];
  const others = ["PATH", "GIT_CEILING_DIRECTORIES"];
  const result = run([
    "bash",
    "-c",
    'for key; do printf "%s=%s\\n" "$key" "${!key-unset}"; done',
    "env",
    ...keys,
    ...paths,
    ...others,
  ]);
  expect(result.status).toBe(0);
  const lines = result.output.split("\n");
  for (const key of keys) expect(lines).toContain(`${key}=unset`);
  for (const key of paths)
    expect(
      lines.some((line) => line.startsWith(`${key}=${dir}/`)),
      key,
    ).toBe(true);
  expect(lines.find((line) => line.startsWith("PATH="))).not.toMatch(/\/mise\/(shims|command-wrappers)/);
  // Git finds no repo above the case's dir.
  expect(lines).toContain(`GIT_CEILING_DIRECTORIES=${dirname(dir)}`);
  expect(run(["systemd-run", "--user", "true"])).toEqual({
    status: 1,
    output: "systemd-run: no user manager in tests\n",
  });
});

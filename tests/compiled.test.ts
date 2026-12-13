// The compiled bercail (src/): the version command and each OS's capability
// Layers, built on this host for any OS, with Effect's real Node services.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it, vi } from "@effect/vitest";
import { ConfigProvider, Console, Effect, Fiber, FileSystem, Layer, Option } from "effect";
import { Command } from "effect/cli";
import * as PlatformError from "effect/PlatformError";
import { ChildProcessSpawner } from "effect/process";
import { TestClock, TestConsole } from "effect/testing";
import deps from "../lib/deps.json" with { type: "json" };
import manifest from "../manifest.json" with { type: "json" };
import { catalog, known } from "../src/bstack.ts";
import { bercail } from "../src/cli.ts";
import { bstackProfileFiles } from "../src/commands/doctor.ts";
import {
  AgentShell,
  Env,
  Locks,
  Notify,
  Paths,
  Proc,
  Processes,
  ShellProfile,
  Which,
} from "../src/platform/capabilities.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { hyprlandWith } from "../src/platform/linux/hyprland.ts";
import { linuxDistro } from "../src/platform/linux/index.ts";
import { detect, type Platform } from "../src/platform/Platform.ts";

const linux: Platform["Service"] = { os: "linux", target: "linux-x64" };
const macos: Platform["Service"] = { os: "macos", target: "darwin-arm64" };
const windows: Platform["Service"] = { os: "windows", target: "windows-x64" };

// What runs sh or needs an execute bit is not for the Windows CI job.
const posixOnly = it.effect.skipIf(process.platform === "win32");
// Reads this host's /proc.
const linuxOnly = it.effect.skipIf(process.platform !== "linux");

// A home of its own for the Layers that fall back to one: never the real one.
const scratchHome = mkdtempSync(join(tmpdir(), "compiled-home-"));

// Where a doctor run looks for scratch and the temp dir unless its test says:
// under its HOME, never the real /var/tmp/bercail-<uid> and /tmp.
const roots = (home: string) => ({
  BERCAIL_SCRATCH_ROOT: join(home, "scratch"),
  BERCAIL_TMP_ROOT: join(home, "system-tmp"),
});

// One platform's capabilities, as src/main.ts builds them, reading ENV only,
// and the command run on them too. On Linux, isolate the absolute
// /usr/share/omarchy probe from this host.
const host = (platform: Platform["Service"], env: Record<string, string> = {}, systemOmarchy = false) =>
  Layer.merge(
    platformLayer(platform),
    platform.os === "linux" ? hyprlandWith(Effect.succeed(systemOmarchy)) : Layer.empty,
  ).pipe(
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({
          env: { HOME: scratchHome, USERPROFILE: scratchHome, ...roots(env.HOME ?? scratchHome), ...env },
        }),
      ),
    ),
  );

// The same on a disk that holds only FILES (path to contents), so another OS's
// paths can be read on this one, and where no program starts: SPAWNED gets
// each one asked for.
const hostWith = (
  platform: Platform["Service"],
  env: Record<string, string>,
  files: Record<string, string>,
  spawned: Array<string> = [],
) => {
  const missing = (path: string) => Effect.fail(new Error(path)) as never;
  const disk = FileSystem.layerNoop({
    stat: (path) =>
      path in files ? Effect.succeed({ type: "File", mode: 0o755 } as FileSystem.File.Info) : missing(path),
    access: (path) => (path in files ? Effect.void : missing(path)),
    readFile: (path) => (path in files ? Effect.succeed(Buffer.from(files[path]!)) : missing(path)),
    readFileString: (path) => (path in files ? Effect.succeed(files[path]!) : missing(path)),
  });
  const noSpawn = Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make((command) => {
      spawned.push(command._tag === "StandardCommand" ? command.command : command._tag);
      return Effect.fail(PlatformError.systemError({ _tag: "NotFound", module: "test", method: "spawn" }));
    }),
  );
  return platformLayer(platform).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, disk, noSpawn)),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
  );
};

it.effect("version prints the release version and the build it runs", () =>
  Effect.gen(function* () {
    yield* Command.runWith(bercail, { version: manifest.version })(["version"]);
    expect(yield* TestConsole.logLines).toEqual([`bercail ${manifest.version} windows-x64`]);
  }).pipe(Effect.provide(host(windows))),
);

it.effect("detect maps the host to its OS folder and os-arch, and refuses an OS or arch it has none for", () =>
  Effect.gen(function* () {
    expect(yield* detect("darwin", "arm64")).toMatchObject({ os: "macos", target: "darwin-arm64" });
    expect(yield* detect("win32", "x64")).toMatchObject({ os: "windows", target: "windows-x64" });
    const refused = yield* Effect.flip(detect("freebsd", "x64"));
    expect(refused.message).toBe("bercail is not supported on freebsd-x64 yet");
  }),
);

describe("paths", () => {
  const posixEnv = { HOME: "/h", XDG_STATE_HOME: "/s", XDG_CACHE_HOME: "/c" };

  it.effect("keep bash's folders on Linux and macOS", () =>
    Effect.gen(function* () {
      const { join: onLinuxJoin, ...onLinux } = yield* Paths.use(Effect.succeed).pipe(
        Effect.provide(host(linux, posixEnv)),
      );
      const { join: _, ...onMacos } = yield* Paths.use(Effect.succeed).pipe(Effect.provide(host(macos, posixEnv)));
      expect(onMacos).toEqual(onLinux);
      expect(onLinux).toEqual({
        home: "/h",
        config: "/h/.config/bercail",
        configFile: "/h/.config/bercail/config.toml",
        data: "/h/.local/share/bercail",
        state: "/s/bercail",
        cache: "/c/bercail",
        worktrunkHelper: "/h/.config/worktrunk/herdr-layout.sh",
        herdrApp: "/h/.config/herdr-app",
        piAgent: "/h/.pi/agent",
        herdrTemplates: "/h/.config/herdr-core/templates",
        bstackState: "/s/bercail",
        agentSkills: "/h/.agents/skills",
      });
      expect(onLinuxJoin(onLinux.data, "install-mode")).toBe("/h/.local/share/bercail/install-mode");
    }),
  );

  it.effect("use %APPDATA% for config.toml and %LOCALAPPDATA% for the rest on Windows", () =>
    Effect.gen(function* () {
      const { join: onWindowsJoin, ...onWindows } = yield* Paths.use(Effect.succeed);
      expect(onWindows).toEqual({
        home: "C:\\Users\\a",
        config: "E:\\Roaming\\bercail",
        configFile: "E:\\Roaming\\bercail\\config.toml",
        data: "F:\\Local\\bercail",
        state: "F:\\Local\\bercail\\state",
        cache: "F:\\Local\\bercail\\cache",
        worktrunkHelper: undefined,
        herdrApp: undefined,
        piAgent: undefined,
        herdrTemplates: undefined,
        bstackState: undefined,
        agentSkills: undefined,
      });
      expect(onWindowsJoin(onWindows.data, "install-mode")).toBe("F:\\Local\\bercail\\install-mode");
    }).pipe(
      Effect.provide(host(windows, { USERPROFILE: "C:\\Users\\a", APPDATA: "E:\\Roaming", LOCALAPPDATA: "F:\\Local" })),
    ),
  );

  it.effect("fall back to the AppData folders under %USERPROFILE% on Windows", () =>
    Effect.gen(function* () {
      const paths = yield* Paths.use(Effect.succeed);
      expect([paths.configFile, paths.data]).toEqual([
        "C:\\Users\\a\\AppData\\Roaming\\bercail\\config.toml",
        "C:\\Users\\a\\AppData\\Local\\bercail",
      ]);
    }).pipe(Effect.provide(host(windows, { USERPROFILE: "C:\\Users\\a" }))),
  );
});

it.effect("desks get bash on Linux and macOS, and PowerShell on Windows", () =>
  Effect.gen(function* () {
    for (const posix of [linux, macos]) {
      const shell = yield* AgentShell.use(Effect.succeed).pipe(Effect.provide(host(posix)));
      expect(shell).toMatchObject({ kind: "bash", guardFrontend: "bash" });
    }
    const win = yield* AgentShell.use(Effect.succeed).pipe(Effect.provide(host(windows)));
    expect(win).toMatchObject({ kind: "powershell", guardFrontend: "powershell" });
    expect(win.piTools).toContain("powershell");
  }),
);

it.effect("what Windows cannot do yet fails as Unsupported when used, not when the Layer is built", () =>
  Effect.gen(function* () {
    const rc = yield* ShellProfile.use((p) => p.rcFile).pipe(
      Effect.provide(host(linux, { HOME: "/h", SHELL: "/bin/zsh" })),
    );
    expect(rc).toBe("/h/.zshrc");
    const onWindows = host(windows);
    const noProfile = yield* Effect.flip(ShellProfile.use((p) => p.rcFile).pipe(Effect.provide(onWindows)));
    const noNotify = yield* Effect.flip(Notify.use((n) => n.send("t", "b")).pipe(Effect.provide(onWindows)));
    for (const error of [noProfile, noNotify]) {
      expect(error).toMatchObject({ _tag: "Unsupported", os: "windows" });
    }
  }),
);

posixOnly("notify on Linux hands notify-send the title and body as argv", () =>
  Effect.gen(function* () {
    const dir = mkdtempSync(join(process.env.HOME!, "notify-"));
    writeFileSync(join(dir, "notify-send"), `#!/bin/sh\nprintf '%s\\n' "$@" >"${dir}/argv"\n`);
    chmodSync(join(dir, "notify-send"), 0o755);
    vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
    yield* Notify.use((n) => n.send("Bercail", "2 desks; $(came) back")).pipe(Effect.provide(host(linux)));
    expect(readFileSync(join(dir, "argv"), "utf8")).toBe("Bercail\n2 desks; $(came) back\n");
  }),
);

it.effect("proc runs argv with no shell and reports a non-zero exit as a result", () =>
  Effect.gen(function* () {
    const result = yield* Proc.use((p) =>
      p.run(process.execPath, ["-e", "console.log(process.argv[1]); process.exit(3)", "a b; $(x)"]),
    );
    expect(result).toMatchObject({ exitCode: 3, stdout: "a b; $(x)\n" });
  }).pipe(Effect.provide(host(linux))),
);

it.effect("proc gives the child an empty, closed stdin and only the environment it is handed", () =>
  Effect.gen(function* () {
    vi.stubEnv("BERCAIL_PARENT_ONLY", "1");
    // A child that reads stdin to its end gets the end at once, so it finishes.
    const result = yield* Proc.use((p) =>
      p.run(
        process.execPath,
        [
          "-e",
          "let n = 0; process.stdin.on('data', (c) => (n += c.length)).on('end', () => { console.log(n); console.error(JSON.stringify(process.env)); })",
        ],
        { env: { ONLY: "this" } },
      ),
    );
    expect(result.stdout).toBe("0\n");
    // Windows adds the variables a process needs (SYSTEMROOT); none of bercail's own.
    const env = JSON.parse(result.stderr);
    expect(env.ONLY).toBe("this");
    expect(env.BERCAIL_PARENT_ONLY).toBeUndefined();
  }).pipe(Effect.provide(host(linux))),
);

posixOnly("a signaled child fails proc, or its status is 128 + its signal when kept", () =>
  Effect.gen(function* () {
    const proc = yield* Proc;
    const args = ["-c", 'printf row; printf diagnostic >&2; kill -TERM "$$"'];
    expect((yield* Effect.flip(proc.run("/bin/sh", args)))._tag).toBe("ProcError");
    expect(yield* proc.run("/bin/sh", args, { keepOutputOnSignal: true })).toEqual({
      exitCode: 143,
      signal: "SIGTERM",
      stdout: "row",
      stderr: "diagnostic",
    });
  }).pipe(Effect.provide(host(linux))),
);

it.effect("proc kills a child whose stdout or stderr passes maxBuffer and fails with ProcOutputLimit", () =>
  Effect.gen(function* () {
    for (const stream of ["stdout", "stderr"]) {
      const error = yield* Effect.flip(
        Proc.use((p) =>
          p.run(process.execPath, ["-e", `process.${stream}.write("x".repeat(2048)); setTimeout(() => {}, 30_000)`], {
            maxBuffer: 1024,
          }),
        ),
      );
      expect(error).toMatchObject({ _tag: "ProcOutputLimit", command: process.execPath, maxBuffer: 1024 });
    }
    const fits = yield* Proc.use((p) =>
      p.run(process.execPath, ["-e", 'process.stdout.write("x".repeat(1024))'], { maxBuffer: 1024 }),
    );
    expect(fits.stdout).toHaveLength(1024);
  }).pipe(Effect.provide(host(linux))),
);

it.effect("proc's maxBuffer counts stdout and stderr together, and its error keeps the stderr read", () =>
  Effect.gen(function* () {
    const both = (n: number) => `process.stderr.write("e".repeat(${n})); process.stdout.write("o".repeat(${n}))`;
    const error = yield* Effect.flip(
      Proc.use((p) =>
        p.run(process.execPath, ["-e", `${both(513)}; setTimeout(() => {}, 30_000)`], { maxBuffer: 1024 }),
      ),
    );
    expect(error).toMatchObject({ _tag: "ProcOutputLimit", maxBuffer: 1024, stderr: "e".repeat(513) });
    const fits = yield* Proc.use((p) => p.run(process.execPath, ["-e", both(512)], { maxBuffer: 1024 }));
    expect([fits.stdout.length, fits.stderr.length]).toEqual([512, 512]);
  }).pipe(Effect.provide(host(linux))),
);

it.effect("proc's output budget is each run's: the same run twice starts from nothing", () =>
  Effect.gen(function* () {
    const ok = (yield* Proc).run(process.execPath, ["-e", 'process.stdout.write("ok")'], { maxBuffer: 3 });
    expect((yield* ok).stdout).toBe("ok");
    expect((yield* ok).stdout).toBe("ok");
  }).pipe(Effect.provide(host(linux))),
);

it.effect("proc's output budget is each execution's: the same run twice at once shares none", () =>
  Effect.gen(function* () {
    const ok = (yield* Proc).run(process.execPath, ["-e", 'process.stdout.write("ok")'], { maxBuffer: 3 });
    const both = yield* Effect.all([ok, ok], { concurrency: "unbounded" });
    expect(both.map((ran) => ran.stdout)).toEqual(["ok", "ok"]);
  }).pipe(Effect.provide(host(linux))),
);

// Live: the time limit runs on the real clock.
it.live("proc's boundChild status is each execution's: a child still running at its limit times out", () =>
  Effect.gen(function* () {
    const lock = join(mkdtempSync(join(tmpdir(), "proc-lock-")), "lock");
    // Node, not a shell: the first to make the lock answers at once, the other sleeps past the limit.
    const script =
      'try { require("node:fs").mkdirSync(process.argv[1]); process.stdout.write("done") } catch { setTimeout(() => {}, 4000) }';
    const job = (yield* Proc).run(process.execPath, ["-e", script, lock], {
      timeout: 500,
      killGroup: true,
      boundChild: true,
    });
    const results = yield* Effect.all([Effect.result(job), Effect.result(job)], { concurrency: "unbounded" });
    const tags = results.map((r) => (r._tag === "Success" ? `ok ${r.success.exitCode}` : r.failure._tag)).sort();
    expect(tags).toEqual(["ProcTimeout", "ok 0"]);
  }).pipe(Effect.provide(host(linux))),
);

it.effect("proc's limit error keeps the stderr chunk that crossed it, the diagnostic a caller shows", () =>
  Effect.gen(function* () {
    const script = 'process.stdout.write("o".repeat(1024), () => process.stderr.write("diagnostic-last"))';
    const error = yield* Effect.flip(
      Proc.use((p) => p.run(process.execPath, ["-e", `${script}; setTimeout(() => {}, 30_000)`], { maxBuffer: 1024 })),
    );
    expect(error).toMatchObject({ _tag: "ProcOutputLimit", stderr: "diagnostic-last" });
  }).pipe(Effect.provide(host(linux))),
);

// Live: the time limit runs on the real clock, not the test one.
it.live("proc kills a child that runs past its time limit and fails with ProcTimeout", () =>
  Effect.gen(function* () {
    const started = Date.now();
    const error = yield* Effect.flip(
      Proc.use((p) => p.run(process.execPath, ["-e", "setTimeout(() => {}, 30_000)"], { timeout: 200 })),
    );
    expect(error).toMatchObject({ _tag: "ProcTimeout", command: process.execPath, timeout: 200 });
    expect(Date.now() - started).toBeLessThan(10_000);
  }).pipe(Effect.provide(host(linux))),
);

linuxOnly("processes on Linux reads a process's start ticks, parent, program and folder from /proc", () =>
  Effect.gen(function* () {
    const stat = readFileSync("/proc/self/stat", "utf8").slice(
      readFileSync("/proc/self/stat", "utf8").lastIndexOf(")") + 2,
    );
    const processes = yield* Processes;
    expect(yield* processes.startTicks(process.pid)).toBe(stat.split(/\s+/)[19]);
    expect(yield* processes.parent(process.pid)).toBe(process.ppid);
    expect(yield* processes.exe(process.pid)).toBe(readlinkSync("/proc/self/exe"));
    expect(yield* processes.cwd(process.pid)).toBe(process.cwd());
  }).pipe(Effect.provide(host(linux))),
);

it.effect("processes fails as Unsupported on macOS and Windows when used, not when the Layer is built", () =>
  Effect.gen(function* () {
    for (const platform of [macos, windows]) {
      const error = yield* Effect.flip(
        Processes.use((p) => p.startTicks(process.pid)).pipe(Effect.provide(host(platform))),
      );
      expect(error).toMatchObject({ _tag: "Unsupported", capability: "Processes", os: platform.os });
    }
  }),
);

it.effect("a held lock fails the second taker with the holder, and is free again after", () =>
  Effect.gen(function* () {
    const path = join(mkdtempSync(join(process.env.HOME!, "lock-")), "desk.lock");
    const locks = yield* Locks;
    const held = yield* Effect.flip(locks.withLock(path, locks.withLock(path, Effect.void)));
    expect(held).toMatchObject({
      _tag: "LockHeld",
      path,
      holder: expect.stringMatching(new RegExp(`^${process.pid} \\d{4}-`)),
    });
    yield* locks.withLock(path, Effect.void);
  }).pipe(Effect.provide(host(linux))),
);

describe("which", () => {
  posixOnly("finds the first file on PATH this process may run on Linux and macOS, and . for an empty entry", () =>
    Effect.gen(function* () {
      const [first, second] = [1, 2].map(() => mkdtempSync(join(process.env.HOME!, "which-")));
      writeFileSync(join(first!, "tool"), "");
      writeFileSync(join(second!, "tool"), "#!/bin/sh\n");
      chmodSync(join(second!, "tool"), 0o755);
      // The tests run in the checkout, where install.sh may run and README.md may not.
      const which = Which.use((w) =>
        Effect.all([
          w.find("tool"),
          w.find("absent"),
          w.find(join(second!, "tool")),
          w.find("install.sh"),
          w.find("README.md"),
        ]),
      );
      const found = yield* which.pipe(Effect.provide(host(linux, { PATH: `${first}:${second}:` })));
      expect(found).toEqual([
        Option.some(join(second!, "tool")),
        Option.none(),
        Option.some(join(second!, "tool")),
        Option.some("./install.sh"),
        Option.none(),
      ]);
    }),
  );

  it.effect("finds a bare name by PATHEXT on Windows, and a name with one of them as it is", () =>
    Effect.gen(function* () {
      const found = yield* Which.use((w) => Effect.all([w.find("git"), w.find("jq.EXE"), w.find("tuicr")]));
      expect(found).toEqual([Option.some("C:\\bin\\git.cmd"), Option.some("C:\\tools\\jq.EXE"), Option.none()]);
    }).pipe(
      Effect.provide(
        hostWith(
          windows,
          { Path: "C:\\bin;C:\\tools", PATHEXT: ".EXE;.CMD" },
          { "C:\\bin\\git.cmd": "", "C:\\tools\\git.exe": "", "C:\\tools\\jq.EXE": "" },
        ),
      ),
    ),
  );
});

it("names the Linux distro by os-release's ID, linux without one, unknown with no file", () => {
  expect(linuxDistro('NAME="Arch Linux"\nID=arch\n')).toBe("arch");
  expect(linuxDistro('ID="omarchy"\n')).toBe("omarchy");
  expect(linuxDistro("NAME=Something\n")).toBe("linux");
  expect(linuxDistro(undefined)).toBe("unknown");
});

describe("doctor", () => {
  const raw = Command.runWith(bercail, { version: manifest.version })(["doctor"]);
  const RUNTIME = "Runtime identity (read-only):";
  const UNAVAILABLE = "  UNKNOWN  runtime evidence unavailable (Node and the compiled bercail are required)";
  // The runtime cases read doctor whole through `raw`; the rest read it
  // without the runtime block: its blank line, header, and the lines
  // doctor_runtime prints in their order, nothing past the first other line.
  const withoutRuntime = (lines: ReadonlyArray<unknown>) => {
    const start = lines.indexOf(RUNTIME);
    const is = (i: number, prefix: string) => String(lines[i]).startsWith(prefix);
    let end = start + 1;
    if (lines[end] === UNAVAILABLE) {
      end += 1;
    } else if (is(end, "  source revision  ") && is(end + 1, "  installed revision  ")) {
      end += 2;
      while (is(end, "  sha256  ")) {
        end += 1;
      }
      while (is(end, "  loaded  ")) {
        end += 1;
      }
    } else {
      return lines;
    }
    return start < 1 || lines[start - 1] !== "" ? lines : [...lines.slice(0, start - 1), ...lines.slice(end)];
  };
  // Nor the scratch and temp dir sections a full POSIX doctor ends with: the
  // cases that read them go through `raw`. scratchNone is both, for a home
  // with no scratch, no df and no sweep yet.
  const SCRATCH = "Scratch (each agent's TMPDIR):";
  const NO_SWEEP = "  none  no sweep yet (each desk's start runs one; so does bercail scratch sweep)";
  const tempDir = (home: string) =>
    `Temp dir (${home}/system-tmp; each recorded desk's start and end sweeps your entries older than 2 days):`;
  const scratchNone = (home: string) =>
    ["", SCRATCH, `  ok  no leftover scratch in ${home}/scratch`, "", tempDir(home), NO_SWEEP] as const;
  const withoutScratch = (lines: ReadonlyArray<unknown>) => {
    const start = lines.indexOf(SCRATCH);
    return start < 1 ? lines : lines.slice(0, start - 1);
  };
  // doctor_desk_pi's one line, which the cases through run read without: the
  // shell gets the test's process environment, not its HOME, so none starts.
  // And doctor_todo's line for a home with no target, or with no jq that runs.
  const stringEnv = (vars: Readonly<Record<string, string>>) =>
    Env.of({ vars: Effect.succeed(vars), namesIntact: Effect.succeed(true) });
  const UNREACHED = "  unchecked  an interactive shell's pi: this environment cannot reach it unchanged";
  const NO_TODOS = /^  (--  todos: no target \(|broken  todos: (jq: command not found|.*: cannot execute)$)/;
  const DESK_PI =
    /^  (unchecked  an interactive |warning  an interactive \S+ finds no pi|(ok|warning)  \S+'s first pi )/;
  const run = Console.consoleWith((outer) => {
    const logged: Array<unknown> = [];
    const inner: typeof outer = Object.assign(Object.create(outer), {
      log: (...args: Array<unknown>) => void logged.push(...args),
    });
    return raw.pipe(
      Effect.provideService(Console.Console, inner),
      Effect.ensuring(
        Effect.sync(() =>
          withoutScratch(withoutRuntime(logged))
            .filter((line) => line !== UNREACHED && !NO_TODOS.test(String(line)))
            .forEach((line) => outer.log(line)),
        ),
      ),
    );
  });
  // The Windows build's last line. Linux and macOS check all of it.
  const UNCHECKED =
    "  unchecked  the Herdr app, skills, bstack, desks, todos, Entire, scratch, the temp dir, test slots and routines: not in this build yet";
  // doctor_bstack's Pi line for the healthy home, at the packaged minimum, and
  // for a pi older than _bstack_pi_version_ok's minimum.
  const PI_MIN = deps.find((dep) => dep.name === "pi")!.min!;
  const PI_OK = `  ok  pi ${PI_MIN}`;
  const piOld = (banner: string) => `  old  pi ${banner} (bstack needs >=${PI_MIN})`;
  const bridge = deps.find((dep) => dep.name === "pi-claude-bridge")!;
  const PIN = `${bridge.source}@${bridge.known}`;
  const BRIDGE_OK = `  ok  bridge ${PIN}`;
  const BRIDGE_MISSING = `  missing  bridge ${PIN} (bercail bstack setup)`;
  const CLAUDE_OK = "  ok  Claude auth (claude auth status --json)";
  const CLAUDE_NONE = "  --  Claude auth: no subscription login (claude auth login)";
  // lib/bstack.sh's BSTACK_PI_RENDERED, then the files doctor_bstack names
  // after it, in its order, under the share root's pi folder.
  const EMPHASIS = "extensions/pi-emphasis/index.ts";
  const EMPHASIS_OK = `  ok  pi-emphasis ${deps.find((dep) => dep.name === "pi-emphasis")!.known!.slice(0, 12)} (reply pills and icons)`;
  // doctor_bstack's guard line for a week with no guard events.
  const GUARD_OK = "  ok  guard: no warnings or refusals in the last 7 days";
  // doctor_bstack's verdicts for the healthy home: only OpenAI is ready, and
  // a section that failed nothing of its own names Claude's pin as the lead.
  const NO_CLAUDE = "  --  bstack claude: not logged in (claude auth login)";
  const NO_GPT = "  --  bstack gpt: not logged in (/login openai (inside pi))";
  const NO_LOGIN = "  missing  bstack login: none of Claude Code, openai is ready in Pi";
  const LEAD_OK = "  ok  bstack (lead=synthetic/c)";
  const verdicts = (ok = true) => [NO_CLAUDE, ...(ok ? [LEAD_OK] : [])];
  const led = (model: string) => [NO_CLAUDE, `  ok  bstack (lead=${model})`];
  // After NO_CLAUDE when every jq -e fails: no login is ready.
  const NONE_READY = [NO_GPT, NO_LOGIN];
  // Earlier sections keep their own order and exit checks, without re-testing the login summary.
  const fixtureVerdict = (line: unknown) => [NO_CLAUDE, NO_GPT, NO_LOGIN, LEAD_OK].includes(String(line));
  const earlier = TestConsole.logLines.pipe(Effect.map((lines) => lines.filter((line) => !fixtureVerdict(line))));
  const noProfile = (share: string, rel: string) => `  missing  bstack ${share}/pi/${rel} (bercail update)`;
  // doctor_bstack's Herdr role templates, in its order; bstack-builder-fable is optional.
  const TEMPLATES = ["bstack-builder.md", "bstack-judge.md", "bstack-autopilot.md"];
  const MARKER = "managed by bercail (bstack)";
  const noTemplate = (dir: string, name: string) => `  missing  bstack ${dir}/${name} (bercail update)`;
  const yours = (dir: string, name: string) => `  yours  ${dir}/${name} (not managed by bstack)`;
  const LAYOUT_OK = "  ok  Herdr layout bercail";
  const MODS_OK = "  ok  Herdr mod bercail-desk";
  const KEYS_OK = "  ok  Herdr keys layout:bercail";
  // A client's backend section when config.toml at HOME names none.
  const noBackend = (home: string) => [
    "",
    "Backend:",
    `  missing  [herdr] backend in ${home}/.config/bercail/config.toml (run: bercail install --client <machine>)`,
  ];
  // lib/common.sh's BERCAIL_SKILL_IDS.
  const SKILL_IDS = [
    "handoff",
    "bstack",
    "autopilot",
    "how",
    "why",
    "unslop",
    "desk-restore",
    "unit-testing",
    "describe",
  ];
  // Earlier checks still assert their own lines, without the skills and the
  // Pi lines after them.
  const preSkills = (lines: ReadonlyArray<unknown>) =>
    lines.filter(
      (line) =>
        line !== PI_OK &&
        line !== GUARD_OK &&
        !fixtureVerdict(line) &&
        !/^  ((ok|missing|stale|warning)  skill |(ok|missing)  bridge |(ok|--)  Claude auth|ok  pi-emphasis )/.test(
          String(line),
        ),
    );
  // The canonical skill checks keep their lines; Pi's discovery links go.
  const DISCOVERY =
    /^  (ok  skill link for pi|warning  skill path exists but is not our symlink|missing  skill link for pi) \[/;
  const canonical = (lines: ReadonlyArray<unknown>) => lines.filter((line) => !DISCOVERY.test(String(line)));

  it.effect("on Windows reads config.toml from AppData, looks for git-wt, and has no shell block yet", () =>
    Effect.gen(function* () {
      const failed = yield* Effect.flip(run);
      expect(failed).toMatchObject({ _tag: "DoctorFailed" });
      const lines = yield* TestConsole.logLines;
      expect(lines.slice(0, 5)).toEqual([
        `bercail doctor (v${manifest.version})`,
        "",
        expect.stringMatching(/^Platform: windows\//),
        "",
        "Dependencies:",
      ]);
      expect(lines).toContain("  ok  git (D:\\bin\\git.exe)");
      expect(lines).toContain("  ok  git-wt (D:\\bin\\git-wt.exe)");
      expect(lines).not.toContain("  missing  wt");
      expect(lines).toContain("  missing  hc");
      expect(lines).toContain("  unsupported  shell marker block: ShellProfile is not supported on windows yet");
      expect(lines.slice(-3)).toEqual([
        "  ok  E:\\Roaming\\bercail\\config.toml (review=tuicr)",
        "  unknown  [layout] colour (nothing reads it)",
        UNCHECKED,
      ]);
    }).pipe(
      Effect.provide(
        hostWith(
          windows,
          {
            USERPROFILE: "C:\\Users\\a",
            APPDATA: "E:\\Roaming",
            LOCALAPPDATA: "F:\\Local",
            Path: "D:\\bin",
            PATHEXT: ".EXE",
          },
          {
            "D:\\bin\\git.exe": "",
            "D:\\bin\\git-wt.exe": "",
            "C:\\Users\\a\\AppData\\Roaming\\bercail\\config.toml": '[layout]\nreview = "elsewhere"\n',
            // Pinned, with a stale models file: not checked on Windows yet.
            "E:\\Roaming\\bercail\\config.toml":
              '[layout]\ncolour = "red"\n[bstack]\nclaude = "c"\nfable = "f"\ngpt = "g"\n',
            "F:\\Local\\bercail\\pi\\models": "x",
          },
        ),
      ),
    ),
  );

  it.effect("on Windows takes a client install from LOCALAPPDATA, CRLF and all", () =>
    Effect.gen(function* () {
      yield* Effect.flip(run);
      const lines = yield* TestConsole.logLines;
      expect(lines[0]).toBe(`bercail doctor (v${manifest.version}, client install)`);
      expect(lines.at(-1)).toBe("  unchecked  the Herdr app and the backend: not in this build yet");
    }).pipe(
      Effect.provide(
        hostWith(
          windows,
          { USERPROFILE: "C:\\Users\\a", LOCALAPPDATA: "F:\\Local" },
          { "F:\\Local\\bercail\\install-mode": "client\r\n" },
        ),
      ),
    ),
  );

  // [bstack] statechart on Windows, with tla-ts and Lean's bin holding FILES.
  const windowsLean = (files: ReadonlyArray<string>) =>
    hostWith(
      windows,
      {
        USERPROFILE: "C:\\Users\\a",
        APPDATA: "E:\\Roaming",
        LOCALAPPDATA: "F:\\Local",
        Path: "D:\\bin",
        PATHEXT: ".EXE;.CMD",
      },
      {
        "D:\\bin\\node.exe": "",
        "E:\\Roaming\\bercail\\config.toml": "[bstack]\nstatechart = true\n",
        "F:\\Local\\bercail\\statechart.env": "TLA_TS=F:\\cli.js\r\nLEAN_SYSROOT=F:\\lean\r\n",
        "F:\\cli.js": "",
        ...Object.fromEntries(files.map((file) => [`F:\\lean\\bin\\${file}`, ""])),
      },
    );

  it.effect("on Windows takes Lean only as lean.exe and lake.exe, the files the proof runner starts", () =>
    Effect.gen(function* () {
      yield* Effect.ignore(run.pipe(Effect.provide(windowsLean(["lean.cmd", "lake.cmd"]))));
      yield* Effect.ignore(run.pipe(Effect.provide(windowsLean(["lean.exe", "lake.exe"]))));
      const lines = (yield* TestConsole.logLines).filter((line) => String(line).includes("statechart"));
      expect(lines).toEqual([
        "  missing  statechart's Lean 4, for proofs; the TLA+ check works without it (install mise, then run bercail reconfigure)",
        "  ok  statechart (tla-ts F:\\cli.js; Lean F:\\lean)",
      ]);
    }),
  );

  // The shipped mods in DIR, as install.sh deploys them.
  const deployMods = (dir: string) =>
    cpSync(join(import.meta.dirname, "../bercail/mods"), join(dir, "mods"), { recursive: true });

  // All three families pinned, and the models file deploy writes for them: a
  // healthy home asks Pi for no login beyond the bridge's catalog.
  const PINS = '[bstack]\nclaude = "synthetic/c"\nfable = "synthetic/f:high"\ngpt = "synthetic/g"\n';
  const MODELS = "claude=synthetic/c\nfable=synthetic/f:high\ngpt=synthetic/g";
  // Configure each reply independently: version, model listing and each
  // provider's pi auth check share the Pi stand-in.
  const piSays = (bin: string, to: string, out: string | Uint8Array, err = "", status = 0) => {
    writeFileSync(join(bin, `pi.${to}`), out);
    writeFileSync(join(bin, `pi.${to}.err`), err);
    writeFileSync(join(bin, `pi.${to}.status`), String(status));
  };
  // Only the worktrunk helper is absent. The default jq accepts the keys and bridge settings.
  const healthyHome = () => {
    const home = mkdtempSync(join(process.env.HOME!, "doctor-"));
    const bin = join(home, "bin");
    const share = join(home, ".local/share/bercail");
    mkdirSync(join(home, ".config/bercail"), { recursive: true });
    mkdirSync(join(home, ".config/worktrunk"));
    mkdirSync(share, { recursive: true });
    mkdirSync(bin);
    for (const cmd of ["herdr-app", "hc", "git", "wt", "bd", "fzf", "jq", "bgrep", "hunk", "pi"]) {
      writeFileSync(join(bin, cmd), "#!/bin/sh\n");
      chmodSync(join(bin, cmd), 0o755);
    }
    // pi passes bstack's minimum as this host's sort -V orders it, and lists
    // the bridge's models.
    writeFileSync(
      join(bin, "pi"),
      `#!/bin/sh\nprintf '%s\\n' "$@" >>"$0.argv"\ncase "$1" in --version) to=version;; auth) to="auth-$4";; *) to=models;; esac\n` +
        'cat "$0.$to"; cat "$0.$to.err" >&2; exit "$(cat "$0.$to.status")"\n',
    );
    piSays(bin, "version", `${PI_MIN}\n`);
    piSays(bin, "models", "provider  model\nclaude-bridge  claude-opus\n");
    piSays(bin, "auth-openai", '{"status":"ready"}\n');
    writeFileSync(join(bin, "sort"), '#!/bin/sh\ncommand -p sort "$@"\n', { mode: 0o755 });
    writeFileSync(join(home, ".zshrc"), "# >>> bercail\n");
    writeFileSync(join(home, ".config/bercail/config.toml"), `[layout]\nreview = "hunk"\n${PINS}`);
    mkdirSync(join(home, ".config/herdr-app/layouts"), { recursive: true });
    writeFileSync(join(home, ".config/herdr-app/layouts/bercail.json"), "{ not json");
    deployMods(join(home, ".config/herdr-app"));
    const skills = join(home, ".agents/skills");
    // Pi's discovery paths exist but are no links: a warning, and no realpath runs.
    const pi = join(home, ".pi/agent/skills");
    for (const id of SKILL_IDS) {
      mkdirSync(join(skills, id), { recursive: true });
      writeFileSync(join(skills, id, "SKILL.md"), `${id}\n`);
      mkdirSync(join(pi, id), { recursive: true });
    }
    // bstack's deployed Pi profile.
    for (const rel of bstackProfileFiles) {
      mkdirSync(dirname(join(share, "pi", rel)), { recursive: true });
      writeFileSync(join(share, "pi", rel), rel === "models" ? MODELS : `${rel}\n`);
    }
    // bstack's Herdr role templates: scripts that must never run, their text never shown.
    const templates = join(home, ".config/herdr-core/templates");
    mkdirSync(templates, { recursive: true });
    for (const name of TEMPLATES) {
      writeFileSync(join(templates, name), `#!/bin/sh\ntouch "$HOME/ran"\n# synthetic ${MARKER}\n`, { mode: 0o755 });
    }
    writeFileSync(join(bin, "grep"), '#!/bin/sh\ncommand -p grep "$@"\n', { mode: 0o755 });
    return {
      templates,
      skills,
      pi,
      home,
      bin,
      share,
      herdr: join(home, ".config/herdr-app"),
      helper: join(home, ".config/worktrunk/herdr-layout.sh"),
      env: { HOME: home, SHELL: "/bin/zsh", PATH: bin },
    };
  };

  posixOnly("passes when every tool is there, the shell block is in, and config.toml is read", () =>
    Effect.gen(function* () {
      const { home, bin, env, helper } = healthyHome();
      writeFileSync(helper, "");
      // Empty, as bash takes it: unset.
      yield* run.pipe(Effect.provide(host(linux, { ...env, HERDR_APP_CONFIG_DIR: "" })));
      const lines = yield* TestConsole.logLines;
      expect(lines).toContain(`  ok  wt (${bin}/wt)`);
      expect(lines).toContain(`  ok  bgrep (${bin}/bgrep)`);
      expect(lines).toContain(`  ok  hunk (${bin}/hunk) (configured review)`);
      expect(preSkills(lines).slice(-7)).toEqual([
        "Integration:",
        `  ok  marker block in ${home}/.zshrc`,
        `  ok  ${home}/.config/bercail/config.toml (review=hunk diff)`,
        "  ok  herdr-layout.sh (not compared: installed from a release)",
        LAYOUT_OK,
        MODS_OK,
        KEYS_OK,
      ]);
    }),
  );

  posixOnly("fails without bgrep, which bercail install pins for desks' search", () =>
    Effect.gen(function* () {
      const { bin, env, helper } = healthyHome();
      writeFileSync(helper, "");
      rmSync(join(bin, "bgrep"));
      const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, env))));
      expect(yield* TestConsole.logLines).toContain("  missing  bgrep");
      expect(exit._tag).toBe("Failure");
    }),
  );

  // A tree install.sh records as the source, shipping HELPER.
  const sourceTree = (dir: string, helper: string | Uint8Array) => {
    mkdirSync(join(dir, "config/worktrunk"), { recursive: true });
    writeFileSync(join(dir, "install.sh"), "");
    writeFileSync(join(dir, "config/worktrunk/herdr-layout.sh"), helper);
    return dir;
  };
  // Name, what each home gets, and the helper's line; stale and missing fail doctor.
  const helperCases: ReadonlyArray<[string, (home: ReturnType<typeof healthyHome>) => string]> = [
    [
      "is missing when it is a link to nothing",
      ({ home, helper }) => {
        symlinkSync(join(home, "gone"), helper);
        return "  missing  herdr-layout.sh";
      },
    ],
    [
      "is stale when one byte differs, though both decode to the same text",
      ({ home, share, helper }) => {
        const clone = sourceTree(join(home, "clone"), Uint8Array.of(0xff, 0x0a));
        writeFileSync(join(share, "source-path"), clone);
        writeFileSync(helper, Uint8Array.of(0xfe, 0x0a));
        return `  stale  herdr-layout.sh (run ./install.sh from ${clone})`;
      },
    ],
    [
      "is current through a link when its bytes are the clone's, source-path's NULs and last line breaks dropped",
      ({ home, share, helper }) => {
        writeFileSync(join(share, "source-path"), `${sourceTree(join(home, "clone"), "helper\n")}\n\0\n`);
        writeFileSync(join(home, "dotfile"), "helper\n");
        symlinkSync(join(home, "dotfile"), helper);
        return "  ok  herdr-layout.sh";
      },
    ],
    [
      "is not compared when source-path names no tree, even with a release",
      ({ share, helper }) => {
        sourceTree(join(share, "release"), "new\n");
        writeFileSync(join(share, "source-path"), "\n");
        writeFileSync(helper, "old\n");
        return "  ok  herdr-layout.sh (not compared: installed from a release)";
      },
    ],
    [
      "is compared with a curl install's release when no source is recorded",
      ({ share, helper }) => {
        const release = sourceTree(join(share, "release"), "new\n");
        writeFileSync(helper, "old\n");
        return `  stale  herdr-layout.sh (run ./install.sh from ${release})`;
      },
    ],
  ];
  for (const [name, arrange] of helperCases) {
    posixOnly(`herdr-layout.sh ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        const line = arrange(home);
        const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
        expect(preSkills(yield* TestConsole.logLines).slice(-4)).toEqual([line, LAYOUT_OK, MODS_OK, KEYS_OK]);
        expect(exit._tag === "Failure").toBe(!line.startsWith("  ok  "));
      }),
    );
  }

  // TREE's bercail/REL holding BYTES, as install.sh ships a mod file.
  const shipped = (tree: string, rel: string, bytes: string | Uint8Array) => {
    mkdirSync(dirname(join(tree, "bercail", rel)), { recursive: true });
    writeFileSync(join(tree, "bercail", rel), bytes);
  };
  // Name, what each home gets, and the mod lines between the layout's and the
  // last; any but the summary fail doctor.
  const modCases: ReadonlyArray<[string, (home: ReturnType<typeof healthyHome>) => ReadonlyArray<string>]> = [
    [
      "follow links to files, and name a dangling link and a folder in the list's order",
      ({ home, herdr }) => {
        const pane = join(herdr, "mods/bercail-pane/LICENSE-APACHE");
        const shep = join(herdr, "mods/bercail-shep/mod.json");
        rmSync(pane);
        mkdirSync(pane);
        rmSync(shep);
        symlinkSync(join(home, "gone"), shep);
        rmSync(join(herdr, "mods/bercail-desk/main.js"));
        symlinkSync(join(home, "bin/hc"), join(herdr, "mods/bercail-desk/main.js"));
        return [`  missing  Herdr mod file ${shep}`, `  missing  Herdr mod file ${pane}`];
      },
    ],
    [
      "compare bytes through EOF when the recorded source has a copy",
      ({ home, share, herdr }) => {
        const big = Buffer.alloc(200_000, "a");
        const clone = sourceTree(join(home, "clone"), "");
        shipped(clone, "mods/bercail-desk/main.js", Buffer.concat([big, Buffer.of(0xff)]));
        writeFileSync(join(herdr, "mods/bercail-desk/main.js"), Buffer.concat([big, Buffer.of(0xfe)]));
        shipped(clone, "mods/bercail-desk/mod.json", big);
        writeFileSync(join(herdr, "mods/bercail-desk/mod.json"), big);
        shipped(clone, "mods/bercail-shep/main.js", big);
        writeFileSync(join(herdr, "mods/bercail-shep/main.js"), Buffer.concat([big, Buffer.of(0x0a)]));
        writeFileSync(join(share, "source-path"), `${clone}\n`);
        return [
          `  stale  Herdr mod file ${herdr}/mods/bercail-desk/main.js (run: bercail update)`,
          `  stale  Herdr mod file ${herdr}/mods/bercail-shep/main.js (run: bercail update)`,
        ];
      },
    ],
    [
      "accept a link to the same 2 GiB source file",
      ({ home, share, herdr }) => {
        const clone = sourceTree(join(home, "clone"), "");
        const copy = join(clone, "bercail/mods/bercail-desk/main.js");
        shipped(clone, "mods/bercail-desk/main.js", "");
        // Sparse, so nothing is written; past what readFile takes.
        truncateSync(copy, 2 ** 31);
        rmSync(join(herdr, "mods/bercail-desk/main.js"));
        symlinkSync(copy, join(herdr, "mods/bercail-desk/main.js"));
        writeFileSync(join(share, "source-path"), clone);
        return [MODS_OK];
      },
    ],
    [
      "are compared with a curl install's release when no source is recorded",
      ({ share, herdr }) => {
        shipped(sourceTree(join(share, "release"), ""), "mods/bercail-agents/LICENSE-APACHE", "new\n");
        return [`  stale  Herdr mod file ${herdr}/mods/bercail-agents/LICENSE-APACHE (run: bercail update)`];
      },
    ],
  ];
  for (const [name, arrange] of modCases) {
    posixOnly(`Herdr mod files ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        const mods = arrange(home);
        const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
        expect(preSkills(yield* TestConsole.logLines).slice(-2 - mods.length)).toEqual([LAYOUT_OK, ...mods, KEYS_OK]);
        expect(exit._tag).toBe(mods[0] === MODS_OK ? "Success" : "Failure");
      }),
    );
  }

  // root reads a file of mode 000.
  it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "Herdr mod files are stale when the clone's copy cannot be read",
    () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        const clone = sourceTree(join(home.home, "clone"), "");
        shipped(clone, "mods/bercail-pane/follow.js", readFileSync(join(home.herdr, "mods/bercail-pane/follow.js")));
        chmodSync(join(clone, "bercail/mods/bercail-pane/follow.js"), 0);
        writeFileSync(join(home.share, "source-path"), clone);
        yield* Effect.flip(run.pipe(Effect.provide(host(linux, home.env))));
        expect(preSkills(yield* TestConsole.logLines).slice(-2)).toEqual([
          `  stale  Herdr mod file ${home.herdr}/mods/bercail-pane/follow.js (run: bercail update)`,
          KEYS_OK,
        ]);
      }),
  );

  const missingKeys = (herdr: string) =>
    `  missing  Herdr keys layout:bercail in ${herdr}/keys.json (run: bercail update)`;

  posixOnly("Herdr keys fail when jq exits nonzero even if it prints true", () =>
    Effect.gen(function* () {
      const { bin, env, helper, herdr } = healthyHome();
      writeFileSync(helper, "");
      writeFileSync(join(bin, "jq"), '#!/bin/sh\n[ "$1" = -e ] || exit 0\necho true\necho noise >&2\nexit 1\n');
      const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, env))));
      expect(preSkills(yield* TestConsole.logLines).slice(-2)).toEqual([MODS_OK, missingKeys(herdr)]);
      expect(yield* TestConsole.errorLines).toEqual([]);
      expect(exit._tag).toBe("Failure");
    }),
  );

  // A jq whose agent check passes, and whose conflicts run keeps its argv and
  // stdin beside it and prints LINES; any other run prints nothing. Returns
  // where it keeps them.
  const conflictsJq = (bin: string, lines: string, agentStatus = 0) => {
    writeFileSync(
      join(bin, "jq"),
      `#!/bin/sh\n[ "$1" = -e ] && exit ${agentStatus}\n[ "$2" = -s ] || exit 0\nprintf '%s\\n' "$@" >"$0.argv"\ncat >"$0.stdin"\nprintf '${lines}'\necho noise >&2\nexit 5\n`,
    );
    return { argv: join(bin, "jq.argv"), stdin: join(bin, "jq.stdin") };
  };

  posixOnly("Herdr key conflicts are the lines jq ends, from the source's keys.json on stdin, and pass", () =>
    Effect.gen(function* () {
      const { home, bin, share, env, helper, herdr } = healthyHome();
      writeFileSync(helper, "");
      writeFileSync(join(herdr, "keys.json"), "live");
      mkdirSync(join(share, "herdr-app"));
      writeFileSync(join(share, "herdr-app/keys.json"), "saved");
      const clone = sourceTree(join(home, "clone"), "");
      mkdirSync(join(clone, "bercail"));
      writeFileSync(join(clone, "bercail/keys.json"), Buffer.of(0xfe, 0x0a));
      writeFileSync(join(share, "source-path"), clone);
      const jq = conflictsJq(bin, String.raw`one\r\ntw\000o\n\npartial`);
      yield* run.pipe(Effect.provide(host(linux, env)));
      expect(preSkills(yield* TestConsole.logLines).slice(-4)).toEqual([
        KEYS_OK,
        "  conflict  Herdr one\r",
        "  conflict  Herdr two",
        "  conflict  Herdr ",
      ]);
      expect(yield* TestConsole.errorLines).toEqual([]);
      expect(readFileSync(jq.stdin)).toEqual(Buffer.of(0xfe, 0x0a));
      expect(readFileSync(jq.argv, "utf8").split("\n").slice(0, 8)).toEqual([
        "-r",
        "-s",
        "--arg",
        "s",
        "layout:bercail",
        "--slurpfile",
        "live",
        join(herdr, "keys.json"),
      ]);
    }),
  );

  // Name, what each home gets, and the bytes jq's conflicts run reads, if it runs.
  const keyCases: ReadonlyArray<[string, (home: ReturnType<typeof healthyHome>) => string | undefined]> = [
    [
      "read the saved keys.json when the release has none",
      ({ share, herdr }) => {
        sourceTree(join(share, "release"), "");
        mkdirSync(join(share, "herdr-app"));
        writeFileSync(join(share, "herdr-app/keys.json"), "saved");
        symlinkSync(join(share, "herdr-app/keys.json"), join(herdr, "keys.json"));
        return "saved";
      },
    ],
    [
      "are skipped with no saved keys.json",
      ({ herdr }) => {
        writeFileSync(join(herdr, "keys.json"), "live");
        return undefined;
      },
    ],
    [
      "are skipped when Herdr's keys.json is a folder",
      ({ share, herdr }) => {
        mkdirSync(join(share, "herdr-app"));
        writeFileSync(join(share, "herdr-app/keys.json"), "saved");
        mkdirSync(join(herdr, "keys.json"));
        return undefined;
      },
    ],
  ];
  for (const [name, arrange] of keyCases) {
    posixOnly(`Herdr key conflicts ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        const jq = conflictsJq(home.bin, String.raw`one\n`);
        const stdin = arrange(home);
        yield* run.pipe(Effect.provide(host(linux, home.env)));
        const conflicts = stdin === undefined ? [] : ["  conflict  Herdr one"];
        expect(preSkills(yield* TestConsole.logLines).slice(-1 - conflicts.length)).toEqual([KEYS_OK, ...conflicts]);
        expect(existsSync(jq.stdin) ? readFileSync(jq.stdin, "utf8") : undefined).toBe(stdin);
      }),
    );
  }

  posixOnly("Herdr key conflicts are not looked for when the agent key is missing", () =>
    Effect.gen(function* () {
      const { bin, share, env, helper, herdr } = healthyHome();
      writeFileSync(helper, "");
      writeFileSync(join(herdr, "keys.json"), "live");
      mkdirSync(join(share, "herdr-app"));
      writeFileSync(join(share, "herdr-app/keys.json"), "saved");
      const jq = conflictsJq(bin, String.raw`one\n`, 1);
      yield* Effect.flip(run.pipe(Effect.provide(host(linux, env))));
      expect(preSkills(yield* TestConsole.logLines).slice(-1)).toEqual([missingKeys(herdr)]);
      expect(existsSync(jq.argv)).toBe(false);
    }),
  );

  // Capture what crosses the process boundary; real jq runs in the paired CLI smoke.
  const shadowJq = (bin: string, lines: string, { agent = 0, mine = "", mineStatus = 0 } = {}) => {
    writeFileSync(
      join(bin, "jq"),
      `#!/bin/sh
case "$1 $2" in
"-e --arg") exit ${agent} ;;
"-e -c") printf '%s\\n' "$@" >"$0.mine"; printf '${mine}'; exit ${mineStatus} ;;
"-n -r") printf '%s\\n' "$@" >"$0.argv"; cat >"$0.stdin"; printf '${lines}'; echo noise >&2; exit 5 ;;
esac
`,
    );
    return { mine: join(bin, "jq.mine"), argv: join(bin, "jq.argv"), stdin: join(bin, "jq.stdin") };
  };

  for (const agent of [0, 1]) {
    posixOnly(
      `Pi keys the layout takes are the lines jq ends, and leave doctor's status alone (agent check ${agent})`,
      () =>
        Effect.gen(function* () {
          const { home, bin, env, helper, herdr } = healthyHome();
          writeFileSync(helper, "");
          const pi = join(home, "pi");
          mkdirSync(pi);
          writeFileSync(join(pi, "keybindings.json"), "mine");
          const jq = shadowJq(bin, String.raw`one\r\ntw\000o\n\npartial`, { agent, mine: String.raw`{"a":1}\n\n` });
          const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, { ...env, PI_CODING_AGENT_DIR: pi }))));
          expect(preSkills(yield* TestConsole.logLines).slice(-4)).toEqual([
            agent === 0 ? KEYS_OK : missingKeys(herdr),
            "  shadowed  one\r",
            "  shadowed  two",
            "  shadowed  ",
          ]);
          expect(exit._tag).toBe(agent === 0 ? "Success" : "Failure");
          expect(yield* TestConsole.errorLines).toEqual([]);
          expect(readFileSync(jq.mine, "utf8")).toContain(`\n${pi}/keybindings.json\n`);
          // The person's keys on stdin, never in argv.
          expect(readFileSync(jq.stdin, "utf8")).toBe('{"a":1}');
          const argv = readFileSync(jq.argv, "utf8");
          expect(argv).not.toContain('{"a":1}');
          expect(argv).toContain(`\n${pi}/keybindings.json\n`);
          expect(argv).toContain(`\n${herdr}/keys.json\n`);
        }),
    );
  }

  // Fixture, override-read status, and the object the shadowing check receives.
  const piKeyCases: ReadonlyArray<[string, (home: string) => void, number, string]> = [
    ["are Pi's defaults when Pi has no keybindings.json", () => {}, 0, "{}"],
    [
      "are Pi's defaults when its keybindings.json is empty",
      (home) => writeFileSync(join(home, ".pi/agent/keybindings.json"), ""),
      0,
      "{}",
    ],
    [
      "are Pi's defaults when jq takes its keybindings.json for no single object",
      (home) => writeFileSync(join(home, ".pi/agent/keybindings.json"), "x"),
      4,
      "{}",
    ],
    [
      "add Pi's keybindings.json under HOME, reached through a link",
      (home) => {
        writeFileSync(join(home, "keys"), "x");
        symlinkSync(join(home, "keys"), join(home, ".pi/agent/keybindings.json"));
      },
      0,
      '{"a":1}',
    ],
  ];
  for (const [name, arrange, mineStatus, stdin] of piKeyCases) {
    posixOnly(`Pi keys ${name}`, () =>
      Effect.gen(function* () {
        const { home, bin, env, helper } = healthyHome();
        writeFileSync(helper, "");
        mkdirSync(join(home, ".pi/agent"), { recursive: true });
        arrange(home);
        const jq = shadowJq(bin, "", { mine: '{"a":1}', mineStatus });
        // Empty, as bash takes it: unset.
        yield* run.pipe(Effect.provide(host(linux, { ...env, PI_CODING_AGENT_DIR: "" })));
        expect(readFileSync(jq.stdin, "utf8")).toBe(stdin);
        expect(readFileSync(jq.argv, "utf8")).toContain(`\n${home}/.pi/agent/keybindings.json\n`);
      }),
    );
  }

  posixOnly("Pi keys are not looked for in a client install with no pi on PATH", () =>
    Effect.gen(function* () {
      const { home, bin, share, env } = healthyHome();
      writeFileSync(join(share, "install-mode"), "client\n");
      rmSync(join(bin, "pi"));
      const jq = shadowJq(bin, String.raw`one\n`);
      yield* Effect.exit(run.pipe(Effect.provide(host(linux, env))));
      expect((yield* TestConsole.logLines).slice(-4)).toEqual([KEYS_OK, ...noBackend(home)]);
      expect(existsSync(jq.argv)).toBe(false);
    }),
  );

  const hint = (newest: string, running: string) =>
    `  hint  Herdr ${newest} is downloaded (running ${running}); restart the Herdr window to apply it`;

  // Herdr's changelog CACHE and update-notes.json NOTES under HERDR, each left
  // out when undefined. herdr-app prints BANNER and exits 3, keeping its argv
  // and stdin. jq's -r runs and sort are the ones on this process's PATH, which
  // the stand-ins run under; sort then exits SORT.
  const updates = (
    { bin, herdr }: { bin: string; herdr: string },
    cache: string | undefined,
    banner: string,
    notes: string | undefined,
    sort = 0,
  ) => {
    if (cache !== undefined) writeFileSync(join(herdr, "update-notes-cache.md"), cache);
    if (notes !== undefined) writeFileSync(join(herdr, "update-notes.json"), notes);
    writeFileSync(join(bin, "herdr-app.out"), banner);
    writeFileSync(
      join(bin, "herdr-app"),
      `#!/bin/sh\nprintf '%s\\n' "$@" >"$0.argv"\ncat >"$0.stdin"\ncat "$0.out"\nexit 3\n`,
    );
    writeFileSync(join(bin, "jq"), '#!/bin/sh\n[ "$1" = -r ] && exec jq "$@"\nexit 0\n');
    writeFileSync(join(bin, "sort"), `#!/bin/sh\nsort "$@"\nexit ${sort}\n`);
    chmodSync(join(bin, "sort"), 0o755);
    return { argv: join(bin, "herdr-app.argv"), stdin: join(bin, "herdr-app.stdin") };
  };
  const CHANGELOG = "# Herdr changelog\n\n## [0.1.11] - 2026-10-31\n\n### Fixed\n- a\n\n## [0.1.9] - 2026-10-30\n";

  for (const helperOk of [true, false]) {
    posixOnly(
      `says a downloaded Herdr waits on a restart after the Herdr keys, and leaves doctor's status alone (helper ${helperOk ? "ok" : "missing"})`,
      () =>
        Effect.gen(function* () {
          const home = healthyHome();
          if (helperOk) writeFileSync(home.helper, "");
          const seen = updates(home, CHANGELOG, "herdr-app 0.1.11\n", '{"last_run": "0.1.9", "presented": []}');
          const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
          expect(preSkills(yield* TestConsole.logLines).slice(-2)).toEqual([KEYS_OK, hint("0.1.11", "0.1.9")]);
          expect(exit._tag).toBe(helperOk ? "Success" : "Failure");
          expect(yield* TestConsole.errorLines).toEqual([]);
          // herdr-app's partial stdout counts; its stdin is empty.
          expect(readFileSync(seen.argv, "utf8")).toBe("--version\n");
          expect(readFileSync(seen.stdin, "utf8")).toBe("");
        }),
    );
  }

  // Changelog, herdr-app's banner, update-notes.json, and the hint, if any.
  const updateCases: ReadonlyArray<[string, string | undefined, string, string | undefined, string | undefined]> = [
    ["is silent when the versions are equal", CHANGELOG, "0.1.11", '{"last_run":"0.1.11"}', undefined],
    ["is silent when the changelog is older", CHANGELOG, "0.1.12", '{"last_run":"0.1.12"}', undefined],
    ["is silent with no changelog", undefined, "0.1.1", '{"last_run":"0.1.1"}', undefined],
    ["is silent with no running version known", CHANGELOG, "herdr-app 1\n", undefined, undefined],
    [
      "takes a heading only at the start of a line LF begins",
      "﻿## [99]\nx ## [98]\r## [97]\n ## [96]\n## [v95]\n## [9.x]\n## [0.2]\r\n",
      "0.1",
      undefined,
      hint("0.2", "0.1"),
    ],
    [
      "orders versions as sort -V does, past a Number's digits",
      "## [9007199254740993.1]\n## [9007199254740993.01]\n",
      "herdr-app 9007199254740992.9 (build 9007199254740994.0)",
      undefined,
      hint("9007199254740993.1", "9007199254740992.9"),
    ],
    [
      "takes the binary's first dotted number",
      CHANGELOG,
      "build 7 for 0.1.1-rc.2\n0.1.0",
      undefined,
      hint("0.1.11", "0.1.1"),
    ],
    [
      "takes the version Herdr last ran when it is older",
      CHANGELOG,
      "0.1.11",
      '{"last_run":"0.1.10"}',
      hint("0.1.11", "0.1.10"),
    ],
    [
      "takes each line of last_run, NULs dropped, from each JSON value before a broken one",
      CHANGELOG,
      "",
      '{"last_run":"\\n0.1.1\\u00000\\n\\n0.1.9\\n"} {"last_run":null} {"last_run":"0.2"} {',
      hint("0.1.11", "0.1.9"),
    ],
    ["is silent when last_run's BOM sorts it after the changelog", CHANGELOG, "", '{"last_run":"﻿0.1.9"}', undefined],
    [
      "is silent when the banner has a NUL, as GNU grep matches none",
      CHANGELOG,
      "build\0 0.1.9\n",
      undefined,
      undefined,
    ],
  ];
  for (const [name, cache, banner, notes, expected] of updateCases) {
    posixOnly(`the Herdr update hint ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        updates(home, cache, banner, notes);
        yield* run.pipe(Effect.provide(host(linux, home.env)));
        expect(preSkills(yield* TestConsole.logLines).slice(-2)).toEqual(
          expected === undefined ? [MODS_OK, KEYS_OK] : [KEYS_OK, expected],
        );
      }),
    );
  }

  posixOnly("the Herdr update hint takes what sort printed before it failed, and needs sort", () =>
    Effect.gen(function* () {
      const home = healthyHome();
      writeFileSync(home.helper, "");
      updates(home, CHANGELOG, "0.1.9", undefined, 2);
      yield* run.pipe(Effect.provide(host(linux, home.env)));
      rmSync(join(home.bin, "sort"));
      // Without sort, bstack's Pi check fails; the hints leave that alone.
      yield* Effect.flip(run.pipe(Effect.provide(host(linux, home.env))));
      expect((yield* TestConsole.logLines).filter((line) => String(line).startsWith("  hint  "))).toEqual([
        hint("0.1.11", "0.1.9"),
      ]);
    }),
  );

  const lacks = (mod: string, name: string, version = "0.1.18") =>
    `  hint  Herdr's ${name} mod changed after ${version}; bercail-${mod} is bercail's copy of that one and lacks the change until bercail updates it`;
  const older = (mod: string, running: string) =>
    `  hint  bercail-${mod} is bercail's copy of Herdr 0.1.18's ${mod} mod and this Herdr is ${running}; update Herdr`;
  // Herdr's installed.json naming a main.js no shipped copy came from.
  const movedOn = (herdr: string) =>
    writeFileSync(
      join(herdr, "installed.json"),
      JSON.stringify(Object.fromEntries(["pane", "agents", "spaces"].map((m) => [m, { "main.js": "new" }]))),
    );

  posixOnly(
    "names each copy Herdr's mod moved on from, in Bash's order after the update hint, from one herdr-app run",
    () =>
      Effect.gen(function* () {
        const home = healthyHome();
        updates(home, CHANGELOG, "herdr-app 0.1.9\n", undefined);
        writeFileSync(join(home.bin, "herdr-app"), `#!/bin/sh\nprintf x >>"$0.calls"\ncat "$0.out"\nexit 3\n`);
        movedOn(home.herdr);
        const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
        expect(preSkills(yield* TestConsole.logLines).slice(-4)).toEqual([
          hint("0.1.11", "0.1.9"),
          older("spaces", "0.1.9"),
          older("agents", "0.1.9"),
          older("pane", "0.1.9"),
        ]);
        // The missing herdr-layout.sh still fails doctor.
        expect(exit._tag).toBe("Failure");
        expect(readFileSync(join(home.bin, "herdr-app.calls"), "utf8")).toBe("x");
      }),
  );

  // herdr-app's banner, whether sort is there, the copy's version, and whether
  // the hint says to update Herdr.
  const wordingCases: ReadonlyArray<[string, string, boolean, string, boolean]> = [
    ["says the copy lacks the change when Herdr is the copy's version", "herdr-app 0.1.18", true, "0.1.18", false],
    ["says the copy lacks the change when Herdr is newer", "herdr-app 0.1.20", true, "0.1.18", false],
    ["says the copy lacks the change when Herdr's version is unknown", "herdr-app", true, "0.1.18", false],
    ["says the copy lacks the change with no sort to order versions", "0.1.9", false, "0.1.18", false],
    ["orders versions as sort -V does, past a Number's digits", "9007199254740992.1", true, "9007199254740993.1", true],
  ];
  for (const [name, banner, sort, version, update] of wordingCases) {
    posixOnly(`the mod copy hint ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        updates(home, undefined, banner, undefined);
        if (!sort) rmSync(join(home.bin, "sort"));
        writeFileSync(
          join(home.herdr, "mods/bercail-spaces/mod.json"),
          JSON.stringify({ cloned_from: { name: "spaces", version, main_js: "a" } }),
        );
        writeFileSync(join(home.herdr, "installed.json"), '{"spaces":{"main.js":"new"}}');
        const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
        expect(exit._tag).toBe(sort ? "Success" : "Failure");
        const expected = update
          ? `  hint  bercail-spaces is bercail's copy of Herdr ${version}'s spaces mod and this Herdr is ${banner}; update Herdr`
          : lacks("spaces", "spaces", version);
        const tail = sort ? [] : [piOld(PI_MIN)];
        expect(preSkills(yield* TestConsole.logLines).slice(-2 - tail.length)).toEqual([KEYS_OK, expected, ...tail]);
      }),
    );
  }

  // Recorded from Herdr 0.1.18, independent of the shipped copies the doctor compares.
  const installed0118 = (changed?: "spaces" | "agents" | "pane") =>
    JSON.stringify({
      spaces: { "main.js": changed === "spaces" ? "new" : "8067902d05d475e4" },
      agents: { "main.js": changed === "agents" ? "new" : "1cf79c0c5f578fcd" },
      pane: { "main.js": changed === "pane" ? "new" : "319ae828b1629cd2" },
    });
  // Empty metadata uses the shipped copies. A missing banner means the running version is unknown.
  const metadataCases: ReadonlyArray<
    [name: string, meta: string, installed: string, hint: string | undefined, banner?: string]
  > = [
    ["is silent for each shipped copy against Herdr 0.1.18's installed mods", "", installed0118(), undefined, "0.1.18"],
    [
      "names only bercail-spaces when Herdr's spaces mod moved on from 0.1.18",
      "",
      installed0118("spaces"),
      lacks("spaces", "spaces"),
      "0.1.18",
    ],
    [
      "names only bercail-agents when Herdr's agents mod moved on from 0.1.18",
      "",
      installed0118("agents"),
      lacks("agents", "agents"),
      "0.1.18",
    ],
    [
      "advises updating an older Herdr for only the changed agents copy",
      "",
      installed0118("agents"),
      older("agents", "0.1.14"),
      "0.1.14",
    ],
    [
      "names only bercail-pane when Herdr's pane mod moved on from 0.1.18",
      "",
      installed0118("pane"),
      lacks("pane", "pane"),
      "0.1.18",
    ],
    ["is silent with no installed.json", "", "", undefined],
    [
      "treats a Unicode line separator as fingerprint data",
      '{"cloned_from":{"name":"spaces","version":"1","main_js":"a\\u2028b"}}',
      '{"spaces":{"main.js":"changed"}}',
      lacks("spaces", "spaces", "1"),
    ],
    [
      "takes the first line jq completes from mod.json, past a value it cannot read",
      '{"cloned_from":"x"}\n{"cloned_from":{"name":"up","version":"1","main_js":"a"}}\n{"cloned_from":{"name":"spaces"}}',
      '{"up":{"main.js":"b"}}',
      lacks("spaces", "up", "1"),
    ],
    [
      "is silent when a field is empty, as tabs IFS splits run together",
      '{"cloned_from":{"name":"","version":"spaces","main_js":"1"}}',
      '{"spaces":{"main.js":"b"}}',
      undefined,
    ],
    [
      "keeps the name @tsv escapes and a leading BOM",
      '{"cloned_from":{"name":"\ufeffa\\tb","version":"1","main_js":"a"}}',
      '{"\ufeffa\\\\tb":{"main.js":"\ufeffa"}}',
      lacks("spaces", "\ufeffa\\tb", "1"),
    ],
    [
      "drops installed.json's NULs and trailing line breaks, from what jq read before a broken value",
      "",
      '{"spaces":{"main.js":"8067902d\\u000005d475e4\\n\\n"}} {',
      undefined,
    ],
    [
      "compares every installed.json value's fingerprint as one",
      "",
      '{"spaces":{"main.js":"8067902d05d475e4"}} {"spaces":{"main.js":"8067902d05d475e4"}}',
      lacks("spaces", "spaces"),
    ],
  ];
  for (const [name, meta, installed, expected, banner = ""] of metadataCases) {
    posixOnly(`the mod copy hint ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        updates(home, undefined, banner, undefined);
        if (meta !== "") writeFileSync(join(home.herdr, "mods/bercail-spaces/mod.json"), meta);
        if (installed !== "") writeFileSync(join(home.herdr, "installed.json"), installed);
        yield* run.pipe(Effect.provide(host(linux, home.env)));
        expect(preSkills(yield* TestConsole.logLines).slice(-2)).toEqual(
          expected === undefined ? [MODS_OK, KEYS_OK] : [KEYS_OK, expected],
        );
      }),
    );
  }

  posixOnly("a client install has no Herdr update or mod copy hint and runs no herdr-app for one", () =>
    Effect.gen(function* () {
      const home = healthyHome();
      writeFileSync(join(home.share, "install-mode"), "client\n");
      const seen = updates(home, CHANGELOG, "0.1.9", undefined);
      movedOn(home.herdr);
      yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
      expect((yield* TestConsole.logLines).slice(-4)).toEqual([KEYS_OK, ...noBackend(home.home)]);
      expect(existsSync(seen.argv)).toBe(false);
    }),
  );

  // The canonical skill lines, in _skill_ids' order, each current at its
  // folder under SKILLS unless LINES names it.
  const skillLines = (skills: string, lines: Record<string, string> = {}, ids = SKILL_IDS) =>
    ids.map((id) => lines[id] ?? `  ok  skill ${id} [${skills}/${id}]`);
  const notCompared = (id: string) => `  ok  skill ${id} (not compared: installed from a release)`;
  // Pi's discovery link for ID under PI, as doctor_skill's second pass reports it.
  const ours = (pi: string, id: string) => `  ok  skill link for pi [${pi}/${id}]`;
  const notOurs = (pi: string, id: string) => `  warning  skill path exists but is not our symlink [${pi}/${id}]`;
  const noLink = (pi: string, id: string) => `  missing  skill link for pi [${pi}/${id}]`;
  // TREE's skills/ID/SKILL.md holding BYTES, as install.sh ships a skill.
  const shippedSkill = (tree: string, id: string, bytes: string | Uint8Array) => {
    mkdirSync(join(tree, "skills", id), { recursive: true });
    writeFileSync(join(tree, "skills", id, "SKILL.md"), bytes);
  };

  posixOnly("checks each canonical skill after the mod copy hints, not compared with no source", () =>
    Effect.gen(function* () {
      const home = healthyHome();
      writeFileSync(home.helper, "");
      updates(home, undefined, "herdr-app 0.1.9\n", undefined);
      movedOn(home.herdr);
      const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
      expect((yield* TestConsole.logLines).slice(-8 - 2 * SKILL_IDS.length)).toEqual([
        older("pane", "0.1.9"),
        ...SKILL_IDS.map(notCompared),
        ...SKILL_IDS.map((id) => notOurs(home.pi, id)),
        PI_OK,
        BRIDGE_OK,
        CLAUDE_NONE,
        EMPHASIS_OK,
        GUARD_OK,
        ...verdicts(),
      ]);
      expect(exit._tag).toBe("Success");
    }),
  );

  // Name, what each home gets, and the skill lines that differ from current;
  // a missing or stale one fails doctor.
  const skillCases: ReadonlyArray<[string, (home: ReturnType<typeof healthyHome>) => Record<string, string>]> = [
    [
      "are missing when SKILL.md is gone, a folder or a link to nothing, or the skill's folder is",
      ({ home, share, skills }) => {
        writeFileSync(join(share, "source-path"), sourceTree(join(home, "clone"), ""));
        rmSync(join(skills, "handoff/SKILL.md"));
        rmSync(join(skills, "how/SKILL.md"));
        mkdirSync(join(skills, "how/SKILL.md"));
        rmSync(join(skills, "why/SKILL.md"));
        symlinkSync(join(home, "gone"), join(skills, "why/SKILL.md"));
        rmSync(join(skills, "describe"), { recursive: true });
        return Object.fromEntries(
          ["handoff", "how", "why", "describe"].map((id) => [id, `  missing  skill ${id} at ${skills}/${id}`]),
        );
      },
    ],
    [
      "are stale when one byte differs from the source's copy, and current through a link to the same bytes",
      ({ home, share, skills }) => {
        const clone = sourceTree(join(home, "clone"), "");
        writeFileSync(join(share, "source-path"), `${clone}\n`);
        shippedSkill(clone, "bstack", Uint8Array.of(0xff, 0x0a));
        writeFileSync(join(skills, "bstack/SKILL.md"), Uint8Array.of(0xfe, 0x0a));
        shippedSkill(clone, "unslop", "unslop\n");
        writeFileSync(join(home, "unslop.md"), "unslop\n");
        rmSync(join(skills, "unslop/SKILL.md"));
        symlinkSync(join(home, "unslop.md"), join(skills, "unslop/SKILL.md"));
        shippedSkill(clone, "how", "how\n");
        return { bstack: `  stale  skill bstack (run ./install.sh from ${clone})` };
      },
    ],
    [
      "are compared with a curl install's release when no source is recorded",
      ({ share }) => {
        const release = sourceTree(join(share, "release"), "");
        shippedSkill(release, "autopilot", "new\n");
        return { autopilot: `  stale  skill autopilot (run ./install.sh from ${release})` };
      },
    ],
    [
      "are not compared when source-path names no tree, even with a release, but must be there",
      ({ share, skills }) => {
        shippedSkill(sourceTree(join(share, "release"), ""), "autopilot", "new\n");
        writeFileSync(join(share, "source-path"), "\n");
        rmSync(join(skills, "why/SKILL.md"));
        return {
          ...Object.fromEntries(SKILL_IDS.map((id) => [id, notCompared(id)])),
          why: `  missing  skill why at ${skills}/why`,
        };
      },
    ],
  ];
  for (const [name, arrange] of skillCases) {
    posixOnly(`canonical skills ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        const lines = skillLines(home.skills, arrange(home));
        const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
        expect(canonical(yield* TestConsole.logLines).slice(-7 - SKILL_IDS.length)).toEqual([
          ...lines,
          PI_OK,
          BRIDGE_OK,
          CLAUDE_NONE,
          EMPHASIS_OK,
          GUARD_OK,
          ...verdicts(),
        ]);
        expect(exit._tag).toBe(lines.some((line) => !line.startsWith("  ok  ")) ? "Failure" : "Success");
      }),
    );
  }

  // Pi's link for ID, replacing what HOME has there, to TARGET's bytes.
  const relink = ({ pi }: ReturnType<typeof healthyHome>, id: string, target: string | Buffer) => {
    rmSync(join(pi, id), { recursive: true, force: true });
    symlinkSync(target, join(pi, id));
  };
  // Invoke the system utility, not a same-named file earlier on the desk's PATH.
  const hostRealpath = ({ bin }: ReturnType<typeof healthyHome>, script = 'command -p realpath "$@"') =>
    writeFileSync(join(bin, "realpath"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  // Name, whether it needs this host's GNU realpath and byte pathnames (Linux),
  // and what each home gets: the link lines that differ from a warning.
  const linkCases: ReadonlyArray<[string, boolean, (home: ReturnType<typeof healthyHome>) => Record<string, string>]> =
    [
      [
        "are ours when realpath resolves them to the canonical folder, through a relative target, .. after a link, or a moved canonical folder",
        true,
        (home) => {
          hostRealpath(home);
          relink(home, "handoff", `${home.skills}/handoff`);
          relink(home, "bstack", "../../../.agents/skills/bstack");
          // back/../.. is HOME only where the kernel follows back first.
          mkdirSync(join(home.home, "real/inner"), { recursive: true });
          symlinkSync(join(home.home, "real/inner"), join(home.home, "back"));
          relink(home, "why", `${home.home}/back/../../.agents/skills/why`);
          mkdirSync(join(home.home, "moved"));
          cpSync(join(home.skills, "autopilot"), join(home.home, "moved/autopilot"), { recursive: true });
          rmSync(join(home.skills, "autopilot"), { recursive: true });
          symlinkSync(join(home.home, "moved/autopilot"), join(home.skills, "autopilot"));
          relink(home, "autopilot", join(home.home, "moved/autopilot"));
          return Object.fromEntries(["handoff", "bstack", "why", "autopilot"].map((id) => [id, ours(home.pi, id)]));
        },
      ],
      [
        "are ours when both name the same missing canonical folder, and missing when a parent is gone, the target or link is, or it loops",
        true,
        (home) => {
          // GNU realpath can resolve a missing final component. Exercise that answer
          // even on a host whose utility requires the final component to exist.
          hostRealpath(
            home,
            'case "$1" in */skills/describe) echo /absent/describe ;; *) command -p realpath "$@" ;; esac',
          );
          rmSync(join(home.skills, "describe"), { recursive: true });
          relink(home, "describe", `${home.skills}/describe`);
          relink(home, "how", `${home.home}/gone/how`);
          relink(home, "unslop", `${home.skills}/unslop/gone`);
          relink(home, "desk-restore", join(home.pi, "loop"));
          symlinkSync(join(home.pi, "desk-restore"), join(home.pi, "loop"));
          rmSync(join(home.pi, "unit-testing"), { recursive: true });
          return {
            describe: ours(home.pi, "describe"),
            ...Object.fromEntries(
              ["how", "unslop", "desk-restore", "unit-testing"].map((id) => [id, noLink(home.pi, id)]),
            ),
          };
        },
      ],
      [
        "only warn when they resolve elsewhere: another folder, or a hard link to the canonical path's inode",
        true,
        (home) => {
          hostRealpath(home);
          mkdirSync(join(home.home, "other"));
          relink(home, "handoff", join(home.home, "other"));
          rmSync(join(home.skills, "how"), { recursive: true });
          writeFileSync(join(home.skills, "how"), "");
          linkSync(join(home.skills, "how"), join(home.home, "hard"));
          relink(home, "how", join(home.home, "hard"));
          return {};
        },
      ],
      [
        "compare realpath's bytes: a byte name is not its U+FFFD alias",
        true,
        (home) => {
          hostRealpath(home);
          const named = (name: string, bytes: Buffer) => {
            const dir = Buffer.concat([Buffer.from(`${home.home}/${name}`), bytes]);
            mkdirSync(dir);
            writeFileSync(Buffer.concat([dir, Buffer.from("/SKILL.md")]), `${name}\n`);
            rmSync(join(home.skills, name), { recursive: true });
            symlinkSync(dir, join(home.skills, name));
            return dir;
          };
          relink(home, "why", named("why", Buffer.of(0xff)));
          named("how", Buffer.of(0xff));
          mkdirSync(`${home.home}/how�`);
          relink(home, "how", `${home.home}/how�`);
          return { why: ours(home.pi, "why") };
        },
      ],
      [
        "take realpath's output as $(...) does, NULs and last line breaks dropped, whatever its status, and empty as no answer",
        false,
        (home) => {
          writeFileSync(
            join(home.bin, "realpath"),
            "#!/bin/sh\ncase $1 in\n*/bstack) ;;\n*/.pi/*/how) printf '/same\\n'; exit 1 ;;\n*/.pi/*) printf '/same\\0\\n\\n' ;;\n*) printf '/sa\\0me\\n' ;;\nesac\n",
          );
          chmodSync(join(home.bin, "realpath"), 0o755);
          mkdirSync(join(home.home, "other"));
          for (const id of ["handoff", "how", "bstack"]) relink(home, id, join(home.home, "other"));
          relink(home, "why", join(home.home, "gone"));
          return { handoff: ours(home.pi, "handoff"), how: ours(home.pi, "how"), why: ours(home.pi, "why") };
        },
      ],
      [
        "only warn with no realpath on PATH, and are missing when they point nowhere",
        false,
        (home) => {
          relink(home, "handoff", `${home.skills}/handoff`);
          relink(home, "why", `${home.home}/gone`);
          return { why: noLink(home.pi, "why") };
        },
      ],
    ];
  for (const [name, gnu, arrange] of linkCases) {
    (gnu ? linuxOnly : posixOnly)(`Pi's skill links ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        const differ = arrange(home);
        const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
        const lines = yield* TestConsole.logLines;
        expect(lines.slice(-7 - SKILL_IDS.length)).toEqual([
          ...SKILL_IDS.map((id) => differ[id] ?? notOurs(home.pi, id)),
          PI_OK,
          BRIDGE_OK,
          CLAUDE_NONE,
          EMPHASIS_OK,
          GUARD_OK,
          ...verdicts(),
        ]);
        // A missing link fails doctor beside any other failure; a warning does not.
        const failing = lines.some((line) => /^  (missing|stale)  /.test(String(line)));
        expect(exit._tag).toBe(failing ? "Failure" : "Success");
      }),
    );
  }

  posixOnly("reads the statechart setting and skill from the same HOME when .. follows a symlink", () =>
    Effect.gen(function* () {
      const { env, home } = healthyHome();
      mkdirSync(join(home, "child"));
      mkdirSync(join(home, "elsewhere"));
      const link = join(home, "elsewhere", "link");
      symlinkSync(join(home, "child"), link);
      writeFileSync(join(home, ".config/bercail/config.toml"), `${PINS}statechart = true\n`);
      yield* Effect.exit(run.pipe(Effect.provide(host(linux, { ...env, HOME: `${link}/..` }))));
      const lines = yield* TestConsole.logLines;
      expect(lines).toContain(`  missing  skill statechart at ${link}/../.agents/skills/statechart`);
      expect(lines).toContain(noLink(`${link}/../.pi/agent/skills`, "statechart"));
    }),
  );

  // statechart = "true\n" is true to bash's $(...), as the statechart check reads it.
  for (const [setting, statechart] of [
    ["true", true],
    ['"true\\n"', true],
    ["false", false],
  ] as const) {
    posixOnly(`checks the statechart skill last only when [bstack] statechart = ${setting} turns it on`, () =>
      Effect.gen(function* () {
        const { env, helper, skills, pi, home } = healthyHome();
        writeFileSync(helper, "");
        writeFileSync(join(home, ".config/bercail/config.toml"), `${PINS}statechart = ${setting}\n`);
        yield* Effect.exit(run.pipe(Effect.provide(host(linux, env))));
        const ids = statechart ? [...SKILL_IDS, "statechart"] : SKILL_IDS;
        // Every canonical skill before any of Pi's links.
        expect((yield* TestConsole.logLines).slice(-7 - 2 * ids.length)).toEqual([
          ...ids.map((id) =>
            id === "statechart" ? `  missing  skill statechart at ${skills}/statechart` : notCompared(id),
          ),
          ...ids.map((id) => (id === "statechart" ? noLink(pi, id) : notOurs(pi, id))),
          PI_OK,
          BRIDGE_OK,
          CLAUDE_NONE,
          EMPHASIS_OK,
          GUARD_OK,
          ...verdicts(),
        ]);
      }),
    );
  }

  // doctor_omarchy_integration's two lines.
  const HYPR_OK = "  ok  hypr SUPER+ALT+RETURN launches the Herdr app";
  const HYPR_OPTIONAL = "  optional  hypr SUPER+ALT+RETURN Herdr app binding (not configured)";
  // HOME's NAME under .config/hypr holding BYTES, and an executable NAME in BIN
  // that leaves a mark in HOME if anything runs it.
  const hypr = (home: string, name: string, bytes: string | Uint8Array, mode = 0o644) => {
    mkdirSync(join(home, ".config/hypr"), { recursive: true });
    writeFileSync(join(home, ".config/hypr", name), bytes, { mode });
  };
  const trap = (home: string, bin: string, name: string, mode = 0o755) =>
    writeFileSync(join(bin, name), `#!/bin/sh\n: >'${home}/ran'\n`, { mode });
  type Arranged = { env?: Record<string, string>; system?: boolean; after?: () => void };
  // Name, what each home gets, and the line after Pi's links, if any.
  const hyprCases: ReadonlyArray<[string, (home: ReturnType<typeof healthyHome>) => Arranged, string?]> = [
    [
      "say nothing on plain Linux, where each Omarchy and Hyprland path is something else",
      ({ home, bin }) => {
        mkdirSync(join(home, ".config/hypr/bindings.conf"), { recursive: true });
        mkdirSync(join(home, ".local/share"), { recursive: true });
        writeFileSync(join(home, ".local/share/omarchy"), "");
        symlinkSync(join(home, "gone"), join(home, ".config/hypr/hyprland.lua"));
        mkdirSync(join(bin, "omarchy"));
        return { env: { OMARCHY_PATH: join(home, ".zshrc") } };
      },
    ],
    [
      "suggest the binding with only Omarchy's system install, and never clear a failure",
      ({ helper }) => {
        rmSync(helper);
        return { system: true };
      },
      HYPR_OPTIONAL,
    ],
    [
      "suggest the binding with Omarchy's folder in HOME",
      ({ home }) => {
        mkdirSync(join(home, ".local/share/omarchy"), { recursive: true });
        return {};
      },
      HYPR_OPTIONAL,
    ],
    [
      "suggest the binding with OMARCHY_PATH a folder, Omarchy's bindings file unread",
      ({ home }) => {
        mkdirSync(join(home, "omarchy/config/hypr"), { recursive: true });
        writeFileSync(join(home, "omarchy/config/hypr/bindings.conf"), "herdr-app");
        return { env: { OMARCHY_PATH: join(home, "omarchy") } };
      },
      HYPR_OPTIONAL,
    ],
    [
      "expand a leading ~/ in the Omarchy PATH probe without normalizing its suffix",
      ({ home, bin }) => {
        const tools = join(home, "tools");
        mkdirSync(tools);
        trap(home, tools, "omarchy");
        return { env: { PATH: `~/tools:${bin}` } };
      },
      HYPR_OPTIONAL,
    ],
    [
      "detect a non-executable omarchy on PATH, as Bash command -v does",
      ({ home, bin }) => {
        trap(home, bin, "omarchy", 0o600);
        return {};
      },
      HYPR_OPTIONAL,
    ],
    [
      "report optional when grep cannot inspect the bindings file",
      ({ home, bin }) => {
        hypr(home, "bindings.lua", "herdr-app");
        rmSync(join(bin, "grep"));
        return {};
      },
      HYPR_OPTIONAL,
    ],
    [
      "suggest the binding with omarchy on PATH, and never run it",
      ({ home, bin }) => {
        trap(home, bin, "omarchy");
        return {};
      },
      HYPR_OPTIONAL,
    ],
    [
      "suggest the binding with only hyprland.lua or hyprland.conf, which are never read for it",
      ({ home }) => {
        writeFileSync(join(home, "main"), "herdr-app");
        hypr(home, "hyprland.conf", "herdr-app");
        symlinkSync(join(home, "main"), join(home, ".config/hypr/hyprland.lua"));
        return {};
      },
      HYPR_OPTIONAL,
    ],
    [
      "take bindings.lua over bindings.conf, even when it cannot be read",
      ({ home }) => {
        hypr(home, "bindings.lua", "", 0);
        hypr(home, "bindings.conf", "herdr-app");
        return {};
      },
      HYPR_OPTIONAL,
    ],
    [
      "never read a bindings.conf that is no regular file, such as a FIFO",
      ({ home }) => {
        const fifo = join(home, ".config/hypr/bindings.conf");
        mkdirSync(dirname(fifo), { recursive: true });
        execFileSync("mkfifo", [fifo]);
        // Whoever opens it to read gets herdr-app, and doctor must not.
        const writer = spawn("sh", ["-c", 'printf herdr-app >"$0"', fifo], { stdio: "ignore" });
        return { system: true, after: () => writer.kill() };
      },
      HYPR_OPTIONAL,
    ],
    [
      "find herdr-app in bindings.lua through a link, in a comment among bytes that are no text",
      ({ home }) => {
        writeFileSync(join(home, "keys"), Buffer.concat([Buffer.of(0xff, 0), Buffer.from("-- herdr-app")]));
        mkdirSync(join(home, ".config/hypr"), { recursive: true });
        symlinkSync(join(home, "keys"), join(home, ".config/hypr/bindings.lua"));
        return {};
      },
      HYPR_OK,
    ],
    [
      "read bindings.conf when bindings.lua is no file",
      ({ home }) => {
        mkdirSync(join(home, ".config/hypr/bindings.lua"), { recursive: true });
        hypr(home, "bindings.conf", "bind = SUPER ALT, RETURN, exec, herdr-app\n");
        return {};
      },
      HYPR_OK,
    ],
    [
      "want herdr-app exactly as written, case and hyphen",
      ({ home }) => {
        hypr(home, "bindings.conf", "Herdr-App HERDR-APP herdr_app herdr-ap\np");
        return {};
      },
      HYPR_OPTIONAL,
    ],
  ];
  for (const [name, arrange, line] of hyprCases) {
    posixOnly(`Hyprland's Herdr binding checks ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        writeFileSync(join(home.bin, "grep"), '#!/bin/sh\ncommand -p grep "$@"\n', { mode: 0o755 });
        trap(home.home, home.bin, "hyprctl");
        const { env = {}, system = false, after } = arrange(home);
        const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, { ...home.env, ...env }, system))));
        after?.();
        const lines = yield* TestConsole.logLines;
        // With no grep, the templates are not provably bstack's either.
        const templates = existsSync(join(home.bin, "grep"))
          ? []
          : TEMPLATES.map((name) => yours(home.templates, name));
        expect(lines.slice(-9 - templates.length)).toEqual([
          ...(line === undefined ? [notOurs(home.pi, "unit-testing")] : []),
          notOurs(home.pi, "describe"),
          ...(line === undefined ? [] : [line]),
          PI_OK,
          BRIDGE_OK,
          CLAUDE_NONE,
          EMPHASIS_OK,
          ...templates,
          GUARD_OK,
          ...verdicts(),
        ]);
        expect(existsSync(join(home.home, "ran"))).toBe(false);
        expect(exit._tag).toBe(lines.includes("  missing  herdr-layout.sh") ? "Failure" : "Success");
      }),
    );
  }

  // Hyprland and Omarchy everywhere bash's own check would find them.
  const omarchyHome = () => {
    const home = healthyHome();
    writeFileSync(home.helper, "");
    hypr(home.home, "bindings.conf", "herdr-app");
    mkdirSync(join(home.home, ".local/share/omarchy"), { recursive: true });
    return home;
  };

  posixOnly("Hyprland's Herdr binding is not checked on macOS", () =>
    Effect.gen(function* () {
      const { env } = omarchyHome();
      yield* run.pipe(Effect.provide(host(macos, env)));
      expect((yield* TestConsole.logLines).filter((line) => String(line).includes("hypr"))).toEqual([]);
    }),
  );

  posixOnly("Hyprland's Herdr binding is not checked on a client install", () =>
    Effect.gen(function* () {
      const { env, share } = omarchyHome();
      writeFileSync(join(share, "install-mode"), "client\n");
      yield* Effect.exit(run.pipe(Effect.provide(host(linux, env, true))));
      expect((yield* TestConsole.logLines).filter((line) => String(line).includes("hypr"))).toEqual([]);
    }),
  );

  // pi --version prints OUT, and ERR on stderr, and exits STATUS.
  const piPrints = (bin: string, out: string | Uint8Array, err = "", status = 0) =>
    piSays(bin, "version", out, err, status);
  // pi's argv when it lists the bridge's models after --version, then when
  // the healthy home's verdicts also ask for the OpenAI login.
  const LIST = `--offline\n-e\n${PIN}\n--list-models\n`;
  const LISTED = `--version\n${LIST}`;
  const auth = (provider: string) => `auth\ncheck\n--provider\n${provider}\n--no-refresh\n--json\n`;
  const ASKED = LISTED + auth("openai");
  // Name, what each home gets, and the Pi line before the notice; any but ok fails doctor.
  const piCases: ReadonlyArray<[string, (home: ReturnType<typeof healthyHome>) => void, string]> = [
    [
      "is ok at the minimum, the line breaks $(...) drops gone from its banner",
      ({ bin }) => piPrints(bin, `${PI_MIN}\n\n`),
      `  ok  pi ${PI_MIN}`,
    ],
    [
      "is ok by the first dotted number of a banner of lines, whatever pi's status, a CR kept",
      ({ bin }) => piPrints(bin, `Pi 2\r\nv${PI_MIN}-beta (node 26.1.0)\n`, "", 3),
      `  ok  pi Pi 2\r\nv${PI_MIN}-beta (node 26.1.0)`,
    ],
    [
      "is old when that first number is older, whatever follows it",
      ({ bin }) => piPrints(bin, `pi 0.0 (wants ${PI_MIN})\n`),
      piOld(`pi 0.0 (wants ${PI_MIN})`),
    ],
    [
      "is old with a leading zero, which sort -V puts before the same number",
      ({ bin }) => piPrints(bin, `0${PI_MIN}\n`),
      piOld(`0${PI_MIN}`),
    ],
    [
      "is old with no dotted number on stdout, whatever stderr says",
      ({ bin }) => piPrints(bin, "pi 2\n", PI_MIN),
      piOld("pi 2"),
    ],
    [
      "is old when its output holds a NUL, as grep takes it for binary, and the NUL drops from the line",
      ({ bin }) => piPrints(bin, Buffer.from(`${PI_MIN}\0x\n`)),
      piOld(`${PI_MIN}x`),
    ],
    [
      "keeps a leading BOM in the line, as $(...) does",
      ({ bin }) => piPrints(bin, `\uFEFF${PI_MIN}\n`),
      `  ok  pi \uFEFF${PI_MIN}`,
    ],
    [
      "does not certify malformed UTF-8, even with a dotted number after the bad byte",
      ({ bin }) => piPrints(bin, Buffer.concat([Buffer.of(0xff), Buffer.from(` ${PI_MIN}\n`)])),
      piOld(`\uFFFD ${PI_MIN}`),
    ],
    [
      "is old with no sort on PATH to order it",
      ({ bin }) => {
        piPrints(bin, `${PI_MIN}\n`);
        rmSync(join(bin, "sort"));
      },
      piOld(PI_MIN),
    ],
    [
      "takes sort -V's verdict on the minimum and the version as written, never as a Number",
      ({ bin }) => {
        piPrints(bin, "1.5.18446744073709551617\n");
        writeFileSync(
          join(bin, "sort"),
          `#!/bin/sh\n[ "$*" = -V ] && [ "$(cat)" = "$(printf '${PI_MIN}\\n1.5.18446744073709551617')" ] && echo 1.5.18446744073709551617 || echo ${PI_MIN}\n`,
        );
      },
      piOld("1.5.18446744073709551617"),
    ],
  ];
  for (const [name, arrange, line] of piCases) {
    posixOnly(`bstack's Pi ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        arrange(home);
        const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
        const ok = line.startsWith("  ok  ");
        expect((yield* TestConsole.logLines).slice(ok ? -8 : -7)).toEqual([
          notOurs(home.pi, "describe"),
          line,
          BRIDGE_OK,
          CLAUDE_NONE,
          EMPHASIS_OK,
          GUARD_OK,
          ...verdicts(ok),
        ]);
        expect(exit._tag).toBe(ok ? "Success" : "Failure");
        // One --version run, for both the verdict and the line; an old Pi's bridge is still checked.
        expect(readFileSync(join(home.bin, "pi.argv"), "utf8")).toBe(ASKED);
      }),
    );
  }

  posixOnly("bstack's Pi is missing after the dependency line says so, both failures, and Claude goes unasked", () =>
    Effect.gen(function* () {
      const { bin, env, helper, home } = healthyHome();
      writeFileSync(helper, "");
      rmSync(join(bin, "pi"));
      trap(home, bin, "claude");
      const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, env))));
      const lines = yield* TestConsole.logLines;
      expect(lines).toContain("  missing  pi (the desk agent; mise use -g pi)");
      expect(lines.slice(-1)).toEqual(["  missing  pi (bercail bstack setup)"]);
      expect(exit._tag).toBe("Failure");
      expect(existsSync(join(home, "ran"))).toBe(false);
    }),
  );

  posixOnly("bstack's Pi is checked on a full macOS install, and never run on a client install", () =>
    Effect.gen(function* () {
      const full = healthyHome();
      writeFileSync(full.helper, "");
      yield* run.pipe(Effect.provide(host(macos, full.env)));
      expect((yield* TestConsole.logLines).slice(-7)).toEqual([
        PI_OK,
        BRIDGE_OK,
        CLAUDE_NONE,
        EMPHASIS_OK,
        GUARD_OK,
        ...verdicts(),
      ]);
      const client = healthyHome();
      writeFileSync(join(client.share, "install-mode"), "client\n");
      trap(client.home, client.bin, "pi");
      trap(client.home, client.bin, "claude");
      yield* Effect.exit(run.pipe(Effect.provide(host(linux, client.env))));
      expect((yield* TestConsole.logLines).slice(-3)).toEqual(noBackend(client.home));
      expect(existsSync(join(client.home, "ran"))).toBe(false);
    }),
  );

  // Pi's user settings.json in DIR, TEXT.
  const piSettings = (dir: string, text: string | Uint8Array) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "settings.json"), text);
  };
  // Fixture, expected bridge result, and whether the declaration permits a model probe.
  const bridgeCases: ReadonlyArray<
    [string, (home: ReturnType<typeof healthyHome>) => Record<string, string> | void, boolean, boolean]
  > = [
    [
      "is ok on a later row whose first field follows blanks, with no line break at the end",
      ({ bin }) => piSays(bin, "models", "provider model\n \t claude-bridge\tclaude-opus"),
      true,
      true,
    ],
    [
      "takes a package's source",
      ({ home }) =>
        piSettings(join(home, ".pi/agent"), JSON.stringify({ packages: [{ source: PIN, extensions: [] }] })),
      true,
      true,
    ],
    [
      "leaves settings that are not an object to Pi",
      ({ home }) => piSettings(join(home, ".pi/agent"), "[1]"),
      true,
      true,
    ],
    [
      "takes jq -e's verdict on the last of several JSON values, failing",
      ({ home }) => piSettings(join(home, ".pi/agent"), `{"packages":["${PIN}"]}\n{}`),
      false,
      false,
    ],
    [
      "takes jq -e's verdict on the last of several JSON values, passing",
      ({ home }) => piSettings(join(home, ".pi/agent"), '{}\n"x"'),
      true,
      true,
    ],
    [
      "is missing when jq cannot read the settings to the end",
      ({ home }) => piSettings(join(home, ".pi/agent"), `{"packages":["${PIN}"]} {`),
      false,
      false,
    ],
    ["is missing with no settings file", ({ home }) => rmSync(join(home, ".pi/agent/settings.json")), false, false],
    [
      "is missing when the settings hold another version",
      ({ home }) =>
        piSettings(join(home, ".pi/agent"), JSON.stringify({ packages: [PIN.replace(/@[^@]*$/, "@0.0.1")] })),
      false,
      false,
    ],
    ["is missing with no jq", ({ bin }) => rmSync(join(bin, "jq")), false, false],
    [
      "reads PI_CODING_AGENT_DIR where the kernel resolves .. after a link",
      ({ home }) => {
        rmSync(join(home, ".pi/agent/settings.json"));
        mkdirSync(join(home, "real/inner"), { recursive: true });
        symlinkSync(join(home, "real/inner"), join(home, "link"));
        piSettings(join(home, "real/agent"), JSON.stringify({ packages: [PIN] }));
        return { PI_CODING_AGENT_DIR: `${home}/link/../agent` };
      },
      true,
      true,
    ],
    [
      "is missing when pi --list-models fails, whatever it lists",
      ({ bin }) => piSays(bin, "models", "claude-bridge secret\n", "", 1),
      false,
      true,
    ],
    [
      "drops NULs from the table, as $(...) does",
      ({ bin }) => piSays(bin, "models", Buffer.from("claude-\0bridge secret\n")),
      true,
      true,
    ],
    [
      "takes only spaces and tabs for blanks, and never stderr",
      ({ bin }) =>
        piSays(
          bin,
          "models",
          Buffer.concat([
            Buffer.from("﻿claude-bridge\nclaude-bridge\r\n\vclaude-bridge\n\fclaude-bridge\n claude-bridge\n"),
            Buffer.from([0xa0]),
            Buffer.from("claude-bridge\n claude-bridge\nclaude-bridgex\nx claude-bridge secret\n"),
          ]),
          "claude-bridge\n",
        ),
      false,
      true,
    ],
  ];
  for (const [name, arrange, ok, listed] of bridgeCases) {
    posixOnly(`bstack's Pi bridge ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        const real = execFileSync("sh", ["-c", "command -v jq"], { encoding: "utf8" }).trim();
        symlinkSync(real, join(home.bin, "jq.real"));
        // Apply real jq semantics to settings only. The argv log must not contain settings contents.
        writeFileSync(
          join(home.bin, "jq"),
          `#!/bin/sh\ncase "$*" in *settings.json) printf '%s|' "$@" >>"$0.argv"; echo >>"$0.argv"; exec "$0.real" "$@";; esac\n`,
        );
        piSettings(join(home.home, ".pi/agent"), JSON.stringify({ packages: ["secret", PIN] }));
        const env: Record<string, string> = { ...home.env, ...arrange(home) };
        const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, env))));
        const lines = yield* TestConsole.logLines;
        // Without jq no login is ready, and Pi is not asked.
        const jq = existsSync(join(home.bin, "jq"));
        const tail = jq ? verdicts(ok) : [NO_CLAUDE, ...NONE_READY];
        expect(lines.slice(-5 - tail.length)).toEqual([
          PI_OK,
          ok ? BRIDGE_OK : BRIDGE_MISSING,
          CLAUDE_NONE,
          EMPHASIS_OK,
          GUARD_OK,
          ...tail,
        ]);
        expect(lines.filter((line) => /secret|claude-opus/.test(String(line)))).toEqual([]);
        expect(exit._tag).toBe(ok && jq ? "Success" : "Failure");
        expect(readFileSync(join(home.bin, "pi.argv"), "utf8")).toBe(
          // Unlisted for the bridge, the catalog waits for GPT's verdict.
          listed ? ASKED : `--version\n${jq ? auth("openai") + LIST : ""}`,
        );
        const dir = env.PI_CODING_AGENT_DIR ?? `${home.home}/.pi/agent`;
        if (existsSync(join(home.bin, "jq"))) {
          const args = readFileSync(join(home.bin, "jq.argv"), "utf8").trimEnd().split("\n");
          expect(args).toHaveLength(1);
          expect(args[0]).toContain(`${dir}/settings.json|`);
          expect(args[0]).not.toContain("secret");
        }
      }),
    );
  }

  const LOGIN = '{"loggedIn":true,"authMethod":"claude.ai","email":"synthetic@example.invalid"}\n';
  // Name, what claude auth status --json prints and its status, what else the
  // home gets (false: claude never starts), the line and any earlier failure.
  const claudeCases: ReadonlyArray<
    [string, string | Uint8Array, number, (home: ReturnType<typeof healthyHome>) => boolean | void, string, boolean?]
  > = [
    ["is ok for a claude.ai login", LOGIN, 0, () => {}, CLAUDE_OK],
    [
      "is ok for an OAuth token, jq -e taking the last JSON value of claude's bytes as written",
      Buffer.from('\uFEFF{"loggedIn":false}\r\n{"loggedIn":true,"authMethod":"oauth_token","org":"synthetic-é"}'),
      0,
      () => {},
      CLAUDE_OK,
    ],
    [
      "is asked though Pi is old and its bridge missing",
      LOGIN,
      0,
      ({ bin }) => {
        piPrints(bin, "pi 0.0\n");
        piSays(bin, "models", "", "", 1);
      },
      CLAUDE_OK,
      true,
    ],
    ["has none for an API key login", '{"loggedIn":true,"authMethod":"api_key"}', 0, () => {}, CLAUDE_NONE],
    ["has none when logged out", '{"loggedIn":false,"authMethod":"claude.ai"}', 0, () => {}, CLAUDE_NONE],
    ["has none when claude exits non-zero, whatever it prints", LOGIN, 1, () => {}, CLAUDE_NONE],
    ["has none when the last status is logged out", `${LOGIN}{"loggedIn":false}`, 0, () => {}, CLAUDE_NONE],
    ["has none for empty output", "", 0, () => {}, CLAUDE_NONE],
    ["has none for output that is no JSON", '{"loggedIn":true,', 0, () => {}, CLAUDE_NONE],
    [
      "has none when claude cannot start",
      LOGIN,
      0,
      ({ bin }) => {
        writeFileSync(join(bin, "claude"), "#!/nonexistent/sh\n");
        return false;
      },
      CLAUDE_NONE,
    ],
    [
      "has none when jq cannot start",
      LOGIN,
      0,
      ({ bin }) => writeFileSync(join(bin, "jq"), "#!/nonexistent/sh\n"),
      CLAUDE_NONE,
      true,
    ],
    [
      "has none with no jq, and claude never starts",
      LOGIN,
      0,
      ({ bin }) => {
        rmSync(join(bin, "jq"));
        return false;
      },
      CLAUDE_NONE,
      true,
    ],
    [
      "has none with no claude",
      LOGIN,
      0,
      ({ bin }) => {
        rmSync(join(bin, "claude"));
        return false;
      },
      CLAUDE_NONE,
    ],
  ];
  for (const [name, out, status, arrange, line, priorFailure = false] of claudeCases) {
    posixOnly(`Claude auth ${name}, and leaves doctor's status alone`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        const { bin } = home;
        writeFileSync(home.helper, "");
        // claude logs its argv, whether each Anthropic variable is set and
        // whether the canaries kept their values (never a value), prints OUT
        // and a secret on stderr, and exits STATUS.
        writeFileSync(join(bin, "claude.out"), out);
        writeFileSync(
          join(bin, "claude"),
          `#!/bin/sh\nprintf '%s\\n' "$@" >"$0.argv"\n` +
            `printf '%s\\n' "key \${ANTHROPIC_API_KEY+set}" "url \${ANTHROPIC_BASE_URL+set}" "token \${ANTHROPIC_AUTH_TOKEN+set}" ` +
            `"model $([ "$ANTHROPIC_MODEL" = kept-model ] && echo kept)" "canary $([ "$BERCAIL_CANARY" = kept ] && echo kept)" >"$0.vars"\n` +
            `cat "$0.out"\necho synthetic-stderr >&2\nexit ${status}\n`,
          { mode: 0o755 },
        );
        // The real jq judges claude's stdout, its argv and stdin logged; the
        // other checks, OpenAI's login among them, keep the stand-in's yes.
        const real = execFileSync("sh", ["-c", "command -v jq"], { encoding: "utf8" }).trim();
        symlinkSync(real, join(bin, "jq.real"));
        writeFileSync(
          join(bin, "jq"),
          `#!/bin/sh\ncase "$#:$1:$2" in 2:-e:*loggedIn*) printf '%s\\n' "$@" >"$0.argv"; cat >"$0.stdin"; exec "$0.real" "$@" <"$0.stdin";; esac\n`,
        );
        const starts = arrange(home) !== false;
        // bercail's environment: synthetic, with PATH for the stand-in's shell.
        const vars = Object.freeze({
          PATH: process.env.PATH ?? "",
          ANTHROPIC_API_KEY: "synthetic-key",
          ANTHROPIC_BASE_URL: "https://synthetic.invalid",
          ANTHROPIC_AUTH_TOKEN: "",
          ANTHROPIC_MODEL: "kept-model",
          BERCAIL_CANARY: "kept",
        });
        const doctor = run.pipe(Effect.provideService(Env, stringEnv(vars)), Effect.provide(host(linux, home.env)));
        const exit = yield* Effect.exit(doctor);
        const lines = yield* earlier;
        expect(lines.slice(-3)).toEqual([line, EMPHASIS_OK, GUARD_OK]);
        expect(lines.filter((text) => /synthetic|example\.invalid/.test(String(text)))).toEqual([]);
        expect(vars).toMatchObject({ ANTHROPIC_API_KEY: "synthetic-key", ANTHROPIC_AUTH_TOKEN: "" });
        expect(process.env.BERCAIL_CANARY).toBeUndefined();
        if (starts) {
          expect(readFileSync(join(bin, "claude.argv"), "utf8")).toBe("auth\nstatus\n--json\n");
          expect(readFileSync(join(bin, "claude.vars"), "utf8")).toBe("key \nurl \ntoken \nmodel kept\ncanary kept\n");
        } else {
          expect(existsSync(join(bin, "claude.argv"))).toBe(false);
        }
        // jq -e reads exactly claude's bytes on stdin, its filter its only argument.
        if (line === CLAUDE_OK || existsSync(join(bin, "jq.argv"))) {
          const args = readFileSync(join(bin, "jq.argv"), "utf8").trimEnd().split("\n");
          expect(args).toHaveLength(2);
          expect(args[0]).toBe("-e");
          expect(args[1]).not.toMatch(/synthetic|example\.invalid/);
          expect(readFileSync(join(bin, "jq.stdin"))).toEqual(Buffer.from(out));
        }
        expect(exit._tag).toBe(priorFailure ? "Failure" : "Success");
      }),
    );
  }

  for (const [key, value] of [
    ["CLAUDE_CONFIG_DIR", "profile-\uFFFD"],
    ["__proto__", "fixture"],
  ] as const) {
    posixOnly(`login checks do not inspect another profile when ${key} cannot be forwarded faithfully`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        trap(home.home, home.bin, "claude");
        pinned(home.home, PINS.replace(/^gpt.*\n/m, ""));
        yield* run.pipe(Effect.provideService(Env, stringEnv({ [key]: value })), Effect.provide(host(linux, home.env)));
        // Nor are the logins and models behind the verdicts.
        expect((yield* TestConsole.logLines).slice(-4)).toEqual([
          CLAUDE_NONE,
          EMPHASIS_OK,
          GUARD_OK,
          "  unchecked  bstack logins and models: this environment cannot reach Pi unchanged",
        ]);
        expect(readFileSync(join(home.bin, "pi.argv"), "utf8")).toBe(LISTED);
        expect(existsSync(join(home.home, "ran"))).toBe(false);
      }),
    );
  }

  // Name, what each home gets beside its deployed profile, and the lines from
  // the Claude login's to the notice; a missing one fails doctor.
  const profileCases: ReadonlyArray<
    [string, (home: ReturnType<typeof healthyHome>) => { env?: Record<string, string>; lines: ReadonlyArray<string> }]
  > = [
    [
      "names every file in doctor_bstack's order when none is deployed, and has no pi-emphasis",
      ({ share }) => {
        rmSync(join(share, "pi"), { recursive: true });
        return { lines: [CLAUDE_NONE, ...bstackProfileFiles.map((rel) => noProfile(share, rel))] };
      },
    ],
    [
      "follows links to files, names a folder and a dangling link in order, and has pi-emphasis beside them",
      ({ home, share }) => {
        const pi = join(share, "pi");
        writeFileSync(join(home, "elsewhere"), "");
        for (const rel of ["instructions.md", EMPHASIS]) {
          rmSync(join(pi, rel));
          symlinkSync(join(home, "elsewhere"), join(pi, rel));
        }
        rmSync(join(pi, "models"));
        mkdirSync(join(pi, "models"));
        rmSync(join(pi, "extensions/guard.ts"));
        symlinkSync(join(home, "gone"), join(pi, "extensions/guard.ts"));
        rmSync(join(pi, "agents/bstack-headless.md"));
        return {
          lines: [
            CLAUDE_NONE,
            noProfile(share, "agents/bstack-headless.md"),
            noProfile(share, "extensions/guard.ts"),
            noProfile(share, "models"),
            EMPHASIS_OK,
          ],
        };
      },
    ],
    [
      "has no pi-emphasis when its index.ts is a folder",
      ({ share }) => {
        rmSync(join(share, "pi", EMPHASIS));
        mkdirSync(join(share, "pi", EMPHASIS));
        return { lines: [CLAUDE_NONE, noProfile(share, EMPHASIS)] };
      },
    ],
    [
      "is checked beside an old Pi and a missing bridge, whose failures pi-emphasis does not clear",
      ({ bin }) => {
        piPrints(bin, "pi 0.0\n");
        piSays(bin, "models", "", "", 1);
        return { lines: [piOld("pi 0.0"), BRIDGE_MISSING, CLAUDE_NONE, EMPHASIS_OK] };
      },
    ],
    [
      "is under HOME as spelled, .. after a link left to the kernel, never PI_CODING_AGENT_DIR or XDG_DATA_HOME",
      ({ home, share }) => {
        mkdirSync(join(home, "inner"));
        mkdirSync(join(home, "alias"));
        symlinkSync(join(home, "inner"), join(home, "alias/back"));
        mkdirSync(join(home, "agent/pi"), { recursive: true });
        mkdirSync(join(home, "xdg/bercail/pi"), { recursive: true });
        rmSync(join(share, "pi/review.json"));
        writeFileSync(join(home, "agent/pi/review.json"), "");
        writeFileSync(join(home, "xdg/bercail/pi/review.json"), "");
        const spelled = `${home}/alias/back/..`;
        return {
          env: { HOME: spelled, PI_CODING_AGENT_DIR: join(home, "agent"), XDG_DATA_HOME: join(home, "xdg") },
          lines: [CLAUDE_NONE, noProfile(`${spelled}/.local/share/bercail`, "review.json"), EMPHASIS_OK],
        };
      },
    ],
    [
      "takes the revision from the packaged lib/deps.json, with no jq to read it",
      ({ bin }) => {
        rmSync(join(bin, "jq"));
        return { lines: [BRIDGE_MISSING, CLAUDE_NONE, EMPHASIS_OK] };
      },
    ],
  ];
  for (const [name, arrange] of profileCases) {
    posixOnly(`bstack's Pi profile ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        const { env = {}, lines } = arrange(home);
        const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, { ...home.env, ...env }))));
        const all = yield* earlier;
        expect(all.slice(-1 - lines.length)).toEqual([...lines, GUARD_OK]);
        expect(exit._tag).toBe(lines.some((line) => /^  (missing|old)  /.test(line)) ? "Failure" : "Success");
      }),
    );
  }

  // root reads a file of mode 000.
  it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "bstack's Pi profile counts files it cannot read as deployed, reading none",
    () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        for (const rel of bstackProfileFiles) {
          chmodSync(join(home.share, "pi", rel), 0);
        }
        yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
        // Deployed, so only the models it cannot read are stale.
        expect((yield* TestConsole.logLines).slice(-5)).toEqual([
          CLAUDE_NONE,
          EMPHASIS_OK,
          GUARD_OK,
          STALE_MODELS,
          ...verdicts(false),
        ]);
      }),
  );

  // Name, what each home gets beside its managed templates, and the lines from
  // pi-emphasis's to the notice; a missing or old one fails doctor, yours never.
  const templateCases: ReadonlyArray<
    [string, (home: ReturnType<typeof healthyHome>) => { env?: Record<string, string>; lines: ReadonlyArray<string> }]
  > = [
    [
      "names each one missing in doctor_bstack's order when none is deployed",
      ({ templates }) => {
        rmSync(templates, { recursive: true });
        return { lines: [EMPHASIS_OK, ...TEMPLATES.map((name) => noTemplate(templates, name))] };
      },
    ],
    [
      "names a folder and a dangling link, and a file without the marker as yours",
      ({ home, templates }) => {
        const [builder, judge, autopilot] = TEMPLATES.map((name) => join(templates, name));
        rmSync(builder!);
        mkdirSync(builder!);
        rmSync(judge!);
        symlinkSync(join(home, "gone"), judge!);
        writeFileSync(autopilot!, '#!/bin/sh\ntouch "$HOME/ran"\n# synthetic\n');
        return {
          lines: [
            EMPHASIS_OK,
            noTemplate(templates, TEMPLATES[0]!),
            noTemplate(templates, TEMPLATES[1]!),
            yours(templates, TEMPLATES[2]!),
          ],
        };
      },
    ],
    [
      "takes the literal marker anywhere in a file a link reaches, and yours does not fail",
      ({ home, templates }) => {
        writeFileSync(join(home, "elsewhere"), `synthetic\nx${MARKER}y\n`);
        rmSync(join(templates, TEMPLATES[0]!));
        symlinkSync(join(home, "elsewhere"), join(templates, TEMPLATES[0]!));
        writeFileSync(join(templates, TEMPLATES[1]!), "Managed by bercail (bstack)\n");
        writeFileSync(join(templates, TEMPLATES[2]!), "managed by bercail bstack\n");
        return { lines: [EMPHASIS_OK, yours(templates, TEMPLATES[1]!), yours(templates, TEMPLATES[2]!)] };
      },
    ],
    [
      "is checked beside an old Pi, whose failure yours does not clear",
      ({ bin, templates }) => {
        piPrints(bin, "pi 0.0\n");
        writeFileSync(join(templates, TEMPLATES[2]!), "");
        return {
          lines: [piOld("pi 0.0"), BRIDGE_OK, CLAUDE_NONE, EMPHASIS_OK, yours(templates, TEMPLATES[2]!)],
        };
      },
    ],
    [
      "take the configured grep's status for the fixed marker in each path, its output never shown",
      ({ bin, templates }) => {
        writeFileSync(join(bin, "grep.argv"), "");
        writeFileSync(
          join(bin, "grep"),
          '#!/bin/sh\nprintf "%s\\n" "$@" >>"$0.argv"\necho synthetic; echo synthetic >&2\ncase "$3" in *autopilot.md) exit 1 ;; esac\n',
          { mode: 0o755 },
        );
        for (const name of TEMPLATES) {
          writeFileSync(join(templates, name), "");
        }
        return { lines: [EMPHASIS_OK, yours(templates, TEMPLATES[2]!)] };
      },
    ],
    [
      "reports each as yours with no grep on PATH",
      ({ bin, templates }) => {
        rmSync(join(bin, "grep"));
        return { lines: [EMPHASIS_OK, ...TEMPLATES.map((name) => yours(templates, name))] };
      },
    ],
    [
      "are under XDG_CONFIG_HOME as spelled, .. after a link left to the kernel",
      ({ home, templates }) => {
        mkdirSync(join(home, "inner"));
        mkdirSync(join(home, "alias"));
        symlinkSync(join(home, "inner"), join(home, "alias/back"));
        mkdirSync(join(home, "herdr-core"));
        renameSync(templates, join(home, "herdr-core/templates"));
        rmSync(join(home, "herdr-core/templates", TEMPLATES[1]!));
        const spelled = `${home}/alias/back/..`;
        return {
          env: { XDG_CONFIG_HOME: spelled },
          lines: [EMPHASIS_OK, noTemplate(`${spelled}/herdr-core/templates`, TEMPLATES[1]!)],
        };
      },
    ],
    [
      "are under HOME/.config when XDG_CONFIG_HOME is empty",
      ({ templates }) => {
        rmSync(join(templates, TEMPLATES[0]!));
        return { env: { XDG_CONFIG_HOME: "" }, lines: [EMPHASIS_OK, noTemplate(templates, TEMPLATES[0]!)] };
      },
    ],
    [
      "keep a relative XDG_CONFIG_HOME as written",
      ({ home }) => {
        const xdg = relative(process.cwd(), join(home, "relative config"));
        return {
          env: { XDG_CONFIG_HOME: xdg },
          lines: [EMPHASIS_OK, ...TEMPLATES.map((name) => noTemplate(`${xdg}/herdr-core/templates`, name))],
        };
      },
    ],
    [
      "are not checked without Pi",
      ({ bin, templates }) => {
        rmSync(join(bin, "pi"));
        rmSync(templates, { recursive: true });
        return { lines: ["  missing  pi (bercail bstack setup)"] };
      },
    ],
  ];
  for (const [name, arrange] of templateCases) {
    posixOnly(`bstack's Herdr templates ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        vi.stubEnv("HOME", home.home);
        writeFileSync(home.helper, "");
        const { env = {}, lines } = arrange(home);
        const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, { ...home.env, ...env }))));
        const all = yield* earlier;
        const tail = existsSync(join(home.bin, "pi")) ? [GUARD_OK] : [];
        expect(all.slice(-tail.length - lines.length)).toEqual([...lines, ...tail]);
        expect(exit._tag).toBe(lines.some((line) => /^  (missing|old)  /.test(line)) ? "Failure" : "Success");
        expect(all.filter((line) => /synthetic|fable/.test(String(line)))).toEqual([]);
        expect(existsSync(join(home.home, "ran"))).toBe(false);
        const argv = join(home.bin, "grep.argv");
        if (existsSync(argv)) {
          expect(readFileSync(argv, "utf8")).toBe(
            TEMPLATES.map((name) => `-qF\n${MARKER}\n${home.templates}/${name}\n`).join(""),
          );
        }
      }),
    );
  }

  // doctor_bstack's line for each row bstack_pi_dead prints.
  const dead = (provider: string, model: string, at: string, why: string) =>
    `  dead  bstack ${provider} (${model}) at ${at}: ${why} (add credits or a subscription)`;
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
  const record = (fields: Record<string, unknown>) => `${JSON.stringify(fields)}\n`;
  // A jq that keeps its argv, runs BODY for -rRn and accepts the rest.
  const jqDead = (bin: string, body: string) =>
    writeFileSync(join(bin, "jq"), `#!/bin/sh\nprintf '%s\\n' "$@" >>"$0.argv"\n[ "$1" = -rRn ] || exit 0\n${body}\n`, {
      mode: 0o755,
    });
  // doctor_bstack's two lines for a week with guard events, its log under STATE as spelled.
  const guard = (state: string, summary: string) => [
    `  guard  ${summary}`,
    `        (jq . ${state}/bercail/guard-warnings.jsonl)`,
  ];
  // Name, the log's text or none, the lines from pi-emphasis's to the notice,
  // and whether jq read the log, by default when a provider is dead.
  type StateCase = [
    string,
    (home: ReturnType<typeof healthyHome>) => {
      env?: Record<string, string>;
      log?: string;
      lines: ReadonlyArray<string>;
      fails?: boolean;
      read?: boolean;
    },
  ];
  const deadCases: ReadonlyArray<StateCase> = [
    [
      "reports the last record appended per provider in the last day, in provider order, skipping bad lines",
      () => {
        const [late, early, plain] = [ago(60), ago(7200), ago(30).replace(/\.\d+Z$/, "Z")];
        return {
          log:
            record({ at: ago(86_460), provider: "claude-bridge", model: "m", reason: "expired" }) +
            "not json\n[1]\n" +
            record({ at: "bogus", provider: "claude-bridge", model: "m", reason: "bad date" }) +
            record({ provider: "claude-bridge", model: "m", reason: "no date" }) +
            record({ at: late, provider: "openai", model: "openai/a", reason: "newest" }) +
            record({ at: early, provider: "openai", model: "openai/b", reason: "402 out of credits" }) +
            record({ at: plain, provider: "anthropic", model: "anthropic/c", reason: "no credits" }),
          lines: [
            EMPHASIS_OK,
            dead("anthropic", "anthropic/c", plain, "no credits"),
            dead("openai", "openai/b", early, "402 out of credits"),
            GUARD_OK,
          ],
        };
      },
    ],
    ["is silent with no log", () => ({ lines: [EMPHASIS_OK, GUARD_OK] })],
    ["never runs jq on an empty log", () => ({ log: "", lines: [EMPHASIS_OK, GUARD_OK] })],
    [
      "reads TSV as bash does: escapes kept, a run of tabs one separator, a BOM kept",
      () => {
        const at = ago(10);
        return {
          log: record({ at, provider: "\ufeffp", reason: "a\tb\\c" }),
          lines: [EMPHASIS_OK, dead("\ufeffp", "a\\tb\\\\c", at, ""), GUARD_OK],
        };
      },
    ],
    [
      "takes whole lines a configured jq prints, its NULs dropped, whatever its status",
      ({ bin }) => {
        jqDead(bin, String.raw`printf '\357\273\277a\000b\tat\tm\tr\t\tmore\t\nhalf'; exit 5`);
        return { log: "{}\n", lines: [EMPHASIS_OK, dead("\ufeffab", "m", "at", "r\t\tmore"), GUARD_OK] };
      },
    ],
    [
      "keeps a whole row a signaled jq wrote before it stopped",
      ({ bin }) => {
        jqDead(bin, String.raw`printf 'p\tat\tm\treport\npartial'; kill -TERM "$$"`);
        return { log: "{}\n", lines: [EMPHASIS_OK, dead("p", "m", "at", "report"), GUARD_OK] };
      },
    ],
    [
      "keeps the rows jq printed before it failed",
      () => {
        const at = ago(10);
        return {
          log:
            record({ at, provider: "a", model: "m", reason: "first" }) +
            record({ at, provider: "b", model: "m", reason: { synthetic: 1 } }),
          lines: [EMPHASIS_OK, dead("a", "m", at, "first"), GUARD_OK],
        };
      },
    ],
    [
      "is under XDG_STATE_HOME as spelled, .. after a link left to the kernel",
      ({ home }) => {
        mkdirSync(join(home, "inner"));
        mkdirSync(join(home, "alias"));
        symlinkSync(join(home, "inner"), join(home, "alias/back"));
        mkdirSync(join(home, "bercail"));
        const at = ago(10);
        writeFileSync(
          join(home, "bercail/fallback-dead.jsonl"),
          record({ at, provider: "x", model: "m", reason: "r" }),
        );
        return {
          env: { XDG_STATE_HOME: `${home}/alias/back/..` },
          lines: [EMPHASIS_OK, dead("x", "m", at, "r"), GUARD_OK],
        };
      },
    ],
    [
      "does not clear an old Pi's failure",
      ({ bin }) => {
        piPrints(bin, "pi 0.0\n");
        const at = ago(10);
        return {
          log: record({ at, provider: "x", model: "m", reason: "r" }),
          lines: [piOld("pi 0.0"), BRIDGE_OK, CLAUDE_NONE, EMPHASIS_OK, dead("x", "m", at, "r"), GUARD_OK],
        };
      },
    ],
    [
      "is not read without jq",
      ({ bin }) => {
        rmSync(join(bin, "jq"));
        // jq's own missing line fails doctor.
        return {
          log: record({ at: ago(10), provider: "x", model: "m", reason: "r" }),
          lines: [EMPHASIS_OK, GUARD_OK],
          fails: true,
        };
      },
    ],
    [
      "is not read without Pi",
      ({ bin }) => {
        rmSync(join(bin, "pi"));
        return {
          log: record({ at: ago(10), provider: "x", model: "m", reason: "r" }),
          lines: ["  missing  pi (bercail bstack setup)"],
        };
      },
    ],
  ];
  // bstack_guard_week's log, read by doctor_bstack's first-row IFS=$'\t' read -r.
  const week = (summary: string) => `in the last 7 days; most often ${summary}`;
  const guardCases: ReadonlyArray<StateCase> = [
    [
      "counts the week's warnings and refusals and every recent string reason, skipping bad and old lines, and passes",
      ({ home }) => ({
        log:
          record({ at: ago(8 * 86_400), kind: "refusal", reasons: ["old", "old", "old", "old"] }) +
          "not json\n[1]\n" +
          record({ at: "bogus", kind: "warning", reasons: ["bogus"] }) +
          record({ kind: "warning", reasons: ["undated"] }) +
          record({ at: ago(60), kind: "warning", reasons: ["ran", "ran", 7] }) +
          record({ at: ago(30).replace(/\.\d+Z$/, "Z"), kind: "refusal", reasons: ["blocked", "blocked"] }) +
          record({ at: ago(10), kind: "Warning", reasons: ["ran", { synthetic: 1 }] }) +
          record({ at: ago(10), kind: "ask" }),
        lines: [EMPHASIS_OK, ...guard(`${home}/.local/state`, `1 warning(s) and 1 refusal(s) ${week("(3): ran")}`)],
        read: true,
      }),
    ],
    [
      "names jq's pick of a tie, its first 120 codepoints escaped as TSV",
      ({ home }) => {
        const long = `${"é".repeat(119)}\tmore`;
        return {
          log: record({ at: ago(10), kind: "warning", reasons: ["a", long] }),
          lines: [
            EMPHASIS_OK,
            ...guard(`${home}/.local/state`, `1 warning(s) and 0 refusal(s) ${week(`(1): ${"é".repeat(119)}\\t`)}`),
          ],
          read: true,
        };
      },
    ],
    ["is ok with no log", () => ({ lines: [EMPHASIS_OK, GUARD_OK] })],
    ["never runs jq on an empty log", () => ({ log: "", lines: [EMPHASIS_OK, GUARD_OK] })],
    [
      "is ok when nothing is recent",
      () => ({ log: record({ at: ago(604_860), kind: "refusal" }), lines: [EMPHASIS_OK, GUARD_OK], read: true }),
    ],
    [
      "is ok when jq fails, whatever it counted",
      () => ({
        log: record({ at: ago(10), kind: "refusal", reasons: ["r"] }) + record({ at: 5, kind: "warning" }),
        lines: [EMPHASIS_OK, GUARD_OK],
        read: true,
      }),
    ],
    [
      "is ok without jq",
      ({ bin }) => {
        rmSync(join(bin, "jq"));
        // jq's own missing line fails doctor.
        return { log: record({ at: ago(10), kind: "refusal" }), lines: [EMPHASIS_OK, GUARD_OK], fails: true };
      },
    ],
    // A configured jq's script, and the summary from its row or none for the ok line.
    ...(
      [
        [
          "takes the first row a failing jq printed",
          String.raw`printf '2\t0\t1\tr\n9\t9\t9\tlater\n'; exit 5`,
          `2 warning(s) and 0 refusal(s) ${week("(1): r")}`,
        ],
        [
          "reads an unended row with the zeros bash appends when jq fails",
          String.raw`printf '1\t2'; exit 5`,
          `1 warning(s) and 20 refusal(s) ${week("(0): 0")}`,
        ],
        [
          "keeps a signaled jq's row, a run of tabs one separator and counts as printed",
          String.raw`printf '3\t\t0'; kill -TERM "$$"`,
          `3 warning(s) and 00 refusal(s) ${week("(0): 0")}`,
        ],
        [
          "reads an unended row from a jq that succeeds, the reason's own tab kept",
          String.raw`printf '\t0\t1\t1\tx\ty\t'`,
          `0 warning(s) and 1 refusal(s) ${week("(1): x\ty")}`,
        ],
        ["is ok on zero or empty counts", String.raw`printf '00\t\n'`],
        ["is ok when a count is not plain decimal, never shown", String.raw`printf 'not-a-count\t0\t1\tx\n'`],
        ["is ok when the reason's count is not plain decimal", String.raw`printf '1\t0\t-1\tx\n'`],
      ] as const
    ).map(([name, body, summary]: readonly [string, string, string?]): StateCase => [
      name,
      ({ bin, home }) => {
        jqDead(bin, body);
        const lines = summary === undefined ? [GUARD_OK] : guard(`${home}/.local/state`, summary);
        return { log: "{}\n", lines: [EMPHASIS_OK, ...lines], read: true };
      },
    ]),
    [
      "is under XDG_STATE_HOME as spelled, .. after a link left to the kernel",
      ({ home }) => {
        mkdirSync(join(home, "inner"));
        mkdirSync(join(home, "alias"));
        symlinkSync(join(home, "inner"), join(home, "alias/back"));
        mkdirSync(join(home, "bercail"));
        writeFileSync(join(home, "bercail/guard-warnings.jsonl"), record({ at: ago(10), kind: "refusal" }));
        const spelled = `${home}/alias/back/..`;
        return {
          env: { XDG_STATE_HOME: spelled },
          lines: [EMPHASIS_OK, ...guard(spelled, `0 warning(s) and 1 refusal(s) ${week("(0): ")}`)],
          read: true,
        };
      },
    ],
    [
      "does not clear an old Pi's failure",
      ({ bin, home }) => {
        piPrints(bin, "pi 0.0\n");
        return {
          log: record({ at: ago(10), kind: "warning" }),
          lines: [
            piOld("pi 0.0"),
            BRIDGE_OK,
            CLAUDE_NONE,
            EMPHASIS_OK,
            ...guard(`${home}/.local/state`, `1 warning(s) and 0 refusal(s) ${week("(0): ")}`),
          ],
          read: true,
        };
      },
    ],
    [
      "is not read without Pi",
      ({ bin }) => {
        rmSync(join(bin, "pi"));
        return { log: record({ at: ago(10), kind: "refusal" }), lines: ["  missing  pi (bercail bstack setup)"] };
      },
    ],
  ];
  const stateCases = [
    ...deadCases.map(([name, arrange]) => ["dead providers", "fallback-dead.jsonl", name, arrange] as const),
    ...guardCases.map(([name, arrange]) => ["guard", "guard-warnings.jsonl", name, arrange] as const),
  ];
  for (const [label, logName, name, arrange] of stateCases) {
    posixOnly(`bstack's ${label} log ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        // The host's jq, as its PATH finds it.
        const jq = execFileSync("sh", ["-c", "command -v jq"], { encoding: "utf8" }).trim();
        symlinkSync(jq, join(home.bin, "jq.real"));
        jqDead(home.bin, 'exec "$0.real" "$@"');
        const state = join(home.home, ".local/state/bercail");
        const { env = { XDG_STATE_HOME: "" }, log, lines, fails, read } = arrange(home);
        if (log !== undefined) {
          mkdirSync(state, { recursive: true });
          writeFileSync(join(state, logName), log);
        }
        const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, { ...home.env, ...env }))));
        const all = yield* earlier;
        expect(all.slice(all.length - lines.length)).toEqual(lines);
        expect(exit._tag).toBe(fails || lines.some((line) => /^  (missing|old)  /.test(line)) ? "Failure" : "Success");
        expect(all.filter((line) => /synthetic|jq:/.test(String(line)))).toEqual([]);
        // The log's path goes to jq, never its records.
        const argv = join(home.bin, "jq.argv");
        const args = existsSync(argv) ? readFileSync(argv, "utf8") : "";
        const file = `${env.XDG_STATE_HOME || `${home.home}/.local/state`}/bercail/${logName}`;
        expect(args.includes("-rRn\n") && args.includes(`\n${file}\n`)).toBe(
          read ?? lines.some((line) => line.startsWith("  dead  ")),
        );
        expect(args).not.toMatch(/"(provider|kind)"/);
      }),
    );
  }

  // doctor_bstack's line for a models file other than deploy would write now.
  const STALE_MODELS = "  stale  bstack models (a login or model changed since the last deploy; bercail update)";
  // The healthy home's config.toml, then CONFIG.
  const pinned = (home: string, config: string | Buffer) =>
    writeFileSync(
      join(home, ".config/bercail/config.toml"),
      Buffer.concat([Buffer.from('[layout]\nreview = "hunk"\n'), Buffer.from(config)]),
    );
  // Name, config.toml, the deployed models file, whether doctor calls it
  // stale, and the verdicts unless the healthy home's.
  const modelCases: ReadonlyArray<[string, string | Buffer, string | Buffer, boolean, ReadonlyArray<string>?]> = [
    ["passes the three pins in order, its line breaks at the end dropped", PINS, `${MODELS}\n`, false],
    [
      "drops NULs anywhere, then every line break at the end",
      PINS,
      `${MODELS.replace("synthetic/c", "synth\0etic/c")}\n\0\n\n`,
      false,
    ],
    [
      "reads a pin as $(...) does: its last line breaks dropped, inner ones and spaces kept, a number as written",
      '[bstack]\nclaude = "a\\nb\\n\\n"\nfable = 5\ngpt = " synthetic "\n',
      "claude=a\nb\nfable=5\ngpt= synthetic ",
      false,
      led("a\nb"),
    ],
    [
      "drops NUL in an array pin before jq would encode its elements, preserving literal escape text",
      '[bstack]\nclaude = ["x\0y",\'\\u0000\']\nfable = "f"\ngpt = "g"\n',
      'claude=["xy","\\\\u0000"]\nfable=f\ngpt=g',
      false,
      led('["xy","\\\\u0000"]'),
    ],
    [
      "rejects the JSON escape spelling of a physical NUL in an array pin",
      '[bstack]\nclaude = ["x\0y"]\nfable = "f"\ngpt = "g"\n',
      'claude=["x\\u0000y"]\nfable=f\ngpt=g',
      true,
    ],
    ["keeps a CR", PINS, `${MODELS}\r\n`, true],
    ["keeps a BOM", PINS, `\uFEFF${MODELS}`, true],
    ["never normalizes a pin or its effort", PINS, MODELS.replace(":high", ":HIGH"), true],
    ["wants the families in order", PINS, MODELS.split("\n").reverse().join("\n"), true],
    ["wants nothing after them", PINS, `${MODELS}\nlead=synthetic\n`, true],
    ["wants all of them", PINS, MODELS.slice(0, -1), true],
    ["is stale when empty", PINS, "", true],
    [
      "passes a pin's own U+FFFD",
      '[bstack]\nclaude = "c"\nfable = "f"\ngpt = "g\ufffd"\n',
      "claude=c\nfable=f\ngpt=g\ufffd\n",
      false,
      led("c"),
    ],
    [
      "compares bytes, not their decoding",
      '[bstack]\nclaude = "c"\nfable = "f"\ngpt = "g�"\n',
      Buffer.concat([Buffer.from("claude=c\nfable=f\ngpt=g"), Buffer.from([0xff])]),
      true,
    ],
    ["accepts trailing line breaks across multiple blocks", PINS, `${MODELS}${"\n".repeat(128 * 1024)}`, false],
    ["detects a mismatch after those blocks", PINS, `${MODELS}${"\n".repeat(128 * 1024)}x`, true],
    [
      "leaves a pin whose bytes were not UTF-8 unchecked",
      Buffer.from(PINS.replace("synthetic/g", "g\xff"), "latin1"),
      "x",
      false,
      ["  unchecked  bstack models: config.toml's bytes are not UTF-8", NO_CLAUDE],
    ],
    [
      "still checks pins with no U+FFFD in a config.toml that is not UTF-8",
      Buffer.from(`${PINS}# \xff\n`, "latin1"),
      "x",
      true,
    ],
  ];
  for (const [name, config, models, stale, after = verdicts(!stale)] of modelCases) {
    posixOnly(`bstack's pinned models ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        pinned(home.home, config);
        writeFileSync(join(home.share, "pi/models"), models);
        const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
        const all = yield* TestConsole.logLines;
        const tail = [EMPHASIS_OK, GUARD_OK, ...(stale ? [STALE_MODELS] : []), ...after];
        expect(all.slice(-tail.length)).toEqual(tail);
        expect(exit._tag).toBe(stale ? "Failure" : "Success");
        // Only the lead's line names a pin.
        expect(all.filter((line) => !after.includes(String(line)) && /synthetic|claude=/.test(String(line)))).toEqual(
          [],
        );
        // No probe of Pi's logins or catalog beyond the version, the bridge and the verdicts' one login.
        expect(readFileSync(join(home.bin, "pi.argv"), "utf8")).toBe(ASKED);
      }),
    );
  }

  // Name, an arrange on a pinned home whose models file is stale, and the lines from pi-emphasis's to the notice.
  const pinnedCases: ReadonlyArray<[string, (home: ReturnType<typeof healthyHome>) => ReadonlyArray<string>]> = [
    [
      "follows a link to a regular file",
      ({ share }) => {
        writeFileSync(join(share, "models.real"), MODELS);
        rmSync(join(share, "pi/models"));
        symlinkSync(join(share, "models.real"), join(share, "pi/models"));
        return [EMPHASIS_OK, GUARD_OK];
      },
    ],
    [
      "adds nothing for a folder",
      ({ share }) => {
        rmSync(join(share, "pi/models"));
        mkdirSync(join(share, "pi/models"));
        return [noProfile(share, "models"), EMPHASIS_OK, GUARD_OK];
      },
    ],
    [
      "adds nothing for a dangling link",
      ({ share }) => {
        rmSync(join(share, "pi/models"));
        symlinkSync(join(share, "gone"), join(share, "pi/models"));
        return [noProfile(share, "models"), EMPHASIS_OK, GUARD_OK];
      },
    ],
    [
      "still reports beside an old Pi and a missing profile file",
      ({ bin, share }) => {
        piSays(bin, "version", "pi 0.0\n");
        rmSync(join(share, "pi/lead.json"));
        return [noProfile(share, "lead.json"), EMPHASIS_OK, GUARD_OK, STALE_MODELS];
      },
    ],
    [
      "is not checked without Pi",
      ({ bin }) => {
        rmSync(join(bin, "pi"));
        return ["  missing  pi (bercail bstack setup)"];
      },
    ],
  ];
  for (const [name, arrange] of pinnedCases) {
    posixOnly(`bstack's pinned models ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        pinned(home.home, PINS);
        writeFileSync(join(home.share, "pi/models"), "claude=synthetic/old\n");
        const lines = arrange(home);
        const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
        const all = yield* earlier;
        expect(all.slice(all.length - lines.length)).toEqual(lines);
        expect(exit._tag).toBe(lines.some((line) => /^  (missing|stale)  /.test(line)) ? "Failure" : "Success");
        expect(all.filter((line) => /synthetic/.test(String(line)))).toEqual([]);
      }),
    );
  }

  // root reads a file of mode 000.
  it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "bstack's pinned models are stale when the file cannot be read",
    () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        pinned(home.home, PINS);
        writeFileSync(join(home.share, "pi/models"), MODELS);
        chmodSync(join(home.share, "pi/models"), 0);
        const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
        expect((yield* TestConsole.logLines).slice(-2)).toEqual([STALE_MODELS, ...verdicts(false)]);
        expect(exit._tag).toBe("Failure");
      }),
  );

  posixOnly("a client install neither checks bstack's models nor asks Pi or Claude for them", () =>
    Effect.gen(function* () {
      const home = healthyHome();
      writeFileSync(join(home.share, "install-mode"), "client\n");
      pinned(home.home, "");
      writeFileSync(join(home.share, "pi/models"), "x");
      trap(home.home, home.bin, "pi");
      trap(home.home, home.bin, "claude");
      yield* Effect.flip(run.pipe(Effect.provide(host(linux, home.env))));
      expect(yield* TestConsole.logLines).not.toContain(STALE_MODELS);
      expect(existsSync(join(home.home, "ran"))).toBe(false);
    }),
  );

  // Pi's offline catalog: a header, then provider model context max-out
  // thinking images. To sort -V, Opus 5-11 is newer than 5-9 and GPT 6.10 than 6.9.
  const CATALOG = `provider model context max-out thinking images
claude-bridge claude-opus-5-9 1 1 yes
claude-bridge\tclaude-opus-5-11  1 1 yes no
claude-bridge claude-opus-6-beta 1 1 yes
claude-bridge claude-fable-5-2 1 1 no
openai gpt-6.9-astra 1 1 yes
openai gpt-6.10-astra 1 1 yes
openai gpt-7-sol 1 1 yes
openai gpt-8 1 1 yes
openai gpt-9-astra 1 1
openai-codex gpt-6.11-astra 1 1 yes`;
  const OPUS = "claude-bridge/claude-opus-5-11";
  const FABLE = "claude-bridge/claude-fable-5-2";
  const ASTRA = "openai/gpt-6.10-astra";
  const CODEX = "openai-codex/gpt-6.11-astra";
  const READY = '{"status":"ready","token":"synthetic-secret"}\n';
  const NOT_READY = '{"status":"missing","token":"synthetic-secret"}\n';
  const resolved = (claude: string, fable: string, gpt: string) => `claude=${claude}\nfable=${fable}\ngpt=${gpt}`;
  const NONE = resolved("", "", "");
  const BEST = resolved(`${OPUS}#high`, FABLE, `${ASTRA}#high`);
  // Pi's argv after --version, the lines from the Claude login's to pi-emphasis's,
  // the verdicts before the lead's line, and whether doctor fails anyway.
  type Auto = { argv?: string; lines?: ReadonlyArray<string>; verdicts?: ReadonlyArray<string>; fails?: boolean };
  type Home = ReturnType<typeof healthyHome>;
  const loggedOut = (bin: string) => writeFileSync(join(bin, "claude.out"), '{"loggedIn":false}');
  const configured = (bstack: string) => (home: Home) => pinned(home.home, `[bstack]\n${bstack}`);
  const twice = (first: string, second: string) => (home: Home) => {
    configured('effort = "low"\n')(home);
    const row = (thinks: string) => `openai gpt-6.10-astra 1 1 ${thinks}`;
    piSays(home.bin, "models", CATALOG.replace(row("yes"), `${row(first)}\n${row(second)}`));
  };
  // A version sort can emit its ordered rows before it fails. Leave Pi's version check alone.
  const partialSort =
    (pattern: string, stop: string) =>
    ({ bin }: Home) =>
      writeFileSync(
        join(bin, "sort"),
        `#!/bin/sh\nrows=$(cat)\nprintf '%s\\n' "$rows" | command -p sort "$@"\ncase "$rows" in *${pattern}*) ${stop};; esac\n`,
      );
  // Name, an arrange on a home whose logins are all ready, and the models file deploy writes for it.
  const autoCases: ReadonlyArray<[string, (home: Home) => Auto | void, string]> = [
    ["picks the newest plain Opus, Fable and OpenAI Astra at effort high, from the bridge's catalog", () => {}, BEST],
    ["keeps the Opus row written before sort was signalled", partialSort("claude-opus", "kill -TERM $$"), BEST],
    [
      "keeps the Astra row and tries Sol when the Astra sort failed after writing",
      partialSort("astra", "exit 2"),
      resolved(`${OPUS}#high`, FABLE, `${ASTRA}\nopenai/gpt-7-sol`),
    ],
    [
      "takes GPT from Codex when Claude is logged out and OpenAI's pi fails, by jq -e's last value",
      ({ bin }) => {
        loggedOut(bin);
        piSays(bin, "auth-openai", READY, "", 1);
        piSays(bin, "auth-openai-codex", `${NOT_READY}${READY}`);
        return { argv: LIST + auth("openai") + auth("openai-codex"), lines: [CLAUDE_NONE], verdicts: [NO_CLAUDE] };
      },
      resolved("", "", `${CODEX}#high`),
    ],
    [
      "asks GPT's login only for its verdict on a pinned GPT, and picks for a pin $(...) leaves empty",
      (home) => {
        configured('gpt = "pinned/g#low"\nfable = "\\n"\n')(home);
        return {
          argv: LIST + auth("openai"),
          verdicts: ["  unknown  bstack gpt model pinned/g#low is not in pi --list-models"],
        };
      },
      resolved(`${OPUS}#high`, FABLE, "pinned/g#low"),
    ],
    [
      "asks for no catalog with no login ready and the bridge undeclared",
      ({ bin, home }) => {
        loggedOut(bin);
        piSays(bin, "auth-openai", NOT_READY);
        piSays(bin, "auth-openai-codex", READY, "", 1);
        piSettings(join(home, ".pi/agent"), "{}");
        return {
          argv: auth("openai") + auth("openai-codex"),
          lines: [BRIDGE_MISSING, CLAUDE_NONE],
          verdicts: [NO_CLAUDE, ...NONE_READY],
        };
      },
      NONE,
    ],
    [
      "lists the catalog for a ready login though the bridge is undeclared",
      ({ home }) => {
        piSettings(join(home, ".pi/agent"), "{}");
        return { lines: [BRIDGE_MISSING, CLAUDE_OK] };
      },
      BEST,
    ],
    [
      "reads the rows of a failed catalog run, NULs dropped, which the bridge does not",
      ({ bin }) => {
        piSays(bin, "models", CATALOG.replace("gpt-6.10", "gpt-6.1\u00000"), "synthetic-stderr", 3);
        return { lines: [BRIDGE_MISSING, CLAUDE_OK] };
      },
      BEST,
    ],
    [
      "tries Codex when OpenAI is ready but lists no GPT release",
      ({ bin }) => {
        piSays(bin, "models", CATALOG.replaceAll("openai ", "other "));
        return { argv: LIST + auth("openai") + auth("openai-codex") };
      },
      resolved(`${OPUS}#high`, FABLE, `${CODEX}#high`),
    ],
    [
      "takes OpenAI's sol before its plain release and before Codex",
      ({ bin }) => piSays(bin, "models", CATALOG.replace(/^openai gpt-6\.\d+-astra.*\n/gm, "")),
      resolved(`${OPUS}#high`, FABLE, "openai/gpt-7-sol#high"),
    ],
    [
      "skips the first line, rows of fewer than five fields, and a thinking column with a CR",
      ({ bin }) =>
        piSays(bin, "models", `openai gpt-99-astra 1 1 yes\n${CATALOG.replace("5-11  1 1 yes", "5-11 1 1 yes\r")}\n`),
      resolved(OPUS, FABLE, `${ASTRA}#high`),
    ],
    ...(
      [
        ['"medium"', "#medium"],
        ['"none\\n"', ""],
        ['["low"]', "#max"],
      ] as const
    ).map(([effort, level]): (typeof autoCases)[number] => [
      `takes [bstack] effort = ${effort} as $(...) reads it`,
      configured(`effort = ${effort}\n`),
      resolved(OPUS + level, FABLE, ASTRA + level),
    ]),
    [
      "hides low for a model listed not thinking, then thinking",
      twice("no", "yes"),
      resolved(`${OPUS}#low`, FABLE, ASTRA),
    ],
    [
      "offers low for a model listed thinking, then not",
      twice("yes", "no"),
      resolved(`${OPUS}#low`, FABLE, `${ASTRA}#low`),
    ],
    [
      "has every family automatic without config.toml",
      ({ home }) => {
        rmSync(join(home, ".config/bercail/config.toml"));
        return { fails: true };
      },
      BEST,
    ],
  ];
  for (const [name, arrange, models] of autoCases) {
    // These fixtures leave lead unset: the expected Claude line supplies its model.
    const lead = models.split("\n", 1)[0]!.slice("claude=".length).replace("#", ":");
    posixOnly(`bstack's automatic models ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        const { bin } = home;
        writeFileSync(home.helper, "");
        pinned(home.home, "");
        piSettings(join(home.home, ".pi/agent"), JSON.stringify({ packages: [PIN] }));
        piSays(bin, "models", CATALOG);
        piSays(bin, "auth-openai", READY, "synthetic-stderr");
        piSays(bin, "auth-openai-codex", READY);
        // A Claude plan login, and the real jq for the logins and the bridge, both logging their argv.
        writeFileSync(join(bin, "claude.out"), LOGIN);
        writeFileSync(join(bin, "claude"), '#!/bin/sh\necho "$*" >>"$0.argv"\ncat "$0.out"\n', { mode: 0o755 });
        symlinkSync(execFileSync("sh", ["-c", "command -v jq"], { encoding: "utf8" }).trim(), join(bin, "jq.real"));
        writeFileSync(
          join(bin, "jq"),
          '#!/bin/sh\nprintf "%s\\n" "$*" >>"$0.argv"\ncase "$#:$*" in 2:-e\\ *|*/settings.json) exec "$0.real" "$@";; esac\n',
        );
        const { argv = LIST + auth("openai"), lines = [CLAUDE_OK], verdicts = [], fails = false } = arrange(home) ?? {};
        // The models file deploy writes now passes; one a deploy wrote before is stale.
        for (const [file, stale] of [
          [`${models}\n`, false] as const,
          [models === NONE ? MODELS : NONE, true] as const,
        ]) {
          writeFileSync(join(home.share, "pi/models"), file);
          for (const log of ["pi.argv", "claude.argv", "jq.argv"]) {
            rmSync(join(bin, log), { force: true });
          }
          const before = (yield* TestConsole.logLines).length;
          const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
          const all = (yield* TestConsole.logLines).slice(before);
          // The lead's line, even past an earlier failure, unless bstack's own section failed.
          const local = stale || [...lines, ...verdicts].some((line) => /^  (missing|unknown)  /.test(line));
          const after = [...verdicts, ...(local ? [] : [`  ok  bstack (lead=${lead})`])];
          const tail = [...lines, EMPHASIS_OK, GUARD_OK, ...(stale ? [STALE_MODELS] : []), ...after];
          expect(all.slice(-tail.length)).toEqual(tail);
          expect(exit._tag).toBe(local || fails ? "Failure" : "Success");
          // Each probe runs once, and no status, stderr or model but the lead's is shown or passed in argv.
          expect(readFileSync(join(bin, "pi.argv"), "utf8")).toBe(`--version\n${argv}`);
          expect(readFileSync(join(bin, "claude.argv"), "utf8")).toBe("auth status --json\n");
          expect(
            all.filter((line) => !after.includes(String(line)) && /synthetic|claude-opus|gpt-/.test(String(line))),
          ).toEqual([]);
          expect(readFileSync(join(bin, "jq.argv"), "utf8")).not.toMatch(/synthetic|claude-opus|gpt-/);
        }
      }),
    );
  }

  it("bstack's known models are whole lines of an id in Pi's bytes, as grep -qxF takes it, never its options", () => {
    const utf8 = Buffer.from("h\nopenai g-é 1 1 yes\nopenai cr\r 1 1 no\n").toString("latin1");
    const { rows } = catalog(0, `${utf8}openai b-\xff 1 1 no\n`);
    const cases: ReadonlyArray<[string, boolean, boolean | undefined]> = [
      ["openai/g-é:high#x", false, true],
      ["openai/g-é:ultra", false, false],
      ["openai/cr\r", false, true],
      ["openai/b-\uFFFD", false, false],
      ["openai/b-\uFFFD", true, undefined],
      ["gone\nopenai/g-é", false, true],
      ["-e openai/g-é", false, undefined],
    ];
    expect(cases.map(([model, lossy]) => known(rows, model, lossy))).toEqual(cases.map(([, , want]) => want));
    // An empty catalog knows every model, as _bstack_pi_known does before grep.
    expect(known([], "-e", true)).toBe(true);
  });

  // A models file that is not regular: each login is asked once, for the verdicts and GPT's pick alone.
  for (const [name, arrange] of [
    ["a folder", (share: string) => mkdirSync(join(share, "pi/models"))],
    ["a dangling link", (share: string) => symlinkSync(join(share, "gone"), join(share, "pi/models"))],
    ["no file", () => {}],
  ] as const) {
    posixOnly(`bstack's automatic models ask Pi only the verdicts' logins at ${name}`, () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        pinned(home.home, "");
        rmSync(join(home.share, "pi/models"));
        arrange(home.share);
        yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
        expect((yield* TestConsole.logLines).slice(-3)).toEqual([EMPHASIS_OK, GUARD_OK, NO_CLAUDE]);
        expect(readFileSync(join(home.bin, "pi.argv"), "utf8")).toBe(ASKED + auth("openai-codex"));
      }),
    );
  }

  posixOnly("a missing jq does not hide a configured statechart skill from the compiled config reader", () =>
    Effect.gen(function* () {
      const { bin, env, home, skills } = healthyHome();
      writeFileSync(join(home, ".config/bercail/config.toml"), `${PINS}statechart = true\n`);
      rmSync(join(bin, "jq"));
      yield* Effect.flip(run.pipe(Effect.provide(host(linux, env))));
      const lines = yield* TestConsole.logLines;
      expect(lines).toContain("  missing  jq");
      expect(canonical(lines).at(-9)).toBe(`  missing  skill statechart at ${skills}/statechart`);
    }),
  );

  const noJq: ReadonlyArray<[string, (bin: string) => void]> = [
    [
      "only the process's own PATH has one",
      (bin) => {
        rmSync(join(bin, "jq"));
        const ambient = mkdtempSync(join(process.env.HOME!, "ambient-"));
        writeFileSync(join(ambient, "jq"), "#!/bin/sh\n");
        chmodSync(join(ambient, "jq"), 0o755);
        vi.stubEnv("PATH", `${ambient}:${process.env.PATH}`);
      },
    ],
    ["it cannot start", (bin) => writeFileSync(join(bin, "jq"), "#!/nonexistent/sh\n")],
  ];
  for (const [name, arrange] of noJq) {
    posixOnly(`Herdr keys are missing when ${name}`, () =>
      Effect.gen(function* () {
        const { bin, env, helper, herdr } = healthyHome();
        writeFileSync(helper, "");
        arrange(bin);
        yield* Effect.flip(run.pipe(Effect.provide(host(linux, env))));
        expect(preSkills(yield* TestConsole.logLines).slice(-2)).toEqual([MODS_OK, missingKeys(herdr)]);
      }),
    );
  }

  // Leave the backend healthy so only the client's deployment can cause a failure.
  const matchingBackend = (home: string) => {
    writeFileSync(join(home, ".config/bercail/config.toml"), BOX);
    writeFileSync(join(home, "bin/hc"), `#!/bin/sh\necho 'bercail v${V}'\n`);
  };
  posixOnly("reads a client's mode and release from the home reached through a symlink and ..", () =>
    Effect.gen(function* () {
      const { home, env, share, herdr } = healthyHome();
      mkdirSync(join(home, "inner"));
      mkdirSync(join(home, "alias"));
      matchingBackend(home);
      symlinkSync(join(home, "inner"), join(home, "alias/back"));
      writeFileSync(join(share, "install-mode"), "client\n");
      const rel = "mods/bercail-desk/main.js";
      shipped(sourceTree(join(share, "release"), ""), rel, "older copy");
      const client = { ...env, HOME: `${home}/alias/back/..`, HERDR_APP_CONFIG_DIR: herdr };
      const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, client))));
      expect((yield* TestConsole.logLines).slice(-7)).toEqual([
        "Herdr app:",
        LAYOUT_OK,
        `  stale  Herdr mod file ${herdr}/${rel} (run: bercail update)`,
        KEYS_OK,
        "",
        "Backend:",
        `  ok  backend box runs bercail v${V}`,
      ]);
      expect(exit._tag).toBe("Failure");
    }),
  );

  posixOnly("says a client's Herdr mods are fine though hc is missing", () =>
    Effect.gen(function* () {
      const { home, bin, share, env } = healthyHome();
      writeFileSync(join(share, "install-mode"), "client\n");
      rmSync(join(bin, "hc"));
      const failed = yield* Effect.flip(run.pipe(Effect.provide(host(linux, env))));
      expect(failed).toMatchObject({ _tag: "DoctorFailed" });
      expect((yield* TestConsole.logLines).slice(-7)).toEqual([
        "Herdr app:",
        LAYOUT_OK,
        MODS_OK,
        KEYS_OK,
        ...noBackend(home),
      ]);
    }),
  );

  posixOnly("finds the Herdr layout where the kernel resolves HERDR_APP_CONFIG_DIR: .. after a link", () =>
    Effect.gen(function* () {
      const { home, env, helper } = healthyHome();
      writeFileSync(helper, "");
      mkdirSync(join(home, "real/inner"), { recursive: true });
      mkdirSync(join(home, "real/herdr/layouts"), { recursive: true });
      writeFileSync(join(home, "real/herdr/layouts/bercail.json"), "");
      deployMods(join(home, "real/herdr"));
      symlinkSync(join(home, "real/inner"), join(home, "link"));
      yield* run.pipe(Effect.provide(host(linux, { ...env, HERDR_APP_CONFIG_DIR: `${home}/link/../herdr` })));
      expect(preSkills(yield* TestConsole.logLines).slice(-3)).toEqual([LAYOUT_OK, MODS_OK, KEYS_OK]);
    }),
  );

  posixOnly("fails a client install whose Herdr layout is a folder, named as HERDR_APP_CONFIG_DIR spells it", () =>
    Effect.gen(function* () {
      const { home, share, env } = healthyHome();
      writeFileSync(join(share, "install-mode"), "client\n");
      matchingBackend(home);
      mkdirSync(join(home, "herdr/layouts/bercail.json"), { recursive: true });
      deployMods(join(home, "herdr"));
      const dir = `${home}//.config/../herdr/`;
      const failed = yield* Effect.flip(run.pipe(Effect.provide(host(linux, { ...env, HERDR_APP_CONFIG_DIR: dir }))));
      expect(failed).toMatchObject({ _tag: "DoctorFailed" });
      // No mod summary: it says the layout and the mods all pass.
      expect((yield* TestConsole.logLines).slice(-7)).toEqual([
        "",
        "Herdr app:",
        `  missing  Herdr layout ${dir}/layouts/bercail.json`,
        KEYS_OK,
        "",
        "Backend:",
        `  ok  backend box runs bercail v${V}`,
      ]);
    }),
  );

  // A client whose config.toml is TOML, deployed from SHA, and whose hc prints
  // OUT and ERR and exits with hc.status, keeping its argv and stdin. jq keeps
  // what it reads for the backend's error and prints jq.says.
  const SHA = "1".repeat(40);
  const client = (toml: string | Uint8Array, out: string | Uint8Array, err: string | Uint8Array = "") => {
    const home = healthyHome();
    writeFileSync(join(home.share, "install-mode"), "client\n");
    writeFileSync(join(home.share, "build-id"), `${SHA}\n`);
    writeFileSync(join(home.home, ".config/bercail/config.toml"), toml);
    const hc = join(home.bin, "hc");
    writeFileSync(
      hc,
      `#!/bin/sh\nprintf '%s\\0' "$@" >"$0.argv"\ncat >"$0.stdin"\ncat "$0.out"; cat "$0.err" >&2; exit "$(cat "$0.status")"\n`,
    );
    writeFileSync(`${hc}.out`, out);
    writeFileSync(`${hc}.err`, err);
    writeFileSync(`${hc}.status`, "0");
    const jq = join(home.bin, "jq");
    writeFileSync(
      jq,
      `#!/bin/sh\n[ "$*" = '-r .error.message // empty' ] || exit 0\ncat >"$0.stdin"\ncat "$0.says" 2>/dev/null; exit 0\n`,
    );
    return { ...home, hc, jq };
  };
  const BOX = '[herdr]\nbackend = "box"\n';
  const V = manifest.version;
  // The lines after the first Backend: heading; a test running doctor again reads the last.
  const backendLines = Effect.map(TestConsole.logLines, (lines) => lines.slice(lines.indexOf("Backend:") + 1));
  const outdated = (found: string, advice: string) =>
    `  outdated  bercail on box is v${found}, this computer's is v${V} (run bercail update ${advice})`;

  posixOnly(
    "asks a client's backend only the fixed help query, the name one argv value, and shows none of its streams",
    () =>
      Effect.gen(function* () {
        const name = "synthetic box";
        const err = Buffer.from([0xff, ...Buffer.from(" synthetic-secret\n")]);
        const home = client(`[herdr]\nbackend = '${name}'\n`, `synthetic banner\nbercail v${V}\nBuild: ${SHA}\n`, err);
        yield* run.pipe(Effect.provide(host(linux, home.env)));
        expect(yield* backendLines).toEqual([`  ok  backend ${name} runs bercail v${V}`]);
        const script =
          'command -v bercail >/dev/null || PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"; bercail help';
        const argv = ["exec", "--on", name, "--timeout", "30", "bash", "-lc", script, ""];
        expect(readFileSync(`${home.hc}.argv`, "latin1").split("\0")).toEqual(argv);
        expect(readFileSync(`${home.hc}.stdin`)).toHaveLength(0);
        // Only jq reads hc's stderr, as its bytes; its message comes before hc's status.
        expect(readFileSync(`${home.jq}.stdin`)).toEqual(err);
        writeFileSync(`${home.jq}.says`, "no machine named box\0\n\n");
        writeFileSync(`${home.hc}.status`, "1");
        yield* Effect.flip(run.pipe(Effect.provide(host(linux, home.env))));
        expect((yield* TestConsole.logLines).at(-1)).toBe(
          `  unreachable  backend ${name}: no machine named box (hc machine ls shows the machines added here)`,
        );
        writeFileSync(`${home.hc}.status`, "0");
        writeFileSync(home.jq, `#!/bin/sh\n[ "$1" != -r ] || kill -TERM $$\n`);
        yield* Effect.flip(run.pipe(Effect.provide(host(linux, home.env))));
        expect((yield* TestConsole.logLines).at(-1)).toBe(
          `  unchecked  backend ${name}: jq could not read hc's response`,
        );
        expect((yield* TestConsole.logLines).join("\n")).not.toContain("synthetic-secret");
      }),
  );

  // hc's stdout and status, and the line doctor prints for them; ok passes, the rest fail.
  const other = "2".repeat(40);
  const answers: ReadonlyArray<[string, number, string]> = [
    [`bercail v${V}\n\nBuild: ${other}`, 0, `  ok  backend box runs bercail v${V}`],
    [`bercail v${V}\nBuild: dirty\n`, 0, `  ok  backend box runs bercail v${V}`],
    [
      `bercail v${V}\nBuild: ${other}\n`,
      0,
      `  mismatch  bercail on box is v${V} at ${other}, this client was deployed from ${SHA} (install the same release or commit on both)`,
    ],
    [`bercail v0.1.0\nBuild: ${other}\n`, 0, outdated("0.1.0", "on box")],
    ["bercail v99.0.0\n", 0, outdated("99.0.0", "here")],
    [`bercail v${V}-rc.1\n`, 0, outdated(`${V}-rc.1`, "on the older one")],
    [`bercail v${V}\r\nbercail v\n`, 0, outdated("unknown", "on the older one")],
    [`bercail v${V}\n`, 127, "  missing  bercail on box (exit 127; install bercail there)"],
  ];
  for (const [out, status, line] of answers) {
    posixOnly(
      `says ${line.trim().split("  ")[0]} for a backend that prints ${JSON.stringify(out)} and exits ${status}`,
      () =>
        Effect.gen(function* () {
          const home = client(BOX, out);
          writeFileSync(`${home.hc}.status`, String(status));
          const exit = yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
          expect(yield* backendLines).toEqual([line]);
          expect(exit._tag).toBe(line.startsWith("  ok  ") ? "Success" : "Failure");
        }),
    );
  }

  posixOnly(
    "names the clone update checks as install_src_dir picks it: INSTALL_SRC, the running tree, the recorded one",
    () =>
      Effect.gen(function* () {
        const home = client(BOX, "bercail v99.0.0\n");
        const [given, running, recorded] = ["given", "running", "recorded"].map((dir) => {
          mkdirSync(join(sourceTree(join(home.home, dir), ""), ".git"));
          return join(home.home, dir);
        });
        writeFileSync(join(home.share, "source-path"), `${recorded}\n`);
        // An empty BERCAIL_ROOT is no tree, never /.
        const picks: ReadonlyArray<Record<string, string>> = [
          { INSTALL_SRC: given!, BERCAIL_ROOT: running! },
          { BERCAIL_ROOT: running! },
          { BERCAIL_ROOT: "" },
        ];
        for (const vars of picks) {
          yield* Effect.exit(
            run.pipe(Effect.provideService(Env, stringEnv(vars)), Effect.provide(host(linux, home.env))),
          );
        }
        const named = (yield* TestConsole.logLines).filter((line) => String(line).startsWith("  outdated  "));
        expect(named).toEqual(
          [given, running, recorded].map((src) =>
            outdated("99.0.0", `here: it checks ${src} against the latest release and names the checkout`),
          ),
        );
      }),
  );

  posixOnly("reaches no backend without hc, or one it cannot name or reach unchanged, and fails", () =>
    Effect.gen(function* () {
      const none = client(BOX, "");
      rmSync(none.hc);
      yield* Effect.flip(run.pipe(Effect.provide(host(linux, none.env))));
      expect(yield* backendLines).toEqual(["  unchecked  backend box: no hc here to reach it"]);
      const nul = client('[herdr]\nbackend = "bo\0x"\n', `bercail v${V}\n`);
      yield* Effect.flip(run.pipe(Effect.provide(host(linux, nul.env))));
      expect(existsSync(`${nul.hc}.argv`)).toBe(false);
      const twoBoms = client(`\uFEFF\uFEFF${BOX}`, `bercail v${V}\n`);
      yield* Effect.flip(run.pipe(Effect.provide(host(linux, twoBoms.env))));
      expect(existsSync(`${twoBoms.hc}.argv`)).toBe(false);
      const noJq = client(BOX, `bercail v${V}\n`);
      rmSync(noJq.jq);
      yield* Effect.flip(run.pipe(Effect.provide(host(linux, noJq.env))));
      expect(existsSync(`${noJq.hc}.argv`)).toBe(false);
      const lossy = client(Buffer.from('[herdr]\nbackend = "box\xff"\n', "latin1"), "");
      trap(lossy.home, lossy.bin, "hc");
      yield* Effect.flip(run.pipe(Effect.provide(host(linux, lossy.env))));
      expect((yield* TestConsole.logLines).at(-1)).toBe("  unchecked  backend: config.toml's bytes are not UTF-8");
      const env = client(BOX, "");
      trap(env.home, env.bin, "hc");
      yield* Effect.flip(
        run.pipe(Effect.provideService(Env, stringEnv({ CHOICE: "�" })), Effect.provide(host(linux, env.env))),
      );
      expect((yield* TestConsole.logLines).at(-1)).toBe(
        "  unchecked  backend box: this environment cannot reach hc unchanged",
      );
      expect([existsSync(join(lossy.home, "ran")), existsSync(join(env.home, "ran"))]).toEqual([false, false]);
    }),
  );

  posixOnly(
    "compares the backend's build with the deployed share's clone, never GIT_DIR's or the working directory's",
    () =>
      Effect.gen(function* () {
        const home = client(BOX, `bercail v${V}\nBuild: ${SHA}\n`);
        rmSync(join(home.share, "build-id"));
        writeFileSync(join(home.bin, "git"), '#!/bin/sh\ncommand -p git "$@"\n', { mode: 0o755 });
        const git = (dir: string, ...args: Array<string>) =>
          execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
            env: { PATH: process.env.PATH!, HOME: home.home },
          })
            .toString()
            .trim();
        const elsewhere = mkdtempSync(join(home.home, "other-"));
        cpSync(home.share, elsewhere, { recursive: true });
        for (const dir of [home.share, elsewhere]) {
          git(dir, "init", "-q");
          git(dir, "add", "-A");
          git(dir, "commit", "-q", "--allow-empty", "-m", dir);
        }
        vi.stubEnv("GIT_DIR", join(elsewhere, ".git"));
        vi.stubEnv("GIT_WORK_TREE", elsewhere);
        vi.stubEnv("GIT_COMMON_DIR", join(elsewhere, ".git"));
        const remote = git(elsewhere, "rev-parse", "HEAD");
        writeFileSync(`${home.hc}.out`, `bercail v${V}\nBuild: ${remote}\n`);
        yield* Effect.flip(run.pipe(Effect.provide(host(linux, home.env))));
        expect(yield* backendLines).toEqual([
          `  mismatch  bercail on box is v${V} at ${remote}, this client was deployed from ${git(home.share, "rev-parse", "HEAD")} (install the same release or commit on both)`,
        ]);
      }),
  );

  posixOnly(
    "takes the deployed build only from a build-id whose first line is a commit, through a link and never a FIFO",
    () =>
      Effect.gen(function* () {
        const home = client(BOX, `bercail v${V}\nBuild: ${other}\n`);
        const id = join(home.share, "build-id");
        writeFileSync(join(home.home, "id"), `\0${SHA}\nrest`);
        rmSync(id);
        symlinkSync(join(home.home, "id"), id);
        yield* Effect.exit(run.pipe(Effect.provide(host(linux, home.env))));
        for (const write of [
          () => writeFileSync(id, `${SHA}0`),
          () => writeFileSync(id, ` ${SHA}`),
          () => execFileSync("mkfifo", [id]),
        ]) {
          rmSync(id);
          write();
          yield* run.pipe(Effect.provide(host(linux, home.env)));
        }
        const lines = (yield* TestConsole.logLines).filter((line) => /^  (ok  backend |mismatch  )/.test(String(line)));
        expect(lines).toEqual([
          `  mismatch  bercail on box is v${V} at ${other}, this client was deployed from ${SHA} (install the same release or commit on both)`,
          ...Array(3).fill(`  ok  backend box runs bercail v${V}`),
        ]);
      }),
  );

  posixOnly("names no older side when sort cannot order the two versions, and checks no backend that floods hc", () =>
    Effect.gen(function* () {
      const home = client(BOX, "bercail v99.0.0\n");
      rmSync(join(home.bin, "sort"));
      yield* Effect.flip(run.pipe(Effect.provide(host(linux, home.env))));
      expect(yield* backendLines).toEqual([outdated("99.0.0", "on the older one")]);
      writeFileSync(`${home.hc}.out`, "x".repeat(2 ** 20 + 1));
      yield* Effect.flip(run.pipe(Effect.provide(host(linux, home.env))));
      expect((yield* TestConsole.logLines).at(-1)).toBe(
        "  unchecked  backend box: hc did not finish, or printed more than doctor reads",
      );
    }),
  );

  // doctor_desk_restore's warning for an installed hc at VERSION.
  const oldHc = (version: string) =>
    `  warning  installed hc ${version} predates Herdr's own resume: desks come back after a reboot by themselves only on herdr-core 0.1.23 or newer (else bercail desk restore)`;
  // An hc at PATH whose stdout is OUT, its stderr a newer version, exiting
  // STATUS; each run adds its argv to PATH.argv.
  const hcSays = (path: string, out: string | Uint8Array, status = 0) => {
    mkdirSync(dirname(path), { recursive: true });
    const script = `#!/bin/sh\nprintf '%s\\n' "$@" >>"$0.argv"\ncat "$0.out"\necho 9.9.9 >&2\nexit ${status}\n`;
    writeFileSync(path, script, { mode: 0o755 });
    writeFileSync(`${path}.out`, out);
  };
  // One doctor run on HOME, ENV over its own: its lines but NO_TODOS, its warnings about hc, and whether it passed.
  const resumeRun = (
    home: { env: Record<string, string> },
    env: Record<string, string> = {},
    platform = linux,
    doctor = run,
  ) =>
    Effect.gen(function* () {
      const before = (yield* TestConsole.logLines).length;
      const exit = yield* Effect.exit(doctor.pipe(Effect.provide(host(platform, { ...home.env, ...env }))));
      const all = (yield* TestConsole.logLines).slice(before).map(String);
      const lines = all.filter((line) => !NO_TODOS.test(line));
      return { lines, warned: lines.filter((line) => line.includes("predates")), passed: exit._tag === "Success" };
    });

  posixOnly("warns, failing nothing, when the installed hc predates Herdr's own resume, on Linux and macOS", () =>
    Effect.gen(function* () {
      for (const platform of [linux, macos]) {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        const hc = join(home.bin, "hc");
        // Its stdout's version counts even when it exits non-zero; stderr's never does.
        hcSays(hc, "hc v0.1.22\n", 3);
        const old = yield* resumeRun(home, {}, platform);
        expect([old.lines.slice(-1), old.passed]).toEqual([[oldHc("0.1.22")], true]);
        expect(readFileSync(`${hc}.argv`, "utf8")).toBe("--version\n");
        hcSays(hc, "hc 0.1.23\n");
        expect(yield* resumeRun(home, {}, platform)).toMatchObject({ warned: [], passed: true });
        // A failure elsewhere still fails doctor, warning or not.
        rmSync(home.helper);
        hcSays(hc, "hc 0.1.22\n");
        expect(yield* resumeRun(home, {}, platform)).toMatchObject({ warned: [oldHc("0.1.22")], passed: false });
      }
    }),
  );

  // What hc --version prints, and the version Bash's parse_version and
  // version_at_least warn about, if any.
  const hcOutputs: ReadonlyArray<[string | Uint8Array, string | undefined]> = [
    ["hc\r0.1.22\r\n", "0.1.22"],
    ["\0hc 0.1.\u000022\n", "0.1.22"],
    ["hc 0.1.22-rc1 v0.1.9 0.1.8\n", "0.1.9"],
    [Uint8Array.of(0xff, 0x0a, ...Buffer.from("0.1.22")), "0.1.22"],
    // IFS splits on ASCII space, tab, CR and LF alone.
    ["hc 0.1.22\u00a0\n", undefined],
    [Uint8Array.of(...Buffer.from("hc 0.1.22"), 0xa0), undefined],
    ["hc\v0.1.22 \f0.1.21\n", undefined],
    // Digits are ASCII, where some locales' [0-9] in Bash takes fullwidth ones too.
    ["hc \uff10.\uff11.\uff12\n", undefined],
    ["", undefined],
    // Each part wraps at 64 bits: 2^64 is 0, 2^64 + 23 is 23, 2^63 is negative.
    ["0.18446744073709551616.0\n", "0.18446744073709551616.0"],
    ["0.18446744073709551639.0\n", undefined],
    ["0.9223372036854775808.0\n", "0.9223372036854775808.0"],
  ];
  posixOnly("reads hc's version as Bash splits and compares it", () =>
    Effect.gen(function* () {
      const home = healthyHome();
      for (const [out, version] of hcOutputs) {
        hcSays(join(home.bin, "hc"), out);
        expect([out, (yield* resumeRun(home)).warned]).toEqual([out, version === undefined ? [] : [oldHc(version)]]);
      }
    }),
  );

  posixOnly(
    "asks only the hc HC_BIN names, as one path, and PATH only for a bare name it can follow as Bash does",
    () =>
      Effect.gen(function* () {
        const home = healthyHome();
        const onPath = join(home.bin, "hc");
        const spaced = join(home.home, "my hc", "hc tool");
        hcSays(onPath, "0.1.22\n");
        hcSays(spaced, "0.1.21\n");
        hcSays(join(home.bin, "hc tool"), "0.1.20\n");
        hcSays(join(home.bin, "hc\uFFFD"), "0.1.19\n");
        const warned = (env: Record<string, string>) => Effect.map(resumeRun(home, env), (result) => result.warned);
        expect(yield* warned({ HC_BIN: spaced })).toEqual([oldHc("0.1.21")]);
        expect(yield* warned({ HC_BIN: "hc tool" })).toEqual([oldHc("0.1.20")]);
        expect(existsSync(`${onPath}.argv`)).toBe(false);
        // Set but nothing there: no claim, and no other hc instead.
        expect(yield* warned({ HC_BIN: join(home.home, "absent") })).toEqual([]);
        expect(yield* warned({ HC_BIN: "hc\uFFFD" })).toEqual([]);
        for (const lost of ["~/bin", "~+/bin", "/x\uFFFD"]) {
          expect(yield* warned({ PATH: `${lost}:${home.bin}` })).toEqual([]);
        }
        expect(existsSync(`${onPath}.argv`)).toBe(false);
        expect(existsSync(join(home.bin, "hc\uFFFD.argv"))).toBe(false);
        // A path skips PATH, whatever it holds; empty is unset.
        expect(yield* warned({ HC_BIN: spaced, PATH: `~/bin:${home.bin}` })).toEqual([oldHc("0.1.21")]);
        expect(yield* warned({ HC_BIN: "" })).toEqual([oldHc("0.1.22")]);
      }),
  );

  it.skipIf(process.platform === "win32")("an absent PATH does not select hc in cwd; an empty PATH does", () => {
    const home = mkdtempSync(join(scratchHome, "path-"));
    const hc = join(home, "private-hc");
    const argv = `${hc}.argv`;
    writeFileSync(hc, '#!/bin/sh\nprintf "%s\\n" "$@" >>"$0.argv"\necho 0.1.22\n', { mode: 0o755 });
    for (const [env, asked] of [
      [{ HC_BIN: "private-hc" }, false],
      [{ HC_BIN: "private-hc", PATH: "" }, true],
      [{ HC_BIN: hc }, true],
    ] as const) {
      const doctor = spawnSync(process.execPath, [join(import.meta.dirname, "../src/main.ts"), "doctor"], {
        cwd: home,
        env: { HOME: home, ...roots(home), ...env },
        encoding: "utf8",
      });
      expect(doctor.status).toBe(1); // the private home has none of the required tools
      expect(doctor.stdout.split("\n").includes(oldHc("0.1.22"))).toBe(asked);
      expect(existsSync(argv)).toBe(asked);
      if (asked) {
        expect(readFileSync(argv, "utf8")).toBe("--version\n");
        rmSync(argv);
      }
    }
  });

  it.live.skipIf(process.platform === "win32")(
    "gives an hc that hangs and ignores TERM 5s, then kills it and what it started, and claims nothing",
    () =>
      Effect.gen(function* () {
        const home = healthyHome();
        const hc = join(home.bin, "hc");
        writeFileSync(
          hc,
          `#!/bin/sh\ntrap '' TERM\n(exec sleep 60) &\necho $! >"$0.helper"\necho $$ >"$0.leader"\necho 0.1.22\nexec sleep 60\n`,
          { mode: 0o755 },
        );
        const started = Date.now();
        // Live, for the real clock, but with a console the run's lines can be read from.
        expect((yield* resumeRun(home).pipe(Effect.provide(TestConsole.layer))).warned).toEqual([]);
        expect(Date.now() - started).toBeLessThan(15_000);
        const alive = (pid: number) => {
          try {
            process.kill(pid, 0);
            return true;
          } catch {
            return false;
          }
        };
        const pids = ["leader", "helper"].map((name) => Number(readFileSync(`${hc}.${name}`, "utf8")));
        yield* Effect.promise(() => vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), { timeout: 3000 }));
      }),
  );

  it.effect("never asks hc for its version on a client install or on Windows", () =>
    Effect.gen(function* () {
      const spawned: Array<string> = [];
      const env = { USERPROFILE: "C:\\Users\\a", LOCALAPPDATA: "F:\\Local", Path: "D:\\bin", PATHEXT: ".EXE" };
      yield* Effect.exit(raw.pipe(Effect.provide(hostWith(windows, env, { "D:\\bin\\hc.exe": "" }, spawned))));
      expect(yield* TestConsole.logLines).toContain("  ok  hc (D:\\bin\\hc.exe)");
      expect(yield* TestConsole.logLines).not.toContain(RUNTIME);
      expect(spawned).toEqual([]);
      if (process.platform === "win32") {
        return;
      }
      const client = healthyHome();
      writeFileSync(join(client.share, "install-mode"), "client\n");
      hcSays(join(client.bin, "hc"), "0.1.22\n");
      gitSays(client.bin, "a".repeat(40));
      // A full doctor would probe this source. The client must not, even silently.
      const source = join(client.home, "source");
      mkdirSync(join(source, ".git"), { recursive: true });
      const { lines, warned } = yield* resumeRun(client, { BERCAIL_ROOT: source }, linux, raw);
      expect([lines.includes(RUNTIME), warned]).toEqual([false, []]);
      expect(existsSync(join(client.bin, "hc.argv"))).toBe(false);
      expect(existsSync(join(client.bin, "git.argv"))).toBe(false);
    }),
  );

  // A healthy home with a repo's desk secret: a 0600 file holding TOKEN in a
  // 0700 folder, bstack's shim answering as a service account and logging the
  // file it is given and its argv, a git that finds no checkout, and the real
  // jq for the shim's answer. config.toml gets the tables a case writes.
  const TOKEN = "ops_canary-token";
  const secretHome = () => {
    const home = healthyHome();
    writeFileSync(home.helper, "");
    const repo = join(home.home, "work/repo");
    const secret = join(home.home, "secrets/repo.op");
    const shim = join(home.share, "pi/op-shim/op");
    mkdirSync(repo, { recursive: true });
    mkdirSync(dirname(secret), { mode: 0o700 });
    mkdirSync(dirname(shim));
    writeFileSync(secret, `${TOKEN}\n`, { mode: 0o600 });
    const answer = `printf '%s\\n' "$BERCAIL_OP_SERVICE_ACCOUNT" "$@" >>"$0.argv"\ncat "$0.out"\n`;
    writeFileSync(shim, `#!/bin/sh\n${answer}`, { mode: 0o755 });
    writeFileSync(`${shim}.out`, '{"user_type":"SERVICE_ACCOUNT"}\n');
    writeFileSync(join(home.bin, "git"), '#!/bin/sh\n[ "$#" != 3 ]\n');
    writeFileSync(join(home.bin, "jq"), '#!/bin/sh\n[ "$2" = ".user_type // empty" ] && exec jq "$@"\nexit 0\n');
    const table = (scope: string, file = secret) => `[desk_secrets."${scope}"]\nop_service_account = "${file}"\n`;
    const configure = (tables: string, file = join(home.home, ".config/bercail/config.toml")) =>
      writeFileSync(file, tables, { flag: "a" });
    return { ...home, repo, secret, shim, table, configure };
  };
  const secretOk = (scope: string) => `  ok  desk secret for ${scope}: present, 0600, service account`;

  posixOnly(
    "checks a repo's desk secret through the shim, on Linux and macOS, and fails on one that cannot sign in",
    () =>
      Effect.gen(function* () {
        for (const platform of [linux, macos]) {
          const home = secretHome();
          home.configure(home.table(home.repo));
          const ok = yield* resumeRun(home, {}, platform);
          expect([ok.lines.slice(-1), ok.passed]).toEqual([[secretOk(home.repo)], true]);
          expect(readFileSync(`${home.shim}.argv`, "utf8")).toBe(`${home.secret}\nwhoami\n--format\njson\n`);
          writeFileSync(`${home.shim}.out`, `{"user_type":"HUMAN","email":"${TOKEN}"}\n`);
          const human = yield* resumeRun(home, {}, platform);
          expect([human.lines.slice(-1), human.passed]).toEqual([
            [
              `  failing  desk secret for ${home.repo}: op whoami through the shim is not a service account (an expired or revoked token?)`,
            ],
            false,
          ]);
          expect([...ok.lines, ...human.lines].join("\n")).not.toContain(TOKEN);
        }
      }),
  );

  posixOnly("reads desk secrets from the config file bash reads, a repo by its physical path, each scope once", () =>
    Effect.gen(function* () {
      const home = secretHome();
      // Not UserConfig's file: BERCAIL_CONFIG, else XDG_CONFIG_HOME's. ~/ is HOME in a scope and in a file.
      const elsewhere = join(home.home, "elsewhere.toml");
      home.configure(home.table("~/work/repo", "~/secrets/repo.op"), elsewhere);
      const named = yield* resumeRun(home, { BERCAIL_CONFIG: elsewhere });
      expect(named.lines.slice(-1)).toEqual([secretOk("~/work/repo")]);
      mkdirSync(join(home.home, "xdg/bercail"), { recursive: true });
      renameSync(elsewhere, join(home.home, "xdg/bercail/config.toml"));
      const xdg = yield* resumeRun(home, { XDG_CONFIG_HOME: join(home.home, "xdg") });
      expect(xdg.lines.slice(-1)).toEqual([secretOk("~/work/repo")]);
      expect((yield* resumeRun(home)).lines.slice(-1)).toEqual([LEAD_OK]);
      // A link to the repo is the repo: the first table's file answers for both
      // names. A scope with a backslash is never the path bash looks up.
      const link = join(home.home, "work/link");
      symlinkSync(home.repo, link);
      const tables = [link, home.repo, link].map((scope, i) => home.table(scope, i === 0 ? home.secret : "/none"));
      home.configure(tables.join("") + home.table(String.raw`${home.home}/work\\repo`));
      const linked = yield* resumeRun(home);
      expect(linked.lines.slice(-2)).toEqual([secretOk(link), secretOk(home.repo)]);
    }),
  );

  // Name, the file a case leaves for the repo, and why it is unusable: the first reason that holds.
  type SecretHome = ReturnType<typeof secretHome>;
  const checkout = ({ bin }: SecretHome) => writeFileSync(join(bin, "git"), "#!/bin/sh\n");
  const secretCases: ReadonlyArray<[string, (home: SecretHome) => string, (file: string) => string]> = [
    ["a relative path", () => "secrets/none", (file) => `${file} is not an absolute path`],
    ["no file", ({ secret }) => `${secret}.none`, (file) => `${file} does not exist`],
    [
      "a dangling link",
      ({ secret }) => (symlinkSync("nowhere", `${secret}.link`), `${secret}.link`),
      (file) => `${file} is not a regular file`,
    ],
    [
      "a link to a usable file",
      ({ secret }) => (symlinkSync(secret, `${secret}.link`), `${secret}.link`),
      (file) => `${file} is not a regular file`,
    ],
    [
      "a loose file in an open folder",
      ({ secret }) => (chmodSync(secret, 0o604), chmodSync(dirname(secret), 0o755), secret),
      (file) => `${file} is readable by others; chmod 600 it`,
    ],
    [
      "an empty file in an open folder of a checkout",
      (home) => (writeFileSync(home.secret, ""), chmodSync(dirname(home.secret), 0o750), checkout(home), home.secret),
      (file) => `${dirname(file)} is open to others; chmod 700 it`,
    ],
    [
      "a private folder reached through a link",
      ({ home, secret }) => (symlinkSync(dirname(secret), join(home, "link")), join(home, "link/repo.op")),
      (file) => `${dirname(file)} is open to others; chmod 700 it`,
    ],
    [
      "a loose folder named with a doubled separator",
      ({ secret }) => (chmodSync(dirname(secret), 0o755), `${dirname(secret)}//repo.op`),
      (file) => `${file.slice(0, -"//repo.op".length)} is open to others; chmod 700 it`,
    ],
    [
      "an empty file in a checkout",
      (home) => (writeFileSync(home.secret, ""), checkout(home), home.secret),
      (file) => `${file} is inside a git checkout; move it outside every repo and worktree`,
    ],
    [
      "an empty systemd credential",
      ({ secret }) => (writeFileSync(`${secret}.cred`, "", { mode: 0o600 }), `${secret}.cred`),
      (file) => `${file} is empty`,
    ],
    [
      "a systemd credential with no systemd-creds",
      ({ secret }) => (writeFileSync(`${secret}.cred`, "sealed", { mode: 0o600 }), `${secret}.cred`),
      (file) => `${file} is a systemd credential and systemd-creds is not installed`,
    ],
  ];
  posixOnly("reads no desk secret without jq, as bash reads its tables through it, and never asks the shim", () =>
    Effect.gen(function* () {
      const home = secretHome();
      home.configure(home.table(home.repo));
      rmSync(join(home.bin, "jq"));
      const { lines } = yield* resumeRun(home);
      expect(lines.filter((line) => line.includes("desk secret"))).toEqual([]);
      expect(existsSync(`${home.shim}.argv`)).toBe(false);
    }),
  );

  for (const [name, arrange, problem] of secretCases) {
    posixOnly(`refuses ${name} as a desk secret, failing, and never asks the shim`, () =>
      Effect.gen(function* () {
        const home = secretHome();
        const file = arrange(home);
        home.configure(home.table(home.repo, file));
        const { lines, passed } = yield* resumeRun(home);
        const line = `  unusable  desk secret for ${home.repo}: ${problem(file)}. Its desks ask the 1Password app instead`;
        expect([lines.slice(-1), passed]).toEqual([[line], false]);
        expect(existsSync(`${home.shim}.argv`)).toBe(false);
      }),
    );
  }

  // A healthy home with todo targets: todo.json as `bercail todo target add`
  // writes it, the real jq but for the two files healthyHome has none of, and
  // a basecamp that logs its argv, then runs what `says` gave `auth` or `todolists`.
  const BC_TOKEN = "bc_canary-token";
  const todoHome = () => {
    const home = healthyHome();
    writeFileSync(home.helper, "");
    const stub = "*herdr-app/keys.json | *.pi/agent/settings.json) exit 0 ;;";
    writeFileSync(join(home.bin, "jq"), `#!/bin/sh\ncase "$*" in ${stub} esac\nexec jq "$@"\n`);
    const basecamp = join(home.bin, "basecamp");
    writeFileSync(basecamp, `#!/bin/sh\nprintf '%s\\n' "$*" >>"$0.argv"\n. "$0.$1"\n`, { mode: 0o755 });
    const says = (to: string, script: string) => writeFileSync(`${basecamp}.${to}`, script);
    says("auth", `echo '{"ok":true,"data":{"authenticated":true,"token":"${BC_TOKEN}"}}'`);
    says("todolists", `echo '{"ok":true,"data":{"title":"bercail","bucket":{"name":"Home"}}}'`);
    const targets = (all: Record<string, unknown>) =>
      writeFileSync(join(home.home, ".config/bercail/todo.json"), JSON.stringify({ targets: all }, undefined, 2));
    const list = { backend: "basecamp", account: 111, project: "222", todolist: "333" };
    return { ...home, basecamp, says, targets, list };
  };
  const todoOk = (name: string) => `  ok  todos ${name}: basecamp, logged in; to-do list "bercail" in Home`;

  posixOnly("checks each todo target in name order, one of no value or of a backend bercail lacks too", () =>
    Effect.gen(function* () {
      const home = todoHome();
      home.targets({ zeta: home.list, alpha: null, mid: { backend: "trello" } });
      const { lines, passed } = yield* resumeRun(home);
      const todos = [
        '  unknown  todos alpha: no todo target "alpha"; the targets are: alpha, mid, zeta (bercail todo target list)',
        '  unknown  todos mid: todo target "mid" names backend "trello", which bercail does not have (it has: basecamp)',
        todoOk("zeta"),
      ];
      expect([lines.slice(-3), passed]).toEqual([todos, true]);
      const asked = "auth status --json\ntodolists show 333 --in 222 --account 111 --json\n";
      expect(readFileSync(`${home.basecamp}.argv`, "utf8")).toBe(asked);
      expect(lines.join("\n")).not.toContain(BC_TOKEN);
    }),
  );

  posixOnly("asks the basecamp BASECAMP_BIN names, and one that names none is a missing CLI", () =>
    Effect.gen(function* () {
      const home = todoHome();
      home.targets({ home: home.list });
      const named = join(home.home, "my basecamp");
      writeFileSync(named, `#!/bin/sh\necho "$1" >>"$0.argv"\nexec "${home.basecamp}" "$@"\n`, { mode: 0o755 });
      expect((yield* resumeRun(home, { BASECAMP_BIN: named })).lines.at(-1)).toBe(todoOk("home"));
      expect(readFileSync(`${named}.argv`, "utf8")).toBe("auth\ntodolists\n");
      const missing = "the basecamp CLI is not installed (https://github.com/basecamp/basecamp-cli)";
      const gone = yield* resumeRun(home, { BASECAMP_BIN: "basecamp-none" });
      expect(gone.lines.at(-1)).toBe(`  missing  todos home: basecamp, ${missing}`);
    }),
  );

  // What `todolists show` does, and what doctor says of it: the answer's own
  // error, else stderr's first 300 bytes, else its status.
  const unreachable: ReadonlyArray<[string, string]> = [
    [
      String.raw`printf '%s' '{"ok":false,"error":{"message":"gone\nfor good  "}}'; echo "not shown" >&2`,
      "gone for good",
    ],
    [`echo '{"ok":true}'; printf '%400s' | tr ' ' x >&2`, "x".repeat(300)],
    ["exit 3", "exit 3"],
  ];
  posixOnly("a list that does not answer is unreachable, with why in one line, failing nothing", () =>
    Effect.gen(function* () {
      const home = todoHome();
      home.targets({ home: home.list });
      for (const [script, why] of unreachable) {
        home.says("todolists", script);
        const { lines, passed } = yield* resumeRun(home);
        const line = `  unreachable  todos home: basecamp, logged in, but to-do list 333 does not answer: basecamp todolists show failed: ${why}`;
        expect([lines.slice(-1), passed]).toEqual([[line], true]);
      }
    }),
  );

  posixOnly(
    "says todos are broken with no jq to read them, todo.json's words when there is one, and never asks basecamp",
    () =>
      Effect.gen(function* () {
        const home = todoHome();
        rmSync(join(home.bin, "jq"));
        yield* Effect.exit(raw.pipe(Effect.provide(host(linux, home.env))));
        expect(yield* TestConsole.logLines).toContain("  broken  todos: jq: command not found");
        home.targets({ home: home.list });
        yield* Effect.exit(raw.pipe(Effect.provide(host(linux, home.env))));
        const file = join(home.home, ".config/bercail/todo.json");
        expect(yield* TestConsole.logLines).toContain(
          `  broken  todos: ${file} is not the JSON bercail todo writes; fix it, or move it away and add the targets again`,
        );
        expect(existsSync(`${home.basecamp}.argv`)).toBe(false);
      }),
  );

  // What hangs and ignores TERM, with a child: basecamp's login, or the jq that
  // writes the list's ok line. Either way the target's whole check gets 15s.
  const HANG = `trap '' TERM\n(exec sleep 60) &\necho $! $$ >"$0.pids"\nexec sleep 60\n`;
  for (const hangs of ["basecamp", "jq"] as const) {
    it.live.skipIf(process.platform === "win32")(
      `gives a target whose ${hangs} hangs and ignores TERM 15s in all, then kills it and what it started`,
      () =>
        Effect.gen(function* () {
          const home = todoHome();
          home.targets({ home: home.list });
          const pids = hangs === "basecamp" ? `${home.basecamp}.pids` : join(home.bin, "jq.pids");
          if (hangs === "basecamp") {
            home.says("auth", HANG);
          } else {
            const jq = join(home.bin, "jq");
            writeFileSync(jq, readFileSync(jq, "utf8").replace("esac", `*to-do\\ list*)\n${HANG};;\nesac`));
          }
          const started = Date.now();
          const { lines, passed } = yield* resumeRun(home).pipe(Effect.provide(TestConsole.layer));
          const line = "  --  todos home: basecamp, did not answer within 15s";
          expect([lines.slice(-1), passed]).toEqual([[line], true]);
          expect(Date.now() - started).toBeGreaterThanOrEqual(15_000);
          const left = readFileSync(pids, "utf8").trim().split(" ").map(Number);
          const gone = () => left.forEach((pid) => expect(() => process.kill(pid, 0)).toThrow());
          yield* Effect.promise(() => vi.waitFor(gone, { timeout: 3000 }));
        }),
    );
  }

  // A todoHome whose git names REPO, an Entire repo with SETTINGS, the checkout
  // doctor runs from, answers for its hooks folder, and fails any other
  // question; and an entire whose `auth status` runs AUTH.
  const entireHome = (settings: object, auth = ":") => {
    const home = todoHome();
    const repo = join(home.home, "repo");
    mkdirSync(join(repo, ".entire"), { recursive: true });
    writeFileSync(join(repo, ".entire/settings.json"), JSON.stringify(settings));
    const says = `*--show-toplevel) echo "${repo}" ;; *hooks) echo "${repo}/hooks" ;; *) exit 1 ;;`;
    writeFileSync(join(home.bin, "git"), `#!/bin/sh\ncase "$*" in ${says} esac\n`);
    const entire = join(home.bin, "entire");
    const script = `#!/bin/sh\ncase "$1" in version) echo 'Entire CLI 0.13.4' ;; *)\n${auth} ;;\nesac\n`;
    writeFileSync(entire, script, { mode: 0o755 });
    return { ...home, repo, entire };
  };

  posixOnly("in an Entire repo with no jq to read its settings, says it is off, as Bash does", () =>
    Effect.gen(function* () {
      const home = entireHome({});
      rmSync(join(home.bin, "jq"));
      const off = [`Entire (${home.repo}):`, "  ok  off here (enabled: false)"];
      expect((yield* resumeRun(home)).lines.slice(-2)).toEqual(off);
    }),
  );

  linuxOnly(
    "names a gone run's scratch folder unless a live process has it as TMPDIR: never without /proc or grep",
    () => {
      const home = healthyHome();
      const dir = join(home.home, "scratch/7");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(home.home, "scratch/.7"), "");
      writeFileSync(join(home.bin, "du"), '#!/bin/sh\nprintf "8.0K\\t%s\\n" "$2"\n', { mode: 0o755 });
      // No ps here: no run is alive. spawn returns once the holder is sleep.
      const holder = spawn("sleep", ["300"], { env: { TMPDIR: dir }, stdio: "ignore" });
      const section = (platform: Platform["Service"]) =>
        resumeRun(home, {}, platform, raw).pipe(Effect.map(({ lines }) => lines.slice(lines.indexOf(SCRATCH) + 1, -3)));
      const leftover = [`  leftover  ${dir} (8.0K; bercail scratch sweep removes it)`];
      return Effect.gen(function* () {
        expect(readFileSync(`/proc/${holder.pid}/environ`, "latin1")).toBe(`TMPDIR=${dir}\0`);
        expect(yield* section(linux)).toEqual([`  ok  no leftover scratch in ${home.home}/scratch`]);
        expect(yield* section(macos)).toEqual(leftover);
        rmSync(join(home.bin, "grep"));
        expect(yield* section(linux)).toEqual(leftover);
      }).pipe(Effect.ensuring(Effect.sync(() => holder.kill())));
    },
  );

  // df's table, the sweep's record, whether numfmt is there, and the lines under the temp dir's header.
  const tempDirCases: ReadonlyArray<[string, string, boolean, ReadonlyArray<string>]> = [
    ["Used\n- -\n", "{ not json", false, [NO_SWEEP]],
    ["9 0\n", '{"at":"x","removed":1,"days":[2]}', false, [NO_SWEEP]],
    ["79 100", "null", false, ["  ok  last sweep : removed  entries older than  days"]],
    [
      "79 100\n",
      '{"at":"a\\tb","removed":3,"days":2}',
      false,
      ["  ok   used of  (79%)", String.raw`  ok  last sweep a\tb: removed 3 entries older than 2 days`],
    ],
    [
      "Used\n 9223372036854775807  100 \n",
      '{"removed":3,"days":2}',
      true,
      ["  ok  [9223372036854775807] used of [100] (-1%)", "  ok  last sweep 3: removed 2 entries older than  days"],
    ],
  ];
  posixOnly(
    "the temp dir: no line for a df with no size, Bash's 64-bit percent, and the sweep's record as read splits it",
    () =>
      Effect.gen(function* () {
        const home = todoHome();
        const [df, record] = [join(home.bin, "df"), join(home.home, ".local/state/bercail/tmp-sweep.json")];
        mkdirSync(dirname(record), { recursive: true });
        writeFileSync(df, '#!/bin/sh\necho "$*" >"$0.argv"\ncat "$0.out"\n', { mode: 0o755 });
        for (const [table, sweep, numfmt, expected] of tempDirCases) {
          writeFileSync(`${df}.out`, table);
          writeFileSync(record, sweep);
          if (numfmt) {
            writeFileSync(join(home.bin, "numfmt"), '#!/bin/sh\necho "[$3]"\n', { mode: 0o755 });
          }
          const { lines } = yield* resumeRun(home, {}, linux, raw);
          expect(lines.slice(lines.indexOf(tempDir(home.home)) + 1)).toEqual(expected);
        }
        expect(readFileSync(`${df}.argv`, "utf8")).toBe(`-k --output=used,size ${home.home}/system-tmp\n`);
      }),
  );

  // A doctor's lines from the section whose header starts with HEADER on: none without it.
  const from = (lines: ReadonlyArray<string>, header: string) => {
    const start = lines.findIndex((line) => line.startsWith(header));
    return start < 0 ? [] : lines.slice(start);
  };

  posixOnly(
    "test slots: flock is asked of each slot file alone, a live waiter prints with no kill program, and a dead one's file prints nothing and stays",
    () =>
      Effect.gen(function* () {
        const home = todoHome();
        const dir = join(home.home, ".local/state/bercail/test-slots");
        const flock = join(home.bin, "flock");
        // flock holds only slot.1, a stand-in that reaches no real lock. The live
        // waiter is this test's process; no pid is that high.
        const [live, dead] = [`wait.${process.pid}`, "wait.99999999"];
        writeFileSync(flock, '#!/bin/sh\necho "$*" >>"$0.argv"\ncase "$5" in */slot.1) exit 75 ;; esac\n', {
          mode: 0o755,
        });
        mkdirSync(join(dir, "slot.3"), { recursive: true });
        for (const name of ["slot.1", "slot.2", live, dead, "wait.x"]) {
          writeFileSync(join(dir, name), `${name}'s line\n`);
        }
        const section = (env: Record<string, string> = {}) =>
          resumeRun(home, env, linux, raw).pipe(Effect.map(({ lines }) => from(lines, "Test slots")));
        const held = [
          "Test slots (tests/run.sh and the verify-bercail run each take one; [tests] slots = 2):",
          "  held  slot.1's line",
        ];
        expect(yield* section()).toEqual([...held, `  waiting  ${live}'s line`]);
        expect(readFileSync(`${flock}.argv`, "utf8")).toBe(
          `-n -s -E 75 ${dir}/slot.1 true\n-n -s -E 75 ${dir}/slot.2 true\n`,
        );
        expect([dead, "wait.x"].map((name) => existsSync(join(dir, name)))).toEqual([true, true]);
        // A section that only reports: a healthy home with it still passes.
        expect((yield* resumeRun(home)).passed).toBe(true);
        // The folder is XDG_STATE_HOME's when that is set: none there, no section.
        expect(yield* section({ XDG_STATE_HOME: join(home.home, "elsewhere") })).toEqual([]);
      }),
  );

  posixOnly(
    "routines: the loop's last tick is what Bash's printf reads of tick.json's at, in the local zone, and no flock or no running loop fails",
    () =>
      Effect.gen(function* () {
        const home = todoHome();
        const config = join(home.home, ".config/bercail/config.toml");
        const dir = join(home.home, ".local/state/bercail/routines");
        const [lock, tick, flock] = [join(dir, ".loop.lock"), join(dir, "tick.json"), join(home.bin, "flock")];
        appendFileSync(config, '[routine.a]\nrun = "deps"\nevery = "1h"\n');
        mkdirSync(dir, { recursive: true });
        writeFileSync(lock, "");
        // flock's stand-in reaches no real lock: the loop holds its own while flock.held is there.
        writeFileSync(flock, '#!/bin/sh\necho "$*" >>"$0.argv"\n[ ! -e "$0.held" ]\n', { mode: 0o755 });
        writeFileSync(`${flock}.held`, "");
        const section = resumeRun(home, {}, linux, raw).pipe(
          Effect.map(({ lines, passed }) => [from(lines, "Routines ("), passed] as const),
        );
        const header = `Routines ([routine.<name>] in ${config}):`;
        const routine = "  ok  routine a: every 1h";
        const stopped = (last: string) =>
          `  missing  routine loop: not running (${last}); the desk mod starts it while Herdr is open, or run bercail routine start`;
        yield* TestClock.setTime(86_400_000);
        // What Bash 5.3 prints for each, with TZ=UTC: strtoimax's base 0 after
        // white space, a quote's next character, -1 and -2 as now, the epoch for
        // a time localtime cannot hold; no tick for no number or one past 64 bits.
        for (const [at, last] of [
          [1765000000, "last tick 2025-12-06 05:46"],
          [" +1765000000", "last tick 2025-12-06 05:46"],
          [-62167219201, "last tick -1-12-31 23:59"],
          [253402300800, "last tick 10000-01-01 00:00"],
          ["0x3c", "last tick 1970-01-01 00:01"],
          ["010", "last tick 1970-01-01 00:00"],
          ["'A", "last tick 1970-01-01 00:01"],
          [-1, "last tick 1970-01-02 00:00"],
          ["-2", "last tick 1970-01-02 00:00"],
          ["9223372036854775807", "last tick 1970-01-01 00:00"],
          ["9223372036854775808", "never ticked"],
          ["08", "never ticked"],
          ["12 ", "never ticked"],
          [1.5, "never ticked"],
          ["soon", "never ticked"],
          [true, "never ticked"],
          [[1765000000], "never ticked"],
          [false, "never ticked"],
          ["", "never ticked"],
        ] as const) {
          writeFileSync(tick, JSON.stringify({ at }));
          expect(yield* section, JSON.stringify(at)).toEqual([
            [header, `  ok  routine loop: running, ${last}`, routine],
            true,
          ]);
        }
        vi.stubEnv("TZ", "Asia/Kolkata");
        writeFileSync(tick, '{"at":1765000000}');
        expect((yield* section)[0][1]).toBe("  ok  routine loop: running, last tick 2025-12-06 11:16");
        vi.stubEnv("TZ", "UTC");
        // No tick.json, and a lock nobody holds: the loop is not running, and doctor fails.
        rmSync(tick);
        rmSync(`${flock}.held`);
        expect(yield* section).toEqual([[header, stopped("never ticked"), routine], false]);
        const asked = readFileSync(`${flock}.argv`, "utf8");
        expect(asked.split("\n").slice(-2)).toEqual([`-n ${lock} true`, ""]);
        // No lock: flock is not asked. No flock: no routine runs.
        writeFileSync(`${flock}.held`, "");
        rmSync(lock);
        expect(yield* section).toEqual([[header, stopped("never ticked"), routine], false]);
        expect(readFileSync(`${flock}.argv`, "utf8")).toBe(asked);
        rmSync(flock);
        const none =
          "  missing  flock: no routine runs without it; install it (util-linux on Linux, brew install flock on macOS)";
        expect(yield* section).toEqual([[header, none, stopped("never ticked"), routine], false]);
      }),
  );

  posixOnly("routines: each one is read with no jq, which only the loop's last tick needs", () =>
    Effect.gen(function* () {
      const home = todoHome();
      const config = join(home.home, ".config/bercail/config.toml");
      const dir = join(home.home, ".local/state/bercail/routines");
      appendFileSync(config, '[routine.a]\nrun = "deps"\nevery = "1h"\n[routine."b c"]\nrun = "nope"\n');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, ".loop.lock"), "");
      writeFileSync(join(dir, "tick.json"), '{"at":1765000000}');
      // flock's stand-in reaches no real lock: the loop holds its own.
      writeFileSync(join(home.bin, "flock"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      const section = resumeRun(home, {}, linux, raw).pipe(Effect.map(({ lines }) => from(lines, "Routines (")));
      const read = (last: string) => [
        `Routines ([routine.<name>] in ${config}):`,
        `  ok  routine loop: running, ${last}`,
        "  ok  routine a: every 1h",
        '  invalid  routine "b c": a name is letters, digits, - and _, at most 64 of them',
      ];
      expect(yield* section).toEqual(read("last tick 2025-12-06 05:46"));
      rmSync(join(home.bin, "jq"));
      expect(yield* section).toEqual(read("never ticked"));
    }),
  );

  it.live.skipIf(process.platform === "win32")(
    "gives an entire whose login check hangs and ignores TERM 10s, then kills it and what it started: not logged in",
    () =>
      Effect.gen(function* () {
        const home = entireHome({ strategy_options: { push_sessions: false } }, HANG);
        const started = Date.now();
        const { lines, passed } = yield* resumeRun(home).pipe(Effect.provide(TestConsole.layer));
        const login = lines.findIndex((line) => line.includes("logged in to Entire"));
        expect(lines[login]).toBe("  hint  not logged in to Entire; only trails need it (you run: entire login)");
        expect([lines.at(-1), passed]).toEqual(["  ok  checkpoints stay in this clone (push_sessions: false)", true]);
        expect(Date.now() - started).toBeGreaterThanOrEqual(10_000);
        const left = readFileSync(`${home.entire}.pids`, "utf8").trim().split(" ").map(Number);
        const gone = () => left.forEach((pid) => expect(() => process.kill(pid, 0)).toThrow());
        yield* Effect.promise(() => vi.waitFor(gone, { timeout: 3000 }));
      }),
  );

  const sha256 = (data: string) => createHash("sha256").update(data).digest("hex");
  // A git whose rev-parse names its -C folder the checkout root at REVISION;
  // each run adds its argv to git.argv.
  const gitSays = (bin: string, revision: string) =>
    writeFileSync(join(bin, "git"), `#!/bin/sh\nprintf '%s\\n' "$@" >>"$0.argv"\nprintf 'true\\n\\n${revision}\\n'\n`, {
      mode: 0o755,
    });
  // This process's start time, as /proc/self/stat's field 22 gives it.
  const ownTicks = () => {
    const stat = readFileSync("/proc/self/stat", "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  };

  linuxOnly(
    "prints the runtime snapshot after bstack and before hc's warning, a record's fields only as one plain line",
    () =>
      Effect.gen(function* () {
        const home = healthyHome();
        writeFileSync(home.helper, "");
        hcSays(join(home.bin, "hc"), "hc 0.1.22\n");
        const revision = "0123456789abcdef0123456789abcdef01234567";
        gitSays(home.bin, revision);
        const root = join(home.home, "source");
        mkdirSync(join(root, ".git"), { recursive: true });
        mkdirSync(join(root, "shep"));
        writeFileSync(join(root, "shep/SHEP.md"), "new rules\n");
        mkdirSync(join(home.share, "shep"));
        writeFileSync(join(home.share, "shep/SHEP.md"), "old rules\n");
        const state = join(home.home, ".local/state/bercail");
        mkdirSync(join(state, "runtime"), { recursive: true });
        mkdirSync(join(state, "desk-sessions"));
        const live = {
          pid: process.pid,
          start_ticks: ownTicks(),
          desk: null,
          session: "secret-canary",
          generation: "shep-workflow-2",
          guard_generation: "UNKNOWN",
          effective_prompt_sha256: "secret-canary",
        };
        writeFileSync(join(state, "runtime/live.json"), JSON.stringify(live));
        writeFileSync(join(state, "desk-sessions/t9.json"), JSON.stringify({ pid: process.pid, address: "t9" }));
        const shared = (name: string) => `  sha256  ${name} source=UNKNOWN installed=UNKNOWN`;
        const bstack = (rel: string) => `  sha256  bstack/pi/${rel} source=UNKNOWN installed=${sha256(`${rel}\n`)}`;
        const skill = (name: string) =>
          `  sha256  skills/${name}/SKILL.md source=UNKNOWN installed=${sha256(`${name}\n`)}`;
        const report = [
          LEAD_OK,
          UNREACHED,
          "",
          RUNTIME,
          `  source revision  ${revision}`,
          "  installed revision  UNKNOWN (resource fingerprints below)",
          shared("lib/shep.sh"),
          `  sha256  shep/SHEP.md source=${sha256("new rules\n")} installed=${sha256("old rules\n")}`,
          shared("shep/BACKGROUND.md"),
          shared("shep/pi/background.ts"),
          shared("config/pi/extensions/bercail-desk.ts"),
          bstack("extensions/guard.ts"),
          bstack("instructions.md"),
          `  sha256  config/worktrunk/herdr-layout.sh source=UNKNOWN installed=${sha256("")}`,
          ...["handoff", "desk-restore", "how", "why", "unslop", "describe"].map(skill),
          "  loaded  Shep generation=shep-workflow-2 guard=UNKNOWN",
          "  loaded  t9 generation=UNKNOWN guard=UNKNOWN",
          oldHc("0.1.22"),
          ...scratchNone(home.home),
        ];
        const ran = yield* resumeRun(home, { BERCAIL_ROOT: root }, linux, raw);
        expect([ran.lines.slice(ran.lines.indexOf(LEAD_OK)), ran.passed]).toEqual([report, true]);
        expect(readFileSync(join(home.bin, "git.argv"), "utf8")).toBe(
          `-C\n${root}\nrev-parse\n--is-inside-work-tree\n--show-prefix\nHEAD\nrev-parse\n--show-toplevel\n`,
        );
        // An earlier failure still fails doctor, the block the same.
        writeFileSync(join(home.home, ".zshrc"), "");
        const failed = yield* resumeRun(home, { BERCAIL_ROOT: root }, linux, raw);
        expect([failed.lines.slice(failed.lines.indexOf(LEAD_OK)), failed.passed]).toEqual([report, false]);
        writeFileSync(join(home.home, ".zshrc"), "# >>> bercail\n");
        // A field that is no plain one-line text prints UNKNOWN; no other field prints.
        for (const desk of ["t1\n  ok  forged", "t1\rforged", "t1\u2028forged", "t1\u202eforged", "t1\ud800", 7]) {
          writeFileSync(
            join(state, "runtime/live.json"),
            JSON.stringify({ ...live, desk, generation: ["secret-canary"], guard_generation: { s: "secret-canary" } }),
          );
          const hostile = yield* resumeRun(home, { BERCAIL_ROOT: root }, linux, raw);
          expect(hostile.lines.slice(-9)).toEqual([
            "  loaded  UNKNOWN generation=UNKNOWN guard=UNKNOWN",
            "  loaded  t9 generation=UNKNOWN guard=UNKNOWN",
            oldHc("0.1.22"),
            ...scratchNone(home.home),
          ]);
          expect(hostile.lines.join("\n")).not.toMatch(/secret-canary|forged/);
          expect(hostile.passed).toBe(true);
        }
      }),
  );

  posixOnly("says the runtime evidence is unavailable when the snapshot fails or dies, and goes on", () =>
    Effect.gen(function* () {
      const home = healthyHome();
      writeFileSync(home.helper, "");
      hcSays(join(home.bin, "hc"), "hc 0.1.22\n");
      const state = join(home.home, ".local/state/bercail");
      mkdirSync(state, { recursive: true });
      const hc = [oldHc("0.1.22"), ...scratchNone(home.home)];
      const tail = [LEAD_OK, UNREACHED, "", RUNTIME, UNAVAILABLE, ...hc];
      // A failure: the runtime folder is a file.
      writeFileSync(join(state, "runtime"), "not a folder\n");
      const failed = yield* resumeRun(home, {}, linux, raw);
      expect([failed.lines.slice(-tail.length), failed.passed]).toEqual([tail, true]);
      // A defect: a record whose number JSON cannot hold.
      rmSync(join(state, "runtime"));
      mkdirSync(join(state, "runtime"));
      writeFileSync(join(state, "runtime/huge.json"), '{"pid":1e999,"desk":"secret-canary"}');
      const died = yield* resumeRun(home, {}, linux, raw);
      expect([died.lines.slice(-tail.length), died.passed]).toEqual([tail, true]);
      expect(died.lines.join("\n")).not.toMatch(/secret-canary|Error/);
    }),
  );

  // doctor_desk_pi on a synthetic interactive shell: a `bash -p` script named
  // NAME that, for -ic, sources HOME's .NAMErc, then runs the command where it
  // leaves it, each start first noted in its own home's started file, whatever
  // HOME says. No real rc, Pi, tty or BASH_ENV; setsid and timeout are only
  // found, and sleep is the host's, for the jobs and helpers that must end.
  const deskHome = (name = "bash") => {
    const home = mkdtempSync(join(process.env.HOME!, "desk-pi-"));
    const bin = join(home, "bin");
    mkdirSync(bin);
    for (const cmd of ["setsid", "timeout"]) {
      writeFileSync(join(bin, cmd), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    }
    symlinkSync(execFileSync("sh", ["-c", "command -v sleep"], { encoding: "utf8" }).trim(), join(bin, "sleep"));
    const shell = join(home, "shells", name);
    mkdirSync(dirname(shell));
    writeFileSync(
      shell,
      `#!/bin/bash -p\n: >>"\${0%/*}/../started"\n[ "$1" = -ic ] || exit 9\n. "$HOME/.${name}rc"\neval "$2"\n`,
      {
        mode: 0o755,
      },
    );
    return { home, bin, old: join(home, "old"), env: { HOME: home, PATH: bin, SHELL: shell, ...roots(home) } };
  };
  type DeskHome = ReturnType<typeof deskHome>;
  // A pi at PATH whose --version runs BODY, by default as Pi 0.75 did.
  const fakePi = (path: string, body = "echo 0.75.5 >&2") => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `#!/bin/bash\n[ "$1" = --version ] || exit 9\n${body}\n`, { mode: 0o755 });
  };
  const rc = (h: DeskHome, text: string, name = "bash") => writeFileSync(join(h.home, `.${name}rc`), `${text}\n`);
  // The old pi, and an rc line that puts it first.
  const oldFirst = (h: DeskHome, body?: string, line = 'export PATH="$HOME/old:$PATH"', name = "bash") => {
    fakePi(join(h.old, "pi"), body);
    rc(h, line, name);
  };
  const OLD = `is Pi 0.75.5, older than the ${PI_MIN} bercail needs`;
  const warned = (name: string, pi: string, folder: string, why = OLD) =>
    `  warning  ${name}'s first pi ${pi} ${why}; ${folder}, and desks record that pi (put Pi ${PI_MIN} or newer ahead of it)`;
  // The old pi's warning for the rc line oldFirst writes.
  const hinted = (h: DeskHome, why = OLD) =>
    warned("bash", `${h.old}/pi`, `${h.old} is on its PATH (see ${h.home}/.bashrc:1)`, why);
  const unread = (h: DeskHome, why: string) => `  unchecked  an interactive bash's pi: ${h.env.SHELL} -ic gave ${why}`;
  // Doctor's desk pi lines with ENV its whole environment, as Config and Env both read it.
  const deskRun = (env: Record<string, string>) =>
    Effect.gen(function* () {
      const before = (yield* TestConsole.logLines).length;
      const exit = yield* Effect.exit(
        raw.pipe(Effect.provideService(Env, stringEnv(env)), Effect.provide(host(linux, env))),
      );
      const all = (yield* TestConsole.logLines).slice(before).map(String);
      return { all, lines: all.filter((line) => DESK_PI.test(line)), passed: exit._tag === "Success" };
    });
  // Name, the shell's name, what each home gets (and doctor's PATH, if not its own), and the line.
  const deskCases: ReadonlyArray<[string, string, (h: DeskHome) => string | void, (h: DeskHome) => string]> = [
    [
      "an rc line that puts an old Pi first: names the pi, its version, its folder and the line",
      "bash",
      (h) => oldFirst(h, undefined, 'export PATH="$HOME/bin:$PATH"\nexport PATH="$HOME/old:$PATH"\n  # $HOME/old PATH'),
      (h) => warned("bash", `${h.old}/pi`, `${h.old} is on its PATH (see ${h.home}/.bashrc:2)`),
    ],
    [
      "an old Pi on doctor's own PATH: its folder, and no line where zsh's rc names it without PATH",
      "zsh",
      (h) => oldFirst(h, undefined, "path=($HOME/old $path)", "zsh") ?? `${h.old}:${h.bin}`,
      (h) => warned("zsh", `${h.old}/pi`, `${h.old} is on its PATH`),
    ],
    [
      "zsh's rc line names the old Pi's folder under ${HOME}",
      "zsh",
      (h) => oldFirst(h, undefined, 'export PATH="${HOME}/old:$PATH"', "zsh"),
      (h) => warned("zsh", `${h.old}/pi`, `${h.old} is on its PATH (see ${h.home}/.zshrc:1)`),
    ],
    [
      "fish reads no ~/.fishrc: no line from it",
      "fish",
      (h) => oldFirst(h, undefined, undefined, "fish"),
      (h) => warned("fish", `${h.old}/pi`, `${h.old} is on its PATH`),
    ],
    [
      "the pi is found and asked from the folder the rc leaves, not doctor's",
      "bash",
      (h) => {
        fakePi(join(h.home, "work/bin/pi"), '[ "$PWD" = "$HOME/work" ] && echo 0.75.5');
        rc(h, 'cd "$HOME/work"\nexport PATH="bin:$PATH"');
      },
      (h) => warned("bash", `${h.home}/work/bin/pi`, `${h.home}/work/bin is on its PATH`),
    ],
    [
      "the pi is asked in the environment the rc exports, its functions no stand-in for the file or bash's builtins",
      "bash",
      (h) =>
        oldFirst(
          h,
          'echo "${FAKE_PI_VERSION:-99.0.0}"',
          'export PATH="$HOME/old:$PATH" FAKE_PI_VERSION=0.75.5\npi() { :; }\nprintf() { :; }\nread() { :; }\ntype() { :; }\nexport -f pi printf read type',
        ),
      (h) => hinted(h),
    ],
    [
      "a pi that fails on --version",
      "bash",
      (h) => oldFirst(h, "echo 99.0.0; exit 3"),
      (h) => hinted(h, "fails on --version"),
    ],
    [
      "a pi whose --version gives no x.y.z word",
      "bash",
      (h) => oldFirst(h, "echo 'pi 99.0' 'v1.2.3-dev'"),
      (h) => hinted(h, "gives no version for --version"),
    ],
    [
      "a version among NULs, which are dropped and not counted against the 64 KiB",
      "bash",
      (h) => oldFirst(h, "printf '\\0%.0s' {1..70000}; printf 'v0.\\0%s\\n' 75.5"),
      (h) => hinted(h),
    ],
    [
      "a --version past 64 KiB is no answer doctor reads",
      "bash",
      (h) => oldFirst(h, "for i in {1..1100}; do printf '%064d' 0; done; echo 99.0.0"),
      (h) => unread(h, "an answer doctor cannot read"),
    ],
    [
      "a pi path with a line break in it is no answer doctor prints",
      "bash",
      (h) => {
        fakePi(join(h.home, "a\n  ok  forged/pi"));
        rc(h, 'export PATH="$HOME/a\n  ok  forged:$PATH"');
      },
      (h) => unread(h, "an answer doctor cannot read"),
    ],
    [
      "an rc PATH with nothing but the old Pi on it still gets its version asked, with a quote and a space in TMPDIR",
      "bash",
      (h) => {
        oldFirst(h, undefined, 'PATH="$HOME/old"');
        mkdirSync(join(h.home, "user's tmp"));
        vi.stubEnv("TMPDIR", join(h.home, "user's tmp"));
      },
      (h) => hinted(h),
    ],
    [
      "a shell that finds no pi: desks started from it have none",
      "bash",
      (h) => rc(h, 'PATH="$HOME/empty"'),
      () => "  warning  an interactive bash finds no pi: a desk started from it has none",
    ],
    [
      "bytes after an empty path are no answer, not a missing pi",
      "bash",
      (h) => rc(h, 'export DESK_PI_PROBE=\'printf "\\0  ok  forged" >"$DESK_PI_PROBE_TO"\''),
      (h) => unread(h, "no answer within 10 s"),
    ],
    ...[String.raw`printf '99.\0%s' '0.0'`, "printf '99.0.0%65531s' ''"].map(
      (write): [string, string, (h: DeskHome) => void, (h: DeskHome) => string] => [
        `a completed answer rejects malformed version bytes: ${write}`,
        "bash",
        (h) => rc(h, String.raw`{ printf '/fixture/pi\0%s\0' 0; ${write}; } >"$DESK_PI_PROBE_TO"; exit 0`),
        (h) => unread(h, "an answer doctor cannot read"),
      ],
    ),
    [
      "a failed probe cannot certify a partial version record",
      "bash",
      (h) => rc(h, "printf '/fixture/pi\\0%s\\0%s' 0 99.0.0 >\"$DESK_PI_PROBE_TO\"; exit 7"),
      (h) => unread(h, "no answer within 10 s"),
    ],
    [
      "the rc's own output, however long, is never read or shown, and the new pi it puts ahead of doctor's old one is ok",
      "bash",
      (h) => {
        fakePi(join(h.old, "pi"));
        fakePi(join(h.home, "new/pi"), "echo 99.0.0");
        rc(
          h,
          'echo "  ok  bash\'s first pi /forged (desks record it)"\nfor i in {1..3000}; do echo chatter-chatter-chatter-chatter; echo chatter >&2; done\nexport PATH="$HOME/new:$PATH"',
        );
        return `${h.old}:${h.bin}`;
      },
      (h) => `  ok  bash's first pi ${h.home}/new/pi (desks record it)`,
    ],
  ];

  for (const [title, name, arrange, line] of deskCases) {
    linuxOnly(`desk pi: ${title}`, () =>
      Effect.gen(function* () {
        const h = deskHome(name);
        const path = arrange(h);
        const { lines, all } = yield* deskRun({ ...h.env, ...(path ? { PATH: path } : {}) });
        expect(lines).toEqual([line(h)]);
        expect(all.join("\n")).not.toMatch(/forged|chatter/);
      }),
    );
  }

  linuxOnly("desk pi: the shell inherits the environment after cd to HOME; the probe skips BASH_ENV", () =>
    Effect.gen(function* () {
      const h = deskHome();
      // Exits a bash that reads it with -c, which only the probe has.
      writeFileSync(join(h.home, "env.sh"), '[ -z "$BASH_EXECUTION_STRING" ] || exit 7\n');
      oldFirst(
        h,
        undefined,
        'export PATH="$HOME/old:$PATH"\nmapfile -d "" -t e </proc/$$/environ; printf "%s\\0" "${e[@]}" >"$HOME/environ"',
      );
      const env = {
        ...h.env,
        BASH_ENV: join(h.home, "env.sh"),
        "BASH_FUNC_printf%%": "() { echo forged; }",
        "BASH_FUNC_type%%": "() { echo forged; }",
        SHELLOPTS: "errexit:nounset",
        IFS: ":",
        OLDPWD: "/gone",
        PS1: "forged$ ",
        "odd name": "kept",
        PWD: "/elsewhere",
      };
      expect((yield* deskRun(env)).lines).toEqual([hinted(h)]);
      const got = readFileSync(join(h.home, "environ"), "utf8").split("\0").slice(0, -1);
      const {
        DESK_PI_PROBE: _,
        DESK_PI_PROBE_TO: __,
        ...rest
      } = Object.fromEntries(
        got.map((entry) => [entry.slice(0, entry.indexOf("=")), entry.slice(entry.indexOf("=") + 1)]),
      );
      expect(rest).toEqual({ ...env, PWD: h.home, OLDPWD: process.cwd() });
    }),
  );

  linuxOnly(
    "desk pi: runs no shell for an environment it cannot pass on unchanged, or without setsid and timeout",
    () =>
      Effect.gen(function* () {
        const h = deskHome();
        rc(h, "");
        mkdirSync(join(h.old, "inner"), { recursive: true });
        symlinkSync(join(h.old, "inner"), join(h.home, "link"));
        for (const env of [
          { ...h.env, SHELL: `${h.env.SHELL}\n  ok  forged` },
          { ...h.env, HOME: `${h.home}‮` },
          { ...h.env, PATH: `~/bin:${h.bin}` },
          { ...h.env, OTHER: "�" },
          // The kernel's .. and cd's differ past a link; a relative or untidy HOME, cd's PWD.
          ...[`${h.home}/link/..`, `${h.home}/.`, `${h.home}/`, "home"].map((HOME) => ({ ...h.env, HOME })),
        ]) {
          expect((yield* deskRun(env)).lines).toEqual([UNREACHED]);
        }
        // Config and Env must agree: the shell would get the process's own.
        yield* Effect.exit(
          raw.pipe(
            Effect.provideService(Env, stringEnv({ ...h.env, HOME: h.bin })),
            Effect.provide(host(linux, h.env)),
          ),
        );
        expect((yield* TestConsole.logLines).filter((line) => DESK_PI.test(String(line))).at(-1)).toBe(UNREACHED);
        rmSync(join(h.bin, "setsid"));
        expect((yield* deskRun(h.env)).lines).toEqual([
          "  unchecked  an interactive bash's pi: starting one off the terminal needs setsid and timeout",
        ]);
        expect(existsSync(join(h.home, "started"))).toBe(false);
      }),
  );

  linuxOnly("desk pi: an environment name Node cannot forward never reaches a shell", () =>
    Effect.sync(() => {
      const h = deskHome();
      oldFirst(h);
      const result = spawnSync(
        "/bin/bash",
        [
          "--norc",
          "-p",
          "-c",
          String.raw`exec /usr/bin/env $'LOCAL_FIXTURE_\xff=1' "$@"`,
          "bash",
          process.execPath,
          join(import.meta.dirname, "../src/main.ts"),
          "doctor",
        ],
        { cwd: h.home, env: h.env, encoding: "utf8", timeout: 15000 },
      );
      expect(result.stdout.split("\n")).toContain(UNREACHED);
      expect(existsSync(join(h.home, "started"))).toBe(false);
    }),
  );

  linuxOnly("desk pi: a temporary folder it cannot make is no answer, and doctor goes on", () =>
    Effect.gen(function* () {
      const h = deskHome();
      rc(h, "");
      vi.stubEnv("TMPDIR", join(h.home, "missing"));
      const { lines, all } = yield* deskRun(h.env);
      expect(lines).toEqual([unread(h, "no answer within 10 s")]);
      expect(all[all.indexOf(lines[0]!) + 2]).toBe(RUNTIME);
      expect(existsSync(join(h.home, "started"))).toBe(false);
    }),
  );

  // Whether each PID in FILE has ended, a zombie's parent given a moment to reap it.
  const ended = (file: string) =>
    readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((pid) => {
        for (let i = 0; i < 50; i++) {
          try {
            process.kill(Number(pid), 0);
          } catch {
            return true;
          }
          execFileSync("sleep", ["0.02"]);
        }
        return false;
      });

  linuxOnly("desk pi: neither the rc's jobs nor Pi's helpers hold doctor or outlive it, and none has a terminal", () =>
    Effect.gen(function* () {
      const h = deskHome();
      // A helper that ignores TERM, its output elsewhere so it holds nothing.
      fakePi(
        join(h.home, "new/pi"),
        "(trap '' TERM; exec sleep 30) >/dev/null 2>&1 & echo $! >>\"$HOME/pids\"; echo 99.0.0",
      );
      const tty =
        'for fd in 0 1 2; do [ -t "$fd" ] && echo "$fd" >>"$HOME/tty"; done; (: </dev/tty) 2>/dev/null && echo ctty >>"$HOME/tty"';
      rc(h, `${tty}\nsleep 30 & echo $! >>"$HOME/pids"\nexport PATH="$HOME/new:$PATH"`);
      const started = Date.now();
      expect((yield* deskRun(h.env)).lines).toEqual([`  ok  bash's first pi ${h.home}/new/pi (desks record it)`]);
      expect(Date.now() - started).toBeLessThan(5000);
      expect([existsSync(join(h.home, "started")), existsSync(join(h.home, "tty"))]).toEqual([true, false]);
      expect(ended(join(h.home, "pids"))).toEqual([true, true]);
    }),
  );

  // Its own wait, on the TestClock: not an interrupt from outside.
  linuxOnly("desk pi: a shell that never finishes is no answer once its 10 s are up, and its jobs end", () =>
    Effect.gen(function* () {
      const h = deskHome();
      const pids = join(h.home, "pids");
      rc(h, `sleep 30 & echo $! >>"$HOME/pids"; wait`);
      const fiber = yield* Effect.forkChild(deskRun(h.env));
      yield* Effect.promise(() =>
        vi.waitFor(() => expect(readFileSync(pids, "utf8")).toMatch(/^\d+\n$/), { timeout: 5000, interval: 20 }),
      );
      yield* TestClock.adjust("10 seconds");
      expect((yield* Fiber.join(fiber)).lines).toEqual([unread(h, "no answer within 10 s")]);
      expect(ended(pids)).toEqual([true]);
    }),
  );

  it.live.skipIf(process.platform !== "linux")("desk pi: an interrupted doctor ends the shell and its jobs", () =>
    Effect.gen(function* () {
      const h = deskHome();
      rc(h, 'sleep 30 & echo $! >>"$HOME/pids"; wait');
      const run = deskRun(h.env).pipe(Effect.provide(TestConsole.layer), Effect.timeoutOption("1500 millis"));
      expect(Option.isNone(yield* run)).toBe(true);
      expect(ended(join(h.home, "pids"))).toEqual([true]);
    }),
  );

  linuxOnly("desk pi: an old Pi's warning leaves a passing doctor passing, between bstack and runtime", () =>
    Effect.gen(function* () {
      const home = healthyHome();
      writeFileSync(home.helper, "");
      const h = deskHome("zsh");
      cpSync(h.bin, home.bin, { recursive: true });
      fakePi(join(home.home, "old/pi"));
      writeFileSync(join(home.home, ".zshrc"), '# >>> bercail\nexport PATH="$HOME/old:$PATH"\n');
      const { all, passed } = yield* deskRun({ ...home.env, SHELL: h.env.SHELL });
      const warning = warned(
        "zsh",
        `${home.home}/old/pi`,
        `${home.home}/old is on its PATH (see ${home.home}/.zshrc:2)`,
      );
      expect([all.slice(all.indexOf(LEAD_OK), all.indexOf(RUNTIME)), passed]).toEqual([[LEAD_OK, warning, ""], true]);
    }),
  );

  it.effect("runs on this host's own Layers, with none of its tools or folders", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(process.env.HOME!, "doctor-"));
      const env = { HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, PATH: dir, Path: dir };
      const platform = yield* detect();
      // Whole, through raw: on Linux and macOS its last line is the temp dir's.
      const failed = yield* Effect.flip(raw.pipe(Effect.provide(host(platform, env))));
      expect(failed).toMatchObject({ _tag: "DoctorFailed" });
      const lines = yield* TestConsole.logLines;
      expect(lines.slice(0, 3)).toEqual([
        `bercail doctor (v${manifest.version})`,
        "",
        expect.stringMatching(new RegExp(`^Platform: ${platform.os}/`)),
      ]);
      expect(lines).toContain("  missing  git");
      expect(lines.at(-1)).toBe(platform.os === "windows" ? UNCHECKED : NO_SWEEP);
    }),
  );
});

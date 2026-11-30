// The compiled bercail (src/): the version command and each OS's capability
// Layers, built on this host for any OS, with Effect's real Node services.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it, vi } from "@effect/vitest";
import { ConfigProvider, Effect, FileSystem, Layer, Option } from "effect";
import { Command } from "effect/cli";
import * as PlatformError from "effect/PlatformError";
import { ChildProcessSpawner } from "effect/process";
import { TestConsole } from "effect/testing";
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "../src/cli.ts";
import {
  AgentShell,
  Locks,
  Notify,
  Paths,
  Proc,
  Processes,
  ShellProfile,
  Which,
} from "../src/platform/capabilities.ts";
import { platformLayer } from "../src/platform/layer.ts";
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

// One platform's capabilities, as src/main.ts builds them, reading ENV only.
const host = (platform: Platform["Service"], env: Record<string, string> = {}) =>
  platformLayer(platform).pipe(
    Layer.provideMerge(NodeServices.layer),
    Layer.provide(
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: scratchHome, USERPROFILE: scratchHome, ...env } })),
    ),
  );

// The same on a disk that holds only FILES (path to contents), so another OS's
// paths can be read on this one, and where no program starts.
const hostWith = (platform: Platform["Service"], env: Record<string, string>, files: Record<string, string>) => {
  const missing = (path: string) => Effect.fail(new Error(path)) as never;
  const disk = FileSystem.layerNoop({
    stat: (path) =>
      path in files ? Effect.succeed({ type: "File", mode: 0o755 } as FileSystem.File.Info) : missing(path),
    access: (path) => (path in files ? Effect.void : missing(path)),
    readFileString: (path) => (path in files ? Effect.succeed(files[path]!) : missing(path)),
  });
  const noSpawn = Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(() =>
      Effect.fail(PlatformError.systemError({ _tag: "NotFound", module: "test", method: "spawn" })),
    ),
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
  const run = Command.runWith(bercail, { version: manifest.version })(["doctor"]);
  const UNCHECKED = "  unchecked  the Herdr app, skills, bstack, desks, Entire and routines: not in this build yet";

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
            "E:\\Roaming\\bercail\\config.toml": '[layout]\ncolour = "red"\n',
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

  posixOnly("passes when every tool is there, the shell block is in, and config.toml is read", () =>
    Effect.gen(function* () {
      const home = mkdtempSync(join(process.env.HOME!, "doctor-"));
      const bin = join(home, "bin");
      mkdirSync(join(home, ".config/bercail"), { recursive: true });
      mkdirSync(bin);
      for (const cmd of ["herdr-app", "hc", "git", "wt", "bd", "fzf", "jq", "hunk", "pi"]) {
        writeFileSync(join(bin, cmd), "#!/bin/sh\n");
        chmodSync(join(bin, cmd), 0o755);
      }
      writeFileSync(join(home, ".zshrc"), "# >>> bercail\n");
      writeFileSync(join(home, ".config/bercail/config.toml"), '[layout]\nreview = "hunk"\n');
      yield* run.pipe(Effect.provide(host(linux, { HOME: home, SHELL: "/bin/zsh", PATH: bin })));
      const lines = yield* TestConsole.logLines;
      expect(lines).toContain(`  ok  wt (${bin}/wt)`);
      expect(lines).toContain(`  ok  hunk (${bin}/hunk) (configured review)`);
      expect(lines.slice(-4)).toEqual([
        "Integration:",
        `  ok  marker block in ${home}/.zshrc`,
        `  ok  ${home}/.config/bercail/config.toml (review=hunk diff)`,
        UNCHECKED,
      ]);
    }),
  );

  it.effect("runs on this host's own Layers, with none of its tools or folders", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(process.env.HOME!, "doctor-"));
      const env = { HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, PATH: dir, Path: dir };
      const platform = yield* detect();
      const failed = yield* Effect.flip(run.pipe(Effect.provide(host(platform, env))));
      expect(failed).toMatchObject({ _tag: "DoctorFailed" });
      const lines = yield* TestConsole.logLines;
      expect(lines.slice(0, 3)).toEqual([
        `bercail doctor (v${manifest.version})`,
        "",
        expect.stringMatching(new RegExp(`^Platform: ${platform.os}/`)),
      ]);
      expect(lines).toContain("  missing  git");
      expect(lines.at(-1)).toBe(UNCHECKED);
    }),
  );
});

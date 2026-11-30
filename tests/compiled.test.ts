// The compiled bercail (src/): the version command and each OS's capability
// Layers, built on this host for any OS, with Effect's real Node services.
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { TestConsole } from "effect/testing";
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "../src/cli.ts";
import { AgentShell, Locks, Notify, Paths, Proc, ShellProfile } from "../src/platform/capabilities.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { detect, type Platform } from "../src/platform/Platform.ts";

const linux: Platform["Service"] = { os: "linux", target: "linux-x64" };
const macos: Platform["Service"] = { os: "macos", target: "darwin-arm64" };
const windows: Platform["Service"] = { os: "windows", target: "windows-x64" };

// One platform's capabilities, as src/main.ts builds them, reading ENV only.
const host = (platform: Platform["Service"], env: Record<string, string> = {}) =>
  platformLayer(platform).pipe(
    Layer.provideMerge(NodeServices.layer),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
  );

afterEach(() => {
  vi.restoreAllMocks();
});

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
  const posixEnv = { HOME: "/h", XDG_STATE_HOME: "/s" };

  it.effect("keep bash's folders on Linux and macOS", () =>
    Effect.gen(function* () {
      const onLinux = yield* Paths.use(Effect.succeed).pipe(Effect.provide(host(linux, posixEnv)));
      const onMacos = yield* Paths.use(Effect.succeed).pipe(Effect.provide(host(macos, posixEnv)));
      expect(onMacos).toEqual(onLinux);
      expect(onLinux).toEqual({
        home: "/h",
        config: "/h/.config/bercail",
        data: "/h/.local/share/bercail",
        state: "/s/bercail",
        cache: "/h/.cache/bercail",
      });
    }),
  );

  it.effect("use AppData on Windows", () =>
    Effect.gen(function* () {
      expect(yield* Paths.use(Effect.succeed)).toEqual({
        home: "C:\\Users\\a",
        config: "C:\\Users\\a\\AppData\\Roaming\\bercail",
        data: "C:\\Users\\a\\AppData\\Local\\bercail",
        state: "C:\\Users\\a\\AppData\\Local\\bercail\\state",
        cache: "C:\\Users\\a\\AppData\\Local\\bercail\\cache",
      });
    }).pipe(
      Effect.provide(
        host(windows, {
          USERPROFILE: "C:\\Users\\a",
          APPDATA: "C:\\Users\\a\\AppData\\Roaming",
          LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local",
        }),
      ),
    ),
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

it.effect("notify on Linux hands notify-send the title and body as argv", () =>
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

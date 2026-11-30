// The compiled bercail (src/): the version command and each OS's capability
// Layers, built on this host for any OS, with Effect's real Node-backed services.
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { ConfigProvider, Effect, Exit, type Layer } from "effect";
import { Command } from "effect/cli";
import { afterEach, expect, it, vi } from "vite-plus/test";
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "../src/cli.ts";
import { AgentShell, Locks, Notify, Paths, Proc, ShellProfile } from "../src/platform/capabilities.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { detect, type Platform } from "../src/platform/Platform.ts";

const linux: Platform["Service"] = { os: "linux", target: "linux-x64" };
const macos: Platform["Service"] = { os: "macos", target: "darwin-arm64" };
const windows: Platform["Service"] = { os: "windows", target: "windows-x64" };

type Host = Layer.Success<ReturnType<typeof platformLayer>> | BunServices.BunServices;

const run = <A, E>(
  platform: Platform["Service"],
  effect: Effect.Effect<A, E, Host>,
  env: Record<string, string> = {},
) =>
  Effect.runPromiseExit(
    effect.pipe(
      Effect.provide(platformLayer(platform)),
      Effect.provide(BunServices.layer),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
    ),
  );

const failure = (exit: Exit.Exit<unknown, unknown>) => (Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined);

afterEach(() => {
  vi.restoreAllMocks();
});

it("version prints the release version and the build it runs", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const exit = await run(windows, Command.runWith(bercail, { version: manifest.version })(["version"]));
  expect(Exit.isSuccess(exit)).toBe(true);
  expect(log.mock.calls).toEqual([[`bercail ${manifest.version} windows-x64`]]);
});

it("detect maps the host to its OS folder and os-arch, and refuses an OS or arch it has none for", async () => {
  expect(await Effect.runPromise(detect("darwin", "arm64"))).toMatchObject({ os: "macos", target: "darwin-arm64" });
  expect(await Effect.runPromise(detect("win32", "x64"))).toMatchObject({ os: "windows", target: "windows-x64" });
  const exit = await Effect.runPromiseExit(detect("freebsd", "x64"));
  expect(String(failure(exit))).toContain("bercail is not supported on freebsd-x64 yet");
});

it("paths keep bash's folders on Linux and macOS, and use AppData on Windows", async () => {
  const posix = await run(linux, Paths.use(Effect.succeed), { HOME: "/h", XDG_STATE_HOME: "/s" });
  expect(await run(macos, Paths.use(Effect.succeed), { HOME: "/h", XDG_STATE_HOME: "/s" })).toEqual(posix);
  expect(posix).toEqual(
    Exit.succeed({
      home: "/h",
      config: "/h/.config/bercail",
      data: "/h/.local/share/bercail",
      state: "/s/bercail",
      cache: "/h/.cache/bercail",
    }),
  );
  const win = await run(windows, Paths.use(Effect.succeed), {
    USERPROFILE: "C:\\Users\\a",
    APPDATA: "C:\\Users\\a\\AppData\\Roaming",
    LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local",
  });
  expect(win).toEqual(
    Exit.succeed({
      home: "C:\\Users\\a",
      config: "C:\\Users\\a\\AppData\\Roaming\\bercail",
      data: "C:\\Users\\a\\AppData\\Local\\bercail",
      state: "C:\\Users\\a\\AppData\\Local\\bercail\\state",
      cache: "C:\\Users\\a\\AppData\\Local\\bercail\\cache",
    }),
  );
});

it("desks get bash on Linux and macOS, and PowerShell on Windows", async () => {
  for (const posix of [linux, macos]) {
    expect(await run(posix, AgentShell.use(Effect.succeed))).toMatchObject(
      Exit.succeed({ kind: "bash", guardFrontend: "bash" }),
    );
  }
  const win = await run(windows, AgentShell.use(Effect.succeed));
  expect(win).toMatchObject(Exit.succeed({ kind: "powershell", guardFrontend: "powershell" }));
  expect(Exit.isSuccess(win) && win.value.piTools).toContain("powershell");
});

it("what Windows cannot do yet fails as Unsupported when used, not when the Layer is built", async () => {
  const rc = await run(
    linux,
    ShellProfile.use((p) => p.rcFile),
    { HOME: "/h", SHELL: "/bin/zsh" },
  );
  expect(rc).toEqual(Exit.succeed("/h/.zshrc"));
  for (const use of [ShellProfile.use((p) => p.rcFile), Notify.use((n) => n.send("t", "b"))]) {
    const exit = await run(windows, use);
    expect(failure(exit)).toMatchObject({ error: { _tag: "Unsupported", os: "windows" } });
  }
});

it("notify on Linux hands notify-send the title and body as argv", async () => {
  const dir = mkdtempSync(join(process.env.HOME!, "notify-"));
  writeFileSync(join(dir, "notify-send"), `#!/bin/sh\nprintf '%s\\n' "$@" >"${dir}/argv"\n`);
  chmodSync(join(dir, "notify-send"), 0o755);
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
  const exit = await run(
    linux,
    Notify.use((n) => n.send("Bercail", "2 desks; $(came) back")),
  );
  expect(Exit.isSuccess(exit)).toBe(true);
  expect(readFileSync(join(dir, "argv"), "utf8")).toBe("Bercail\n2 desks; $(came) back\n");
});

it("proc runs argv with no shell and reports a non-zero exit as a result", async () => {
  const exit = await run(
    linux,
    Proc.use((p) => p.run(process.execPath, ["-e", "console.log(process.argv[1]); process.exit(3)", "a b; $(x)"])),
  );
  expect(exit).toMatchObject(Exit.succeed({ exitCode: 3, stdout: "a b; $(x)\n" }));
});

it("a held lock fails the second taker with the holder, and is free again after", async () => {
  const path = join(mkdtempSync(join(process.env.HOME!, "lock-")), "desk.lock");
  const nested = Locks.use((locks) => locks.withLock(path, locks.withLock(path, Effect.void)));
  expect(failure(await run(linux, nested))).toMatchObject({
    error: { _tag: "LockHeld", path, holder: expect.stringMatching(new RegExp(`^${process.pid} \\d{4}-`)) },
  });
  expect(
    Exit.isSuccess(
      await run(
        linux,
        Locks.use((locks) => locks.withLock(path, Effect.void)),
      ),
    ),
  ).toBe(true);
});

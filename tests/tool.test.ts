// bercail tool update (src/commands/tool.ts): what it downloads, checks and
// installs. Proc and Which are fakes: no curl, tar or entire ever runs. The
// install folder is a real temp dir, so the files it replaces are checked.
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Exit, Layer, Option } from "effect";
import { Command } from "effect/cli";
import { TestConsole } from "effect/testing";
import { onTestFinished } from "vite-plus/test";
import deps from "../lib/deps.json" with { type: "json" };
import manifest from "../manifest.json" with { type: "json" };
import { toolCommand } from "../src/commands/tool.ts";
import { Proc, Which } from "../src/platform/capabilities.ts";
import { Platform } from "../src/platform/Platform.ts";

const ARCHIVE = "the release archive";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const KNOWN = deps.find((d) => d.name === "entire")!.known;

interface Fake {
  // The checksums.txt curl serves; the archive's line by default.
  readonly sums?: string;
  // What the old and the unpacked entire say for --version.
  readonly old?: string;
  readonly unpacked?: string;
  readonly link?: boolean;
  // The unpacked entire cannot be read, so its copy fails.
  readonly unreadable?: boolean;
  // What the installed entire says once replaced; the unpacked one's version by default.
  readonly after?: string;
}

// An install folder holding an old entire and git-remote-entire, and a host
// whose curl serves ARCHIVE and its checksums, whose tar unpacks both programs.
const host = (fake: Fake = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "tool-update-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  const runs: Array<Array<string>> = [];
  writeFileSync(join(dir, "real-entire"), "old entire");
  mkdirSync(bin);
  if (fake.link) symlinkSync(join(dir, "real-entire"), join(bin, "entire"));
  else writeFileSync(join(bin, "entire"), "old entire", { mode: 0o700 });
  writeFileSync(join(bin, "git-remote-entire"), "old helper", { mode: 0o700 });
  const layer = Layer.mergeAll(
    Layer.succeed(Platform, { os: "linux", target: "linux-x64" }),
    Layer.succeed(Which, {
      find: (command) => Effect.succeed(command === "entire" ? Option.some(join(bin, "entire")) : Option.none()),
    }),
    Layer.succeed(Proc, {
      run: (command, args) => {
        runs.push([command, ...args]);
        const ok = (stdout = "") => Effect.succeed({ exitCode: 0, stdout, stderr: "" });
        if (command === "curl") {
          const [file, url] = args.slice(-2) as [string, string];
          writeFileSync(
            file,
            url.endsWith("checksums.txt")
              ? (fake.sums ??
                  `${sha("other")}  entire_darwin_arm64.tar.gz\n${sha(ARCHIVE)}  entire_linux_amd64.tar.gz\n`)
              : ARCHIVE,
          );
          return ok();
        }
        if (command === "tar") {
          const into = args[args.indexOf("-C") + 1]!;
          writeFileSync(join(into, "entire"), "new entire", { mode: fake.unreadable ? 0 : 0o644 });
          writeFileSync(join(into, "git-remote-entire"), "new helper");
          return ok();
        }
        if (args[0] === "--version")
          return ok(
            `Entire CLI ${
              !command.startsWith(bin)
                ? (fake.unpacked ?? "0.14.1")
                : readFileSync(command, "utf8").startsWith("new")
                  ? (fake.after ?? fake.unpacked ?? "0.14.1")
                  : (fake.old ?? "0.13.5")
            }\n`,
          );
        return Effect.die(`unexpected ${command}`);
      },
      lines: () => Effect.die("not used") as never,
    }),
  ).pipe(Layer.provideMerge(NodeServices.layer));
  const read = (name: string) => readFileSync(join(bin, name), "utf8");
  // bercail tool update NAME ... --path, naming the entire this host's PATH finds.
  const update = (...args: Array<string>) => tool("update", ...args, "--path", join(bin, "entire"));
  return { bin, runs, layer, read, update };
};

const tool = (...args: Array<string>) => Command.runWith(toolCommand, { version: manifest.version })(args);

it.effect("downloads the archive, checks its sha256, and renames both programs over the old ones", () => {
  const { bin, runs, layer, read, update } = host();
  return Effect.gen(function* () {
    const exit = yield* Effect.exit(update("entire", "--version", "0.14.1"));
    expect(Exit.isSuccess(exit)).toBe(true);
    const url = "https://github.com/entireio/cli/releases/download/v0.14.1";
    expect(runs.filter((r) => r[0] === "curl").map((r) => [r.slice(0, 6), r.at(-1)])).toEqual([
      [["curl", "-fsSL", "--proto", "=https", "--proto-redir", "=https"], `${url}/entire_linux_amd64.tar.gz`],
      [["curl", "-fsSL", "--proto", "=https", "--proto-redir", "=https"], `${url}/checksums.txt`],
    ]);
    expect([read("entire"), read("git-remote-entire")]).toEqual(["new entire", "new helper"]);
    expect(statSync(join(bin, "entire")).mode & 0o777).toBe(0o755);
    expect(statSync(join(bin, "git-remote-entire")).mode & 0o777).toBe(0o755);
    expect(readdirSync(bin).sort()).toEqual(["entire", "git-remote-entire"]);
    expect(yield* TestConsole.logLines).toEqual([`→ updated entire 0.13.5 → 0.14.1 in ${bin}`]);
  }).pipe(Effect.provide(layer));
});

it.effect("with no --version, installs the version lib/deps.json knows", () => {
  const { runs, layer, update } = host({ unpacked: KNOWN });
  return Effect.gen(function* () {
    expect(Exit.isSuccess(yield* Effect.exit(update("entire")))).toBe(true);
    expect(runs.find((r) => r[0] === "curl")?.at(-1)).toBe(
      `https://github.com/entireio/cli/releases/download/v${KNOWN}/entire_linux_amd64.tar.gz`,
    );
  }).pipe(Effect.provide(layer));
});

it.effect("an archive whose sha256 the release's checksums.txt does not give installs nothing", () =>
  Effect.gen(function* () {
    // A wrong sum for it, and no line for it at all.
    for (const sums of [
      `${sha("tampered")}  entire_linux_amd64.tar.gz\n`,
      `${sha(ARCHIVE)}  entire_linux_arm64.tar.gz\n`,
    ]) {
      const { runs, layer, read, update } = host({ sums });
      const exit = yield* Effect.exit(update("entire", "--version", "0.14.1")).pipe(Effect.provide(layer));
      expect(Exit.isFailure(exit)).toBe(true);
      expect(runs.some((r) => r[0] === "tar")).toBe(false);
      expect([read("entire"), read("git-remote-entire")]).toEqual(["old entire", "old helper"]);
    }
    expect(yield* TestConsole.errorLines).toEqual([
      `error: entire_linux_amd64.tar.gz's sha256 is ${sha(ARCHIVE)}, and the release's checksums.txt says ${sha("tampered")}; nothing installed`,
      `error: entire_linux_amd64.tar.gz's sha256 is ${sha(ARCHIVE)}, and the release's checksums.txt says nothing for it; nothing installed`,
    ]);
  }),
);

it.effect("an unpacked entire that reports another version installs nothing", () => {
  const { layer, read, update } = host({ unpacked: "0.14.0" });
  return Effect.gen(function* () {
    expect(Exit.isFailure(yield* Effect.exit(update("entire", "--version", "0.14.1")))).toBe(true);
    expect([read("entire"), read("git-remote-entire")]).toEqual(["old entire", "old helper"]);
    expect(yield* TestConsole.errorLines).toEqual([
      "error: the entire in entire_linux_amd64.tar.gz says 0.14.0, not 0.14.1; nothing installed",
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect("an entire that is a link is refused before anything runs", () => {
  const { bin, runs, layer, update } = host({ link: true });
  return Effect.gen(function* () {
    expect(Exit.isFailure(yield* Effect.exit(update("entire", "--version", "0.14.1")))).toBe(true);
    expect(runs).toEqual([]);
    expect(yield* TestConsole.errorLines).toEqual([
      `error: ${join(bin, "entire")} is a link, which a package manager or mise owns: update entire there`,
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect("an entire already at the version downloads nothing", () => {
  const { bin, runs, layer, update } = host({ old: "0.14.1" });
  return Effect.gen(function* () {
    expect(Exit.isSuccess(yield* Effect.exit(update("entire", "--version", "0.14.1")))).toBe(true);
    expect(runs.map((r) => r[0])).toEqual([join(bin, "entire")]);
    expect(yield* TestConsole.logLines).toEqual([`→ entire is already 0.14.1 (${join(bin, "entire")})`]);
  }).pipe(Effect.provide(layer));
});

it.effect("a tool lib/deps.json gives no update, or a version that is not a release, is a usage error", () => {
  const { runs, layer, update } = host();
  return Effect.gen(function* () {
    expect(yield* Effect.flip(update("bd"))).toMatchObject({ _tag: "ExitWith", code: 2 });
    expect(yield* Effect.flip(update("entire", "--version", "0.15.0-nightly.1"))).toMatchObject({
      _tag: "ExitWith",
      code: 2,
    });
    expect(runs).toEqual([]);
    expect(yield* TestConsole.errorLines).toEqual([
      "error: bercail updates only entire, not bd",
      "error: --version takes a release as X.Y.Z, not 0.15.0-nightly.1",
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect("an installed nightly of the asked version is updated, not taken for the release", () => {
  const { layer, read, update } = host({ old: "0.14.1-nightly.3" });
  return Effect.gen(function* () {
    expect(Exit.isSuccess(yield* Effect.exit(update("entire", "--version", "0.14.1")))).toBe(true);
    expect(read("entire")).toBe("new entire");
  }).pipe(Effect.provide(layer));
});

it.effect.skipIf(process.getuid?.() === 0)(
  "a copy that fails changes neither program, the helper included, and leaves no staging folder",
  () => {
    const { bin, layer, read, update } = host({ unreadable: true });
    return Effect.gen(function* () {
      expect(Exit.isFailure(yield* Effect.exit(update("entire", "--version", "0.14.1")))).toBe(true);
      expect([read("entire"), read("git-remote-entire")]).toEqual(["old entire", "old helper"]);
      expect(readdirSync(bin).sort()).toEqual(["entire", "git-remote-entire"]);
    }).pipe(Effect.provide(layer));
  },
);

it.effect("a --path other than the entire PATH finds is refused before anything runs", () => {
  const { bin, runs, layer } = host();
  return Effect.gen(function* () {
    const other = "/home/someone/bin/entire";
    expect(Exit.isFailure(yield* Effect.exit(tool("update", "entire", "--path", other)))).toBe(true);
    expect(runs).toEqual([]);
    expect(yield* TestConsole.errorLines).toEqual([
      `error: PATH finds entire at ${join(bin, "entire")}, not ${other}; nothing installed`,
    ]);
  }).pipe(Effect.provide(layer));
});

it.effect("an installed entire that does not say the version once replaced fails the update", () => {
  const { bin, layer, update } = host({ after: "0.13.5" });
  return Effect.gen(function* () {
    expect(Exit.isFailure(yield* Effect.exit(update("entire", "--version", "0.14.1")))).toBe(true);
    expect(yield* TestConsole.errorLines).toEqual([
      `error: ${join(bin, "entire")} says 0.13.5 after the update, not 0.14.1`,
    ]);
  }).pipe(Effect.provide(layer));
});

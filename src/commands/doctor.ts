// bercail doctor, as bin/bercail's cmd_doctor prints it, section by section.
// Ported through the Herdr layout on POSIX and config.toml on Windows.
// bin/bercail still runs the full Bash doctor on Linux and macOS.
import { isUtf8 } from "node:buffer";
import { Console, Effect, FileSystem, Option, Runtime, Schema, Stdio, Stream } from "effect";
import { Command } from "effect/cli";
import deps from "../../lib/deps.json" with { type: "json" };
import manifest from "../../manifest.json" with { type: "json" };
import { Host, Paths, Proc, ShellProfile, Which } from "../platform/capabilities.ts";
import { problems, text, UserConfig } from "../platform/config.ts";
import { helperState } from "../platform/posix/helper.ts";

// Exit 1 with what doctor printed and nothing more.
class DoctorFailed extends Schema.TaggedError<DoctorFailed>()("DoctorFailed", {}) {
  readonly [Runtime.errorReported] = false;
}

const MARKER = "# >>> bercail";

// dep_min: the minimum lib/deps.json sets for a tool.
const minimum = (name: string) => deps.find((dep) => dep.name === name)?.min ?? "";

// parse_version: the first x.y.z word, a leading v dropped.
const parseVersion = (output: string) =>
  output
    .split(/\s+/)
    .map((word) => word.replace(/^v/, ""))
    .find((word) => /^\d+\.\d+\.\d+$/.test(word));

const XYZ = /^(\d+)\.(\d+)\.(\d+)$/;

// version_at_least: both x.y.z, and the first no older. Anything else is not.
const versionAtLeast = (found: string, min: string) => {
  const [have, need] = [XYZ.exec(found), XYZ.exec(min)];
  if (!have || !need) {
    return false;
  }
  for (const i of [1, 2, 3]) {
    if (Number(have[i]) !== Number(need[i])) {
      return Number(have[i]) > Number(need[i]);
    }
  }
  return true;
};

const log = (line: string) => Console.log(line);

// A file's lines, whatever ends them.
const lines = (file: string) => file.split(/\r?\n/);

const sections = Effect.gen(function* () {
  const which = yield* Which;
  const proc = yield* Proc;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Paths;
  const user = yield* UserConfig;
  const host = yield* Host;
  // [layout] review and [bstack] statechart as bash reads them: as text, so a
  // value of another type still counts, less the line breaks $(...) drops.
  const setting = (section: string, key: string) =>
    Option.isSome(user.records) ? text(user.records.value, [section], key)?.replace(/\n+$/, "") : undefined;
  let failed = false;
  const fail = (line: string) => {
    failed = true;
    return log(line);
  };
  const readable = (file: string) =>
    file === ""
      ? Effect.succeed(false)
      : fs.access(file, { readable: true }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
  const found = (cmd: string) => which.find(cmd).pipe(Effect.map(Option.getOrUndefined));

  const present = Effect.fn(function* (cmd: string, missing = `missing  ${cmd}`) {
    const path = yield* found(cmd);
    yield* path === undefined ? fail(`  ${missing}`) : log(`  ok  ${cmd} (${path})`);
  });

  // _doctor_versioned_bin: ROLE is what config.toml names it for.
  const versioned = Effect.fn(function* (cmd: string, min: string, role?: string) {
    const path = yield* found(cmd);
    if (path === undefined) {
      return yield* fail(`  missing  ${cmd}${role ? ` (configured ${role} command)` : ""}`);
    }
    const output = yield* proc.run(path, ["--version"]).pipe(
      Effect.map((result) => result.stdout),
      Effect.orElseSucceed(() => ""),
    );
    const version = parseVersion(output);
    const as = role ? ` (configured ${role})` : "";
    if (version === undefined) {
      return yield* log(`  ok  ${cmd} (${path})${as}`);
    }
    const line = `${cmd} (${path}; found ${version}, required >=${min})${as}`;
    yield* versionAtLeast(version, min) ? log(`  ok  ${line}`) : fail(`  outdated  ${line}`);
  });

  // _doctor_configured_bin: a review command of the person's own.
  const configured = Effect.fn(function* (cmd: string, role: string) {
    const path = yield* found(cmd);
    yield* path === undefined
      ? fail(`  missing  ${cmd} (configured ${role} command)`)
      : log(`  ok  ${cmd} (${path}) (configured ${role})`);
  });

  // _doctor_statechart: only with [bstack] statechart = true.
  const statechart = Effect.gen(function* () {
    if (setting("bstack", "statechart") !== "true") {
      return;
    }
    const env = yield* fs.readFileString(paths.join(paths.data, "statechart.env")).pipe(Effect.orElseSucceed(() => ""));
    // $(sed -n 's/^NAME=//p'): every such line's value, less the line breaks
    // at the end.
    const value = (name: string) =>
      lines(env)
        .filter((line) => line.startsWith(`${name}=`))
        .map((line) => line.slice(name.length + 1))
        .join("\n")
        .replace(/\n+$/, "");
    const [cli, lean] = [value("TLA_TS"), value("LEAN_SYSROOT")];
    if (!(yield* readable(cli))) {
      return yield* fail("  missing  statechart's tla-ts ([bstack] statechart = true; run bercail reconfigure)");
    }
    if ((yield* found("node")) === undefined) {
      return yield* fail("  missing  node, which runs statechart's tla-ts (install Node.js 22.18 or later)");
    }
    const runs = (tool: string) =>
      found(paths.join(lean, "bin", host.program(tool))).pipe(Effect.map((path) => path !== undefined));
    if (lean === "" || !(yield* runs("lean")) || !(yield* runs("lake"))) {
      return yield* fail(
        "  missing  statechart's Lean 4, for proofs; the TLA+ check works without it (install mise, then run bercail reconfigure)",
      );
    }
    yield* log(`  ok  statechart (tla-ts ${cli}; Lean ${lean})`);
  });

  // doctor_helper. A source whose name is not UTF-8 is printed as its bytes,
  // as bash prints it.
  const helper = Effect.fn(function* (installed: string) {
    const result = yield* helperState(installed, paths.data);
    if (result.state === "missing") {
      return yield* fail("  missing  herdr-layout.sh");
    }
    if (result.state !== "stale") {
      return yield* log(
        `  ok  herdr-layout.sh${result.state === "uncompared" ? " (not compared: installed from a release)" : ""}`,
      );
    }
    const prefix = "  stale  herdr-layout.sh (run ./install.sh from ";
    if (isUtf8(result.source)) {
      // toString keeps a leading BOM, as bash does.
      return yield* fail(`${prefix}${result.source.toString()})`);
    }
    failed = true;
    const stdio = yield* Stdio.Stdio;
    // endOnDone false: the line ends doctor's stdout no more than a log does.
    yield* Stream.make(prefix, result.source, ")\n").pipe(Stream.run(stdio.stdout({ endOnDone: false })), Effect.orDie);
  });

  // doctor_herdr_app's first line: test -f, so a link to a file counts and the
  // JSON is not read.
  const layout = Effect.fn(function* (file: string) {
    const info = yield* fs.stat(file).pipe(Effect.option);
    yield* Option.isSome(info) && info.value.type === "File"
      ? log("  ok  Herdr layout bercail")
      : fail(`  missing  Herdr layout ${file}`);
  });

  const uncheckedHerdr = paths.herdrLayout === undefined ? "the Herdr app" : "Herdr mods, keys";

  // read_layout_review: hunk is hunk diff.
  const configuredReview = setting("layout", "review") ?? "tuicr";
  const review = configuredReview === "hunk" ? "hunk diff" : configuredReview;

  const mode = yield* fs.readFileString(paths.join(paths.data, "install-mode")).pipe(Effect.orElseSucceed(() => ""));
  if (mode.replace(/(\r?\n)+$/, "") === "client") {
    yield* log(`bercail doctor (v${manifest.version}, client install)`);
    yield* log("");
    yield* log("Dependencies:");
    for (const cmd of ["herdr-app", "hc", "jq"]) {
      yield* present(cmd);
    }
    yield* log("");
    if (paths.herdrLayout !== undefined) {
      yield* log("Herdr app:");
      yield* layout(paths.herdrLayout);
    }
    yield* log(`  unchecked  ${uncheckedHerdr} and the backend: not in this build yet`);
    return failed;
  }

  yield* log(`bercail doctor (v${manifest.version})`);
  yield* log("");
  yield* log(`Platform: ${yield* host.name}`);
  yield* log("");
  yield* log("Dependencies:");
  for (const cmd of ["herdr-app", "hc", "git", host.worktrunk, "bd", "fzf", "jq"]) {
    yield* cmd === host.worktrunk ? versioned(cmd, minimum("worktrunk")) : present(cmd);
  }
  if ((yield* found("herdr-app")) === undefined && (yield* found("herdr")) !== undefined) {
    yield* log("  wrong  herdr is the Herdr terminal; bercail needs the Herdr app (herdr-app) from https://herdr.dev");
  }
  const [reviewBin = ""] = review.split(" ");
  yield* reviewBin === "tuicr" || reviewBin === ""
    ? versioned("tuicr", minimum("tuicr"), "review")
    : configured(reviewBin, "review");
  yield* present("pi", "missing  pi (the desk agent; mise use -g pi)");
  yield* statechart;

  yield* log("");
  yield* log("Integration:");
  yield* (yield* ShellProfile).rcFile.pipe(
    Effect.flatMap((rc) =>
      fs.readFileString(rc).pipe(
        Effect.map((text) => text.includes(MARKER)),
        Effect.orElseSucceed(() => false),
        Effect.flatMap((ok) => (ok ? log(`  ok  marker block in ${rc}`) : fail(`  missing  marker block in ${rc}`))),
      ),
    ),
    Effect.catchTag("Unsupported", (error) => log(`  unsupported  shell marker block: ${error.message}`)),
  );
  if (Option.isSome(user.records)) {
    yield* log(`  ok  ${user.file} (review=${review})`);
    for (const line of problems(user.records.value)) {
      yield* log(`  ${line}`);
    }
  } else {
    yield* fail(`  missing  ${user.file}`);
  }
  if (paths.worktrunkHelper !== undefined) {
    yield* helper(paths.worktrunkHelper);
  }
  if (paths.herdrLayout !== undefined) {
    yield* layout(paths.herdrLayout);
  }
  yield* log(`  unchecked  ${uncheckedHerdr}, skills, bstack, desks, Entire and routines: not in this build yet`);
  return failed;
});

export const doctor = Command.make("doctor", {}, () =>
  sections.pipe(Effect.flatMap((failed) => (failed ? Effect.fail(new DoctorFailed()) : Effect.void))),
).pipe(Command.withDescription("Check dependencies and integration (the sections ported so far)"));

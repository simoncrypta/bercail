import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import { Console, Effect, FileSystem, Option } from "effect";
import { ExitWith, Failed, failAs } from "./commands/failed.ts";
import { sourceExists } from "./files.ts";
import { Paths, Proc, Which } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";
import { isFile } from "./repo.ts";

// Pi watches Omarchy's published directory. A copy in another profile goes stale.
export const omarchyTheme = (profile?: string) =>
  Effect.gen(function* () {
    const { home, piAgent } = yield* Paths;
    const dir = profile ?? piAgent;
    const published = `${home}/.pi/agent/themes`;
    if (
      !dir ||
      !(yield* isFile(`${home}/.local/state/omarchy/current/theme/pi.json`)) ||
      !(yield* isFile(`${published}/omarchy-system.json`))
    ) {
      return "";
    }
    const fs = yield* FileSystem.FileSystem;
    const { dev, ino } = yield* fs.stat(published);
    const themes = yield* fs.stat(`${dir.replace(/^~(?=\/|$)/, () => home)}/themes`);
    return dev === themes.dev && Option.isSome(ino) && Option.contains(themes.ino, ino.value) ? "omarchy-system" : "";
  }).pipe(Effect.orElseSucceed(() => ""));

export const defaultAgent = (home: string, dry: boolean, reconfigure: boolean) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = `${home}/.config/omarchy/defaults`;
    const dest = `${dir}/agent`;
    if (!reconfigure && (yield* isFile(dest))) {
      const current = (yield* fs.readFileString(dest)).replaceAll("\n", "");
      return yield* Console.log(`→ keeping omarchy default agent: ${current}`);
    }
    yield* Console.log("→ syncing omarchy default agent: pi");
    if (dry) {
      return yield* Console.log(`→ [dry-run] would write ${dest}`);
    }
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(dest, "pi\n");
  });

// Bash stages the hook with the same copier as the rest of the install.
export const postUpdateHook = (home: string, dry: boolean) =>
  Effect.gen(function* () {
    const proc = yield* Proc;
    const staged = `${home}/.local/share/bercail/omarchy/bercail.hook`;
    const hook = `${home}/.config/omarchy/hooks/post-update.d/bercail.hook`;
    if (
      (yield* isFile(hook)) &&
      (yield* proc.run("cmp", ["-s", staged, hook]).pipe(
        Effect.map(({ exitCode }) => exitCode === 0),
        Effect.orElseSucceed(() => false),
      ))
    ) {
      return yield* Console.log(`→ unchanged: ${hook}`);
    }
    const install = "omarchy-hook-install";
    if (Option.isNone(yield* (yield* Which).find(install))) {
      return yield* Console.log(`→ skipping omarchy post-update hook (${install} not found)`);
    }
    if (dry) {
      return yield* Console.log(`→ [dry-run] ${install} post-update ${staged}`);
    }
    const { exitCode } = yield* proc
      .run(install, ["post-update", staged], { inheritOutput: true, keepOutputOnSignal: true })
      .pipe(failAs(`error: ${install}`));
    if (exitCode !== 0) {
      return yield* new ExitWith({ code: exitCode });
    }
  });

const reload = Effect.gen(function* () {
  if (!(yield* variable("HYPRLAND_INSTANCE_SIGNATURE")) || Option.isNone(yield* (yield* Which).find("hyprctl"))) {
    return;
  }
  const proc = yield* Proc;
  yield* proc.run("hyprctl", ["reload"], { silent: true }).pipe(Effect.ignore);
  const result = yield* proc.run("hyprctl", ["configerrors"]).pipe(Effect.option);
  if (Option.isSome(result) && result.value.exitCode === 0) {
    const errors = result.value.stdout.replace(/\n+$/, "");
    if (errors && errors !== "ok") {
      yield* Console.error(`warning: hyprctl configerrors: ${errors}`);
    }
  }
});

const lua = (omarchy: boolean) =>
  omarchy
    ? `
-- SUPER+ALT+RETURN was Tmux; launch the Herdr app (or focus its window) instead.
hl.unbind("SUPER + ALT + RETURN")
o.bind("SUPER + ALT + RETURN", "Herdr", { launch = "herdr-app", focus = "^herdr-app$" })
`
    : `
-- SUPER+ALT+RETURN → Herdr app
hl.unbind("SUPER + ALT + RETURN")
hl.bind("SUPER + ALT + RETURN", hl.dsp.exec_cmd("herdr-app"), { description = "Herdr" })
`;

// grep uses the same locale-aware space class as Bash. Keep the matching lines
// and the original bytes as Latin-1 so invalid UTF-8 survives the edit too.
const conf = Effect.fn(function* (bytes: Buffer, omarchy: boolean) {
  const { exitCode, stdout } = yield* (yield* Proc).run("grep", ["-aE", "SUPER[[:space:]]+ALT,[[:space:]]+RETURN"], {
    stdin: bytes,
    stdoutEncoding: "latin1",
  });
  if (exitCode > 1) {
    yield* Console.error("error: grep could not check Hyprland bindings; nothing written");
    return yield* new Failed();
  }
  const chords = new Set(stdout.split("\n"));
  const binding = omarchy
    ? 'bindd = SUPER ALT, RETURN, Herdr, exec, omarchy-launch-or-focus "^herdr-app$" herdr-app'
    : "bind = SUPER ALT, RETURN, exec, herdr-app";
  const lines = bytes.toString("latin1").split("\n").slice(0, -1);
  let replaced = false;
  const patched = lines.map((line) => {
    if (chords.has(line) && /tmux|Tmux|herdr/.test(line)) {
      replaced = true;
      return binding;
    }
    return line;
  });
  if (!replaced) {
    patched.push("", binding);
  }
  return Buffer.from(`${patched.join("\n")}\n`, "latin1");
});

// Ask through the installer's controlling terminal, then edit only the file it named.
export const bindings = (home: string, step: "bindings" | "lua" | "conf", omarchy: boolean, dry: boolean) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const base = `${home}/.config/hypr/bindings`;
    const kind = step === "bindings" ? ((yield* isFile(`${base}.lua`)) ? "lua" : "conf") : step;
    const file = `${base}.${kind}`;
    if (!(yield* isFile(file))) {
      if (step === "bindings" && !(yield* sourceExists(`${base}.lua`)) && !(yield* sourceExists(`${base}.conf`))) {
        return yield* Console.log("missing");
      }
      yield* Console.error(`warning: hypr bindings not found: ${base}.lua or ${base}.conf`);
      return yield* new Failed();
    }
    // A failed grep used to leave the choice to the prompt. Only an edit needs the bytes.
    const read = fs.readFile(file).pipe(Effect.map((data) => Buffer.from(data)));
    if (step === "bindings") {
      const bytes = yield* read.pipe(Effect.option);
      return Option.exists(bytes, (data) => data.includes("herdr-app")) ? undefined : yield* Console.log(kind);
    }
    yield* Console.log("→ patching hypr bindings for the Herdr app");
    if (dry) {
      return yield* Console.log(`→ [dry-run] would update ${file}`);
    }
    const bytes = yield* read;
    if (bytes.includes("herdr-app")) {
      return yield* Console.log("→ hypr already launches the Herdr app — skipping");
    }
    if (kind === "lua") {
      yield* fs.writeFileString(file, lua(omarchy), { flag: "a" });
    } else {
      const tmp = `${base}.${randomBytes(6).toString("hex")}`;
      yield* fs.writeFile(tmp, yield* conf(bytes, omarchy), { mode: 0o600, flag: "wx" });
      yield* fs.rename(tmp, file).pipe(Effect.tapError(() => fs.remove(tmp).pipe(Effect.ignore)));
    }
    yield* Console.log("→ hypr bindings updated");
    yield* reload;
  });

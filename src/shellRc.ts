import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import { Console, Effect, FileSystem } from "effect";
import { FileError } from "./files.ts";
import { Env } from "./platform/capabilities.ts";
import { kind } from "./skillCopy.ts";

const start = "# >>> bercail";
const end = "# <<< bercail";

// Match awk's records and print each kept line with a newline. Latin-1 maps
// bytes one to one, even for an rc file that isn't UTF-8.
const outside = (text: string, remove: boolean) => {
  const kept: Array<string> = [];
  let skip = false;
  for (const line of text.replace(/\n$/, "").split("\n")) {
    if (line.includes(start)) {
      skip = true;
      if (remove) {
        continue;
      }
    }
    if (!skip && !(remove && line.includes(end))) {
      kept.push(`${line}\n`);
    }
    if (line.includes(end)) {
      skip = false;
    }
  }
  // On amend the new block supplies its own separator.
  while (!remove && kept.at(-1) === "\n") {
    kept.pop();
  }
  return Buffer.from(kept.join(""), "latin1");
};

// Uninstall targets other shells too. Only edit the explicit file it selected.
export const shellRc = Effect.fn(function* (step: "probe" | "upsert" | "remove", dry: boolean) {
  const {
    BERCAIL_RC: rc,
    BERCAIL_RC_SHELL: shell,
    BERCAIL_RC_VERSION: version,
    BERCAIL_RC_BREW: brew,
  } = yield* (yield* Env).vars;
  // A literal replacement character and a lossy decode look identical to Node.
  if (!rc || rc.includes("\uFFFD") || brew?.includes("\uFFFD")) {
    return yield* new FileError({ message: "use unambiguous UTF-8 paths for the shell startup file and brew" });
  }
  if (step === "probe") {
    return;
  }
  const fs = yield* FileSystem.FileSystem;
  const dir = dirname(rc);
  const remove = step === "remove";
  let block = "";
  if (!remove) {
    if (!shell || !version) {
      return yield* new FileError({ message: "set BERCAIL_RC_SHELL and BERCAIL_RC_VERSION" });
    }
    const setup =
      shell === "fish"
        ? "fish_add_path --path --move ~/.local/share/mise/shims ~/.local/bin"
        : `export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:$PATH"
source "$HOME/.config/bercail/shell/bercail.${shell === "zsh" ? "zsh" : "sh"}"`;
    block = `\n${start} v${version}\n${brew ? `${brew}\n` : ""}${setup}\n${end}\n`;
    if (dry) {
      yield* Console.log(`→ [dry-run] mkdir -p ${dir}`);
    } else {
      yield* fs.makeDirectory(dir, { recursive: true });
    }
  }
  const type = yield* kind(rc);
  if (type !== undefined && type !== "File") {
    if (remove) {
      return;
    }
    return yield* new FileError({ message: `${rc} is not a regular file` });
  }
  const text = type === "File" ? Buffer.from(yield* fs.readFile(rc)).toString("latin1") : "";
  const marked = text.includes(start);
  if (remove && !marked) {
    return;
  }
  const action = remove ? "removing marker block from" : marked ? "amending marker block in" : "adding marker block to";
  yield* Console.log(`→ ${action} ${rc}`);
  if (dry) {
    return;
  }
  if (!marked) {
    return yield* fs.writeFileString(rc, block, { flag: "a" });
  }
  // The first append follows links. Amend and remove replace the directory entry.
  const tmp = `${dir}/.bc-${randomBytes(6).toString("hex")}`;
  const file = yield* fs.open(tmp, { mode: 0o600, flag: "wx" });
  yield* file.writeAll(Buffer.concat([outside(text, remove), Buffer.from(block)])).pipe(
    Effect.andThen(fs.rename(tmp, rc)),
    Effect.onError(() => fs.remove(tmp).pipe(Effect.ignore)),
  );
}, Effect.scoped);

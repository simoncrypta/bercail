import { Buffer } from "node:buffer";
import { writeSync } from "node:fs";
import { isatty } from "node:tty";
import { Effect, Stdio, Stream } from "effect";
import { ExitWith } from "../commands/failed.ts";
import { nodeMessage } from "../files.ts";
import { problem } from "./context.ts";

// Pi removes controls and accepts Unicode whitespace. As in the C-locale
// filter, skip any leading high bytes, but require a byte after the keyword.
const directive = /^[ \t\r\u0080-\u00ff]*(?:click|link)[^a-z0-9_]/i;

function filterLine(raw: string) {
  const line = raw.replaceAll(/\u00c2[\u0080-\u009f]/g, "");
  const kept: Array<string> = [];
  let dropped = 0;
  let quoted = false;
  let start = 0;
  let comment = "";
  const add = (statement: string) => {
    if (directive.test(statement)) {
      dropped++;
      return;
    }
    let end = statement.length;
    while (end && (statement[end - 1] === " " || statement[end - 1] === "\t")) {
      end--;
    }
    if (end) {
      kept.push(statement.slice(0, end).replace(/^[ \t]+/, ""));
    }
  };
  for (const token of line.matchAll(/"|%%|;/g)) {
    if (token[0] === '"') {
      quoted = !quoted;
    } else if (!quoted) {
      if (token[0] === "%%") {
        comment = line.slice(token.index);
        break;
      }
      add(line.slice(start, token.index));
      start = token.index + 1;
    }
  }
  add(line.slice(start, line.length - comment.length));
  if (!dropped) {
    return { text: `${line}\n`, dropped };
  }
  const indent = line.match(/^[ \t]*/)?.[0] ?? "";
  const text = [kept.join("; "), comment].filter(Boolean).join(" ");
  return { text: text ? `${indent}${text}\n` : "", dropped };
}

const controls = /[^\t\n\r\u0020-\u007e\u0080-\u00ff]/g;

export function filterDiagram(source: string) {
  const bytes = Buffer.from(source).toString("latin1").replaceAll(controls, "");
  const kept = bytes
    .split(/\r\n?|\n/)
    .map((line) => filterLine(line).text)
    .join("");
  return Buffer.from(kept, "latin1").toString().replace(/\n$/, "");
}

// Use the inherited descriptors directly. Node streams wait for a reader
// even on a nonblocking pipe, where a full buffer must report EAGAIN.
const write = (fd: number, text: string) =>
  Effect.try(() => {
    const bytes = Buffer.from(text, "latin1");
    let offset = 0;
    while (offset < bytes.length) {
      offset += writeSync(fd, bytes, offset, bytes.length - offset);
    }
  });

const stdout = (text: string, code: number) =>
  write(1, text).pipe(
    Effect.catch(({ cause }) => {
      if (cause instanceof Error && "code" in cause && cause.code === "EPIPE") {
        return Effect.fail(new ExitWith({ code: 141 }));
      }
      const reason = cause instanceof Error ? cause.message : String(cause);
      return write(2, `bercail shep: cannot write diagram: ${reason}\n`).pipe(
        Effect.ignore,
        Effect.andThen(Effect.fail(new ExitWith({ code }))),
      );
    }),
  );

export const shepDiagram = Effect.gen(function* () {
  const { stdin } = yield* Stdio.Stdio;
  const terminal = isatty(1);
  const block = 4096;
  let pending = "";
  let output = "";
  let dropped = 0;
  const emit = (line: string) => {
    const result = filterLine(line);
    output += result.text;
    dropped += result.dropped;
  };
  // GNU awk line-buffers terminals. Otherwise even a full block stays
  // buffered until the next byte or the final flush after the warning.
  const flush = () => {
    const end = terminal ? output.length : Math.floor((output.length - 1) / block) * block;
    if (end <= 0) {
      return Effect.void;
    }
    const text = output.slice(0, end);
    output = output.slice(end);
    return stdout(text, 2);
  };
  yield* stdin.pipe(
    Stream.runForEach((chunk) => {
      // Latin-1 maps bytes one-to-one. Strip C0/DEL before splitting on LF,
      // then remove UTF-8 C1 pairs only once the whole line is available.
      const lines = Buffer.from(chunk).toString("latin1").replaceAll(controls, "").split("\n");
      for (const line of lines.slice(0, -1)) {
        emit(pending + line);
        pending = "";
      }
      pending += lines.at(-1) ?? "";
      return flush();
    }),
    Effect.catchTag("PlatformError", (error) => problem(`cannot read diagram: ${nodeMessage(error)}`)),
  );
  if (pending) {
    emit(pending);
    yield* flush();
  }
  // Even if the drop count cannot be written, flush the kept lines.
  const warned =
    !dropped || (yield* Effect.isSuccess(write(2, `bercail shep: dropped ${dropped} click/link statement(s)\n`)));
  if (output) {
    yield* warned ? stdout(output, 1) : Effect.ignore(write(1, output));
  }
  if (!warned) {
    return yield* new ExitWith({ code: 2 });
  }
});

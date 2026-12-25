// What the log of a headless Pi run says of it (`pi -p --mode json`, with
// stderr in the same file, so not every line is an event).
import { Effect } from "effect";
import { readText } from "./files.ts";
import { at, jsonOf } from "./json.ts";

// The session is its header's id, null when it has none. Pi can exit 0 after an
// error or aborted turn: the last assistant message_end decides, not an error
// that a retry got past.
export const readRunLog = (file: string) =>
  Effect.gen(function* () {
    let header: unknown;
    let last: unknown;
    for (const line of (yield* readText(file)).split("\n")) {
      const event = yield* jsonOf(line);
      const type = at(event, "type");
      if (type === "session") {
        header ??= event;
      } else if (type === "message_end" && at(at(event, "message"), "role") === "assistant") {
        last = at(event, "message");
      }
    }
    const id = at(header, "id");
    const stop = at(last, "stopReason");
    return { session_id: typeof id === "string" && id ? id : null, failed: stop === "error" || stop === "aborted" };
  });

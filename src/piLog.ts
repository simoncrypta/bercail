// What the log of a headless Pi run says of it (`pi -p --mode json`, at times
// with stderr in the same file, so not every line is an event).
import { Effect, FileSystem, Stream } from "effect";
import type { Schema } from "effect";
import { FileError, nodeMessage } from "./files.ts";
import { isJsonObject, jsonOf } from "./json.ts";

// The first session a header names, all the assistant's text, and how its last
// turn ended: Pi can exit 0 after an error or aborted turn, and a retry can get
// past an error.
export const readPiLog = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const parts: Array<string> = [];
    let session = "";
    let last: Schema.JsonObject = {};
    yield* fs.stream(file).pipe(
      Stream.decodeText,
      // Only \n ends a line, as in the profile's provider-error.ts: a program's
      // progress on stderr can hold a \r.
      Stream.mapAccum(
        () => "",
        (rest, chunk) => {
          const lines = chunk.split("\n");
          lines[0] = rest + (lines[0] ?? "");
          return [lines.pop() ?? "", lines] as const;
        },
        { onHalt: (rest) => [rest] },
      ),
      Stream.runForEach((line) =>
        Effect.gen(function* () {
          const event = yield* jsonOf(line);
          if (!isJsonObject(event)) {
            return;
          }
          if (!session && event.type === "session" && typeof event.id === "string") {
            session = event.id;
          }
          const message = event.message;
          if (event.type !== "message_end" || !isJsonObject(message) || message.role !== "assistant") {
            return;
          }
          last = message;
          if (Array.isArray(message.content)) {
            for (const part of message.content) {
              if (isJsonObject(part) && part.type === "text" && typeof part.text === "string") {
                parts.push(part.text);
              }
            }
          }
        }),
      ),
      Effect.mapError((error) => new FileError({ message: nodeMessage(error) })),
    );
    const { stopReason, errorMessage } = last;
    const failure =
      stopReason === "error" || stopReason === "aborted"
        ? typeof errorMessage === "string"
          ? errorMessage
          : stopReason
        : undefined;
    return { session, stopReason, failure, text: parts.join("\n") };
  });

// What a provider says when the plan, not the request rate, is used up. A plain 429 is not that.
const PLAN_LIMIT =
  /You've hit your (5-hour|weekly|Opus|Sonnet|Fable) limit|You've hit your usage limit|You've hit your limit|You've reached your Fable limit|You're out of usage credits|Third-party apps now draw from your extra usage, not your plan limits|Claude quota exceeded — rate limit|You're out of extra usage|You have hit your ChatGPT usage limit|You've reached your ChatGPT workspace's usage limit|subscription_sharing_usage_limit_exceeded/;

// The answer of bercail job log. session_id is null when no header names one.
export const readRunLog = (file: string) =>
  readPiLog(file).pipe(
    Effect.map(({ session, stopReason, failure }) => ({
      session_id: session || null,
      failed: failure !== undefined,
      usage_limit: stopReason === "error" && PLAN_LIMIT.test(failure ?? ""),
    })),
  );

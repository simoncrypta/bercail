import { Effect } from "effect";
import type { Schema } from "effect";
import { git } from "../git.ts";
import { isJsonObject } from "../json.ts";
import { flat } from "./context.ts";

export interface Hold {
  reason: string;
  blockers: ReadonlyArray<string>;
}

export const issueId = /^[A-Za-z0-9][A-Za-z0-9._-]*-[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const validBlocker = (value: unknown): value is string =>
  typeof value === "string" && (issueId.test(value) || /^commit:[0-9a-f]{40}([0-9a-f]{24})?$/.test(value));

export const holdOf = (metadata: Schema.Json | undefined): Hold | undefined => {
  if (!isJsonObject(metadata) || metadata.bercail_hold === undefined) {
    return undefined;
  }
  const { reason, blockers } = isJsonObject(metadata.bercail_hold) ? metadata.bercail_hold : {};
  const text = typeof reason === "string" ? flat(reason) : "";
  if (text && Array.isArray(blockers) && blockers.every(validBlocker)) {
    return { reason: text, blockers };
  }
  // A damaged hold must stay visible, never turn into an empty set of satisfied blockers.
  return { reason: "", blockers: [] };
};

export const holdText = ({ reason, blockers }: Hold) =>
  blockers.length ? `held for ${blockers.join(", ")}: ${reason}` : "held · UNKNOWN (invalid hold)";

// Check the local snapshot only, without fetching missing objects or rewriting ancestry.
const probe = (path: string, ...args: Array<string>) =>
  git(["-C", path, ...args], {
    quiet: true,
    env: { GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_GRAFT_FILE: "" },
  });

export const holdStatus = (path: string, hold: Hold, statuses: ReadonlyMap<string, string>) =>
  Effect.gen(function* () {
    const text = holdText(hold);
    if (!hold.blockers.length) {
      return text;
    }
    let tip: string | undefined;
    let ready = true;
    for (const blocker of hold.blockers) {
      const unknown = `${text} · UNKNOWN (${blocker})`;
      if (!blocker.startsWith("commit:")) {
        const status = statuses.get(blocker);
        if (!status) {
          return unknown;
        }
        ready &&= status === "closed";
        continue;
      }
      if (!tip) {
        // A local default branch need not be the remote's trunk.
        const head = yield* probe(path, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD");
        if (head.exitCode !== 0 || !head.stdout.startsWith("refs/remotes/origin/")) {
          return unknown;
        }
        const ref = yield* probe(path, "show-ref", "--verify", "--hash", head.stdout.trim());
        if (ref.exitCode !== 0) {
          return unknown;
        }
        tip = ref.stdout.trim();
      }
      const sha = blocker.slice(7);
      const object = yield* probe(path, "cat-file", "-t", sha);
      if (sha.length !== tip.length || object.exitCode !== 0 || object.stdout !== "commit\n") {
        return unknown;
      }
      const result = yield* probe(path, "merge-base", "--is-ancestor", sha, tip);
      if (result.exitCode === 1) {
        const shallow = yield* probe(path, "rev-parse", "--is-shallow-repository");
        if (shallow.exitCode !== 0 || shallow.stdout !== "false\n") {
          return unknown;
        }
        ready = false;
      } else if (result.exitCode !== 0) {
        return unknown;
      }
    }
    return ready ? `${text} · ready to release` : text;
  });

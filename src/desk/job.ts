import { Buffer, isUtf8 } from "node:buffer";
import { isDeepStrictEqual } from "node:util";
import { Effect, FileSystem } from "effect";
import { bodyBytes, DESC_FILE, descRange, meta, policyAt, stagedMeasure, stagedTree, title } from "../describe.ts";
import type { Terminal } from "../dispatch/history.ts";
import { terminal, terminals } from "../dispatch/history.ts";
import { fail } from "../dispatch/host.ts";
import { gitOut } from "../git.ts";
import { isTrail } from "../jobs/trails.ts";
import { at } from "../json.ts";
import { isFile, mainCheckoutPaths, physical } from "../repo.ts";
import { jobDetails } from "../shep/brief.ts";
import { RequireComplete } from "../shep/context.ts";
import { handoffs } from "../shep/sources.ts";
import { jobBlocks } from "./charts.ts";

const agents = (...args: Array<string>) => terminals(".", "--label", "bercail.role=agent", ...args);
const main = (path: string) => Effect.map(mainCheckoutPaths(path, true), (read) => read.main);
const lead = (t: Terminal) => t.labels?.["bercail.role"] === "agent" && t.labels["bercail.shep"] !== "bg";

const binding = (desk: string) =>
  Effect.gen(function* () {
    const agent = yield* terminal(".", desk);
    const { cwd: worktree, labels, pid } = agent;
    const space = labels?.["bercail.space"];
    const issue = labels?.["bercail.issue"];
    const live = agent.address === desk && agent.state === "live" && lead(agent);
    if (!live || !space?.trim() || !worktree?.startsWith("/")) {
      return yield* fail(`${desk} is not a live desk in a checkout`);
    }
    if (!issue || (!isTrail(issue) && !/^[a-z0-9][a-z0-9._-]*$/i.test(issue))) {
      return yield* fail(`${desk} is not a live desk with a job`);
    }
    const repo = yield* main(worktree);
    const rows = yield* handoffs.pipe(Effect.provideService(RequireComplete, true));
    const index = rows.findLastIndex((r) => r.path === worktree);
    const row = rows[index];
    const matches = row?.desk === desk && row.space === space && row.issue === issue;
    if (!repo || !row?.branch || !matches || (row.repo && row.repo !== repo)) {
      return yield* fail(`cannot match ${desk} to its handoff`);
    }
    const head = yield* gitOut(["-C", worktree, "rev-parse", "--show-toplevel", "--symbolic-full-name", "HEAD"]);
    if (!head.ok || head.out !== `${worktree}\nrefs/heads/${row.branch}`) {
      return yield* fail(`${desk} is not on its handoff branch`);
    }
    for (const later of rows.slice(index + 1)) {
      const owner = later.issue === issue && (later.repo || (yield* main(later.path)));
      if (later.space === space || later.desk === desk || owner === repo || owner === undefined) {
        return yield* fail(`a later handoff replaced ${desk}'s binding`);
      }
    }

    // hc ls omits labels. Ask for details only on possible collisions.
    const lists = yield* Effect.all(
      [agents(), agents("--label", `bercail.space=${space}`), agents("--label", `bercail.issue=${issue}`)],
      { concurrency: "unbounded" },
    );
    const others = new Set<string>();
    for (const [i, list] of lists.entries()) {
      const live = list.filter((t) => t.state === "live");
      const here = live.filter((t) => t.address === desk);
      if (here.length !== 1 || here[0]?.cwd !== worktree) {
        return yield* fail(`cannot confirm ${desk} in the live desk list`);
      }
      for (const t of live) {
        if (!t.address || !/^[a-z0-9_.][a-z0-9_.-]*$/i.test(t.address) || !t.cwd) {
          return yield* fail("incomplete live desk list");
        }
        if (t.address !== desk && (i !== 0 || (yield* physical(t.cwd)) === worktree)) {
          others.add(t.address);
        }
      }
    }
    for (const other of others) {
      const t = yield* terminal(".", other);
      if (t.address !== other || t.state !== "live" || !t.cwd || !t.labels?.["bercail.role"]) {
        return yield* fail(`cannot confirm desk ${other}`);
      }
      if (!lead(t)) {
        continue;
      }
      const shared = t.labels["bercail.space"] === space || (yield* physical(t.cwd)) === worktree;
      const owner = t.labels["bercail.issue"] === issue && (yield* main(t.cwd));
      if (shared || owner === repo || owner === undefined) {
        return yield* fail(`${desk} and ${other} share a space, checkout or job`);
      }
    }
    const current = at(agent.status, "state");
    const key = { space, repo, worktree, issue, branch: row.branch, pid };
    return { key, state: typeof current === "string" && current ? current : "unknown" };
  });

const description = (root: string, raw: Uint8Array | undefined, tree: string | null) =>
  Effect.gen(function* () {
    if (!raw) {
      return null;
    }
    const bytes = Buffer.from(raw).toString("latin1");
    const [header, body] = bytes.split("\n---\n", 2);
    const base = meta(bytes, "base");
    const valid = isUtf8(raw) && body && header?.match(/^[ \t]*tree\b/gim)?.length === 1;
    if (!valid || !tree || meta(bytes, "tree") !== tree) {
      return "stale";
    }
    if (base) {
      const range = yield* descRange(root, tree, bytes);
      if ("error" in range || base !== range.base) {
        return "stale";
      }
    }
    return { title: title(bytes), body: Buffer.from(bodyBytes(bytes), "latin1").toString().trimEnd() };
  });

// A stamp in an example, or a second stamp, can't vouch for the report.
function reportFooter(report: string | null, tree: string | null) {
  const stamp =
    /(?:^|\r?\n)Review-Tree: ([0-9a-f]+)(?:\r?\nDecision-Reply: Q[1-9]\d*@[1-9]\d* [0-9a-f]{64})?(?:\r?\n)?$/;
  const match = report && stamp.exec(report);
  if (!match || match[1] !== tree) {
    return { reportCurrent: false };
  }
  const body = match.input.slice(0, match.index);
  if (/^[ \t]*(?:Review-Tree|Decision-Reply)\b/im.test(body)) {
    return { reportCurrent: false };
  }
  let open = "";
  for (const [, fence = "", rest = ""] of body.matchAll(/^[ \t]*(`{3,}|~{3,})(.*)$/gm)) {
    if (!open) {
      open = fence.startsWith("`") && rest.includes("`") ? "" : fence;
    } else if (!rest.trim() && fence.startsWith(open)) {
      open = "";
    }
  }
  if (open) {
    return { reportCurrent: false };
  }
  const choices = [];
  for (const line of body.split(/\r?\n/).slice(-3).reverse()) {
    const [, choice, cost] = /^Desk-Choice: (.+?) \| Cost: (.+)$/.exec(line) ?? [];
    if (!choice?.trim() || !cost?.trim() || Array.from(line).length > 100) {
      break;
    }
    choices.unshift({ choice: choice.trim(), cost: cost.trim() });
  }
  return choices.length ? { reportCurrent: true, choices } : { reportCurrent: true };
}

export const deskJob = (desk: string) =>
  Effect.gen(function* () {
    const { key } = yield* binding(desk);
    const { space, repo, worktree, issue } = key;
    const before = yield* stagedTree(worktree);
    const details = yield* jobDetails(repo, issue, desk);
    const { change, readable, classified, split, readFirst } = yield* stagedMeasure(
      worktree,
      yield* policyAt(worktree),
    );
    const staged =
      readable && classified
        ? {
            files: change.files - change.left_out.files,
            lines: change.lines,
            leftOut: change.left_out.files,
            split,
            readFirst,
            highStakes: change.high_stakes,
            review: change.review,
          }
        : null;
    const requestBlocks = jobBlocks(details.request);
    const reportBlocks = jobBlocks(details.report);
    const file = `${worktree}/${DESC_FILE}`;
    const raw = (yield* isFile(file))
      ? yield* FileSystem.FileSystem.use((fs) => fs.readFile(file)).pipe(Effect.orElseSucceed(() => undefined))
      : undefined;
    const { key: current, state } = yield* binding(desk);
    if (!isDeepStrictEqual(key, current)) {
      return yield* fail(`${desk}'s job changed during the read; refresh it`);
    }
    const job = { desk, space, repo, worktree, issue, state, ...details, staged, requestBlocks, reportBlocks };
    const status = yield* gitOut(["-C", worktree, "--no-optional-locks", "status", "--porcelain", "-unormal"]);
    if (!status.ok || !status.out) {
      return { ...job, overview: null };
    }
    const after = yield* stagedTree(worktree);
    const same = "tree" in before && "tree" in after && before.tree === after.tree;
    // After a commit the same index tree no longer describes a staged change.
    const tree = same && readable && change.files > 0 && /^[^ ?]/m.test(status.out) ? after.tree : null;
    const overview = {
      tree,
      description: yield* description(worktree, raw, tree),
      ...reportFooter(details.report, tree),
      unstaged: /^.[^ ]/m.test(status.out),
    };
    return { ...job, overview };
  });

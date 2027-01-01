import { isDeepStrictEqual } from "node:util";
import { Effect } from "effect";
import { policyAt, stagedMeasure } from "../describe.ts";
import type { Terminal } from "../dispatch/history.ts";
import { terminal, terminals } from "../dispatch/history.ts";
import { fail } from "../dispatch/host.ts";
import { gitOut } from "../git.ts";
import { isTrail } from "../jobs/trails.ts";
import { at } from "../json.ts";
import { mainCheckoutPaths, physical } from "../repo.ts";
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

export const deskJob = (desk: string) =>
  Effect.gen(function* () {
    const { key } = yield* binding(desk);
    const { space, repo, worktree, issue } = key;
    const details = yield* jobDetails(repo, issue, desk);
    const { change, readable, classified } = yield* stagedMeasure(worktree, yield* policyAt(worktree));
    const staged =
      readable && classified
        ? {
            files: change.files - change.left_out.files,
            lines: change.lines,
            leftOut: change.left_out.files,
            highStakes: change.high_stakes,
            review: change.review,
          }
        : null;
    const requestBlocks = jobBlocks(details.request);
    const reportBlocks = jobBlocks(details.report);
    const now = yield* binding(desk);
    if (!isDeepStrictEqual(key, now.key)) {
      return yield* fail(`${desk}'s job changed during the read; refresh it`);
    }
    return { desk, space, repo, worktree, issue, state: now.state, ...details, staged, requestBlocks, reportBlocks };
  });

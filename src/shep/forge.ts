// A failed forge read makes the queue unknown, not empty. Only repos on the
// corresponding host have a review source; a local repo need not have a login.
import { Effect, Schema } from "effect";
import { DESC_LOCKFILES } from "../describe.ts";
import { gitOut } from "../git.ts";
import { list } from "../jobs/show.ts";
import { nullable } from "../json.ts";
import { variable } from "../platform/env.ts";
import type { Records, Repo } from "./context.ts";
import { queueWait, run } from "./context.ts";

const decodePrs = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        number: Schema.Finite,
        title: nullable(Schema.String),
        url: nullable(Schema.String),
        headRefName: Schema.String,
        createdAt: nullable(Schema.String),
        isDraft: nullable(Schema.Boolean),
        reviewDecision: nullable(Schema.String),
        reviewRequests: nullable(Schema.Array(Schema.Struct({ login: nullable(Schema.String) }))),
        files: nullable(
          Schema.Array(Schema.Struct({ path: Schema.String, additions: Schema.Finite, deletions: Schema.Finite })),
        ),
      }),
    ),
  ),
);

const pullRequests = (repos: ReadonlyArray<Repo>, records: Records) =>
  Effect.gen(function* () {
    const gh = (yield* variable("GH_BIN")) ?? "gh";
    const login = yield* Effect.cached(run(gh, ["api", "user", "--jq", ".login"], undefined, 2000));
    const pages = yield* Effect.forEach(
      repos,
      ({ path: repo }) =>
        Effect.gen(function* () {
          const remote = yield* gitOut(["-C", repo, "remote", "-v"], { quiet: true });
          if (!remote.ok) {
            return yield* Effect.fail(`could not list the remotes of ${repo}`);
          }
          if (!/github\.com[:/]/.test(remote.out)) {
            return [];
          }
          const user = yield* login;
          if (!user) {
            return yield* Effect.fail("no GitHub login");
          }
          const prs = yield* run(
            gh,
            [
              "pr",
              "list",
              "--state",
              "open",
              "--limit",
              "100",
              "--json",
              "number,title,url,isDraft,reviewDecision,headRefName,reviewRequests,files,createdAt",
            ],
            repo,
            2000,
          ).pipe(Effect.flatMap(decodePrs));
          // Handoffs still own a branch after the checkout is gone.
          const branches = new Set(
            [...records.values()].flatMap((r) => (r.repo === repo && r.path && r.branch ? [r.branch] : [])),
          );
          return prs
            .filter(
              (pr) =>
                !pr.isDraft &&
                pr.reviewDecision !== "APPROVED" &&
                (branches.has(pr.headRefName) || pr.reviewRequests?.some((r) => r.login === user)),
            )
            .map((pr) => ({
              kind: "pr" as const,
              repo,
              number: pr.number,
              title: pr.title ?? null,
              url: pr.url ?? null,
              branch: pr.headRefName,
              state: "review" as const,
              since: pr.createdAt ?? null,
              lines: (pr.files ?? []).reduce(
                (n, file) =>
                  DESC_LOCKFILES.has(file.path.split("/").at(-1) ?? "") ? n : n + file.additions + file.deletions,
                0,
              ),
            }));
        }),
      { concurrency: "unbounded" },
    );
    return pages.flat();
  });

const Change = Schema.Struct({
  repository: Schema.String,
  status: Schema.String,
  number: Schema.Finite,
  branch: nullable(Schema.String),
  updatedAt: nullable(Schema.String),
  url: nullable(Schema.String),
  readyForReview: nullable(Schema.Boolean),
  autoMerge: nullable(Schema.Struct({ enabled: nullable(Schema.Boolean) })),
  mergeability: nullable(
    Schema.Struct({
      head_sha: nullable(Schema.String),
      mergeable: nullable(Schema.Boolean),
      gates: nullable(
        Schema.Array(
          Schema.Struct({
            gate_key: Schema.String,
            blocking: nullable(Schema.Boolean),
            status: nullable(Schema.String),
            outcome: nullable(Schema.String),
          }),
        ),
      ),
    }),
  ),
});
const decodeTrail = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ number: Schema.Finite, title: nullable(Schema.String), changes: Schema.Array(Change) }),
  ),
);
const decodeCounts = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      counts: Schema.Struct({
        Open: Schema.Finite,
        OpenHigh: Schema.Finite,
        OpenMedium: Schema.Finite,
        OpenLow: Schema.Finite,
      }),
    }),
  ),
);

const gates = (change: typeof Change.Type) => {
  const auto = change.autoMerge?.enabled ? "; auto-merge is on, so Entire merges it" : "";
  const pass = auto ? `${auto} once every blocking gate passes` : "";
  const draft = (change.readyForReview === false ? "; a draft, so approvals wait on entire trail ready" : "") + pass;
  const m = change.mergeability;
  if (!m?.head_sha) {
    return { state: "unknown", text: `no gate state yet${pass}` };
  }
  const blocking = (m.gates ?? []).filter((g) => g.blocking);
  const failed = blocking.filter((g) => g.status === "failed" || g.outcome === "failed");
  if (failed.length) {
    return { state: "failed", text: `${failed.map((g) => g.gate_key).join(", ")} failed${draft}` };
  }
  if (m.mergeable) {
    return { state: "ready", text: `every blocking gate passed${auto}` };
  }
  const pending = blocking.filter((g) => g.status !== "passed" && g.status !== "skipped");
  return {
    state: "pending",
    text: `waiting on ${pending.map((g) => g.gate_key).join(", ") || "mergeability"}${draft}`,
  };
};

// The board already listed these trails, including the later pages. Never
// retry a failed list (false) or show trails outside the building phase.
const trails = ({ path: repo, review }: Repo, records: Records) =>
  Effect.gen(function* () {
    const origin = yield* gitOut(["-C", repo, "remote", "get-url", "origin"], { quiet: true });
    if (!origin.ok) {
      return yield* Effect.fail("no Entire origin");
    }
    const match = /^entire:\/\/[^/]+\/(et\/[^/]+)\/([^/]+)$/.exec(origin.out);
    if (!match) {
      return [];
    }
    const [, project, repository] = match;
    if (review === false) {
      return yield* Effect.fail("trail list failed");
    }
    const numbers =
      review ??
      (yield* list(repo).pipe(Effect.timeout(1000 * (4 + Math.max(0, (yield* queueWait) - 6)))))
        .filter((t) => t.phase === "building")
        .map((t) => t.id.slice(6));
    const entire = (args: ReadonlyArray<string>) =>
      run("entire", ["trail", ...args, "--project", project, "--json"], repo, 4000);
    const pages = yield* Effect.forEach(
      numbers,
      (n) =>
        Effect.gen(function* () {
          const trail = yield* entire(["show", n]).pipe(Effect.flatMap(decodeTrail));
          const changes = trail.changes.filter((c) => c.repository === repository && c.status === "open");
          return yield* Effect.forEach(
            changes,
            (change) =>
              Effect.gen(function* () {
                const { counts } = yield* entire(["finding", "list", "--trail", `${repository}/${change.number}`]).pipe(
                  Effect.flatMap(decodeCounts),
                );
                const branch = change.branch ?? null;
                const handoff = [...records.values()].find((r) => r.repo === repo && r.branch === branch);
                return {
                  kind: "trail" as const,
                  repo,
                  trail: trail.number,
                  repository,
                  number: change.number,
                  title: trail.title ?? null,
                  url: change.url ?? null,
                  branch,
                  state: "review" as const,
                  since: change.updatedAt ?? null,
                  lines: 0,
                  findings: {
                    open: counts.Open,
                    high: counts.OpenHigh,
                    medium: counts.OpenMedium,
                    low: counts.OpenLow,
                  },
                  gates: gates(change),
                  ...(handoff ? { path: handoff.path, space: handoff.space } : null),
                };
              }),
            { concurrency: "unbounded" },
          );
        }),
      { concurrency: "unbounded" },
    );
    return pages.flat();
  });

export const forge = (repos: ReadonlyArray<Repo>, records: Records) =>
  Effect.gen(function* () {
    const [changes, prs] = yield* Effect.all(
      [
        Effect.forEach(
          repos.filter((r) => r.backend === "entire"),
          (r) => trails(r, records),
          { concurrency: "unbounded" },
        ),
        pullRequests(
          repos.filter((r) => r.backend === "gh"),
          records,
        ),
      ],
      { concurrency: "unbounded" },
    );
    return [...changes.flat(), ...prs];
  });

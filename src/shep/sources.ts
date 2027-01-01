import { resolve } from "node:path";
import { Clock, Effect } from "effect";
import { atShell, samePid } from "../desk/resume.ts";
import { FileError, entryAt, readText, sourceExists } from "../files.ts";
import { listSnapshot } from "../jobs/show.ts";
import { at, byBytes, isJsonObject, jsonOf, parseJson } from "../json.ts";
import { Paths, Processes } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { records as toml } from "../platform/toml.ts";
import { policyJson } from "../policy.ts";
import { configFile, gitBackend, mainCheckout, tilde } from "../repo.ts";
import { RequireComplete, bd, directory, mainOf, quiet, run, self, state, stateDir } from "./context.ts";
import type { Desk, Handoff, Issue, Repo } from "./context.ts";
import type { Hold } from "./hold.ts";
import { holdOf, holdStatus } from "./hold.ts";

const string = (v: unknown) => (typeof v === "string" ? v : null);
const optional = (file: string) => readText(file).pipe(Effect.orElseSucceed(() => ""));

const discovery = (file: string) =>
  Effect.gen(function* () {
    if (!(yield* RequireComplete)) {
      return yield* optional(file);
    }
    return (yield* sourceExists(file)) ? yield* readText(file) : "";
  });

// Keep non-job rows too: a later handoff to the same path invalidates a report.
export const handoffs = Effect.gen(function* () {
  const rows: Array<Handoff> = [];
  for (const line of (yield* discovery(`${yield* state}/handoffs.jsonl`)).split("\n")) {
    const row = yield* jsonOf(line);
    if (line.trim() && !isJsonObject(row) && (yield* RequireComplete)) {
      return yield* new FileError({ message: "invalid handoff" });
    }
    if (isJsonObject(row) && typeof row.path === "string" && row.path) {
      rows.push({
        path: row.path,
        repo: string(row.repo) ?? "",
        issue: string(row.issue) ?? "",
        branch: string(row.branch),
        space: string(row.space),
        desk: string(row.desk),
        model: string(row.model),
        label: string(row.label),
      });
    }
  }
  return rows;
});

const orphaned = (path: string) =>
  Effect.gen(function* () {
    const gitdir = /^gitdir: (.+)/.exec(yield* optional(`${path}/.git`))?.[1];
    return gitdir !== undefined && !(yield* sourceExists(resolve(path, gitdir)));
  });

// A checkout can occur hundreds of times. Resolve each surviving path once.
const checkouts = (input: ReadonlyArray<{ path: string; repo?: string }>) =>
  Effect.gen(function* () {
    const paths = yield* Effect.forEach(
      input,
      ({ path, repo }) =>
        Effect.gen(function* () {
          return repo && !(yield* directory(path)) ? repo : path;
        }),
      { concurrency: 32 },
    );
    const mains = new Map(
      yield* Effect.forEach(
        new Set(paths),
        (path) =>
          Effect.gen(function* () {
            const main = yield* mainOf(path);
            // Past handoffs include folders that are no longer checkouts, or whose repo is gone.
            if (!main && (yield* RequireComplete) && (yield* entryAt(`${path}/.git`)) && !(yield* orphaned(path))) {
              return yield* new FileError({ message: `cannot identify checkout ${path}` });
            }
            return [path, main] as const;
          }),
        { concurrency: 8 },
      ),
    );
    return paths.map((p) => mains.get(p));
  });

export const recordsOf = (rows: ReadonlyArray<Handoff>) =>
  Effect.gen(function* () {
    const mains = yield* checkouts(rows);
    const result = new Map<string, Handoff>();
    for (const [i, row] of rows.entries()) {
      const repo = mains[i];
      if (row.issue && repo) {
        result.set(`${repo}\u001f${row.issue}`, { ...row, repo });
      }
    }
    return result;
  });
export const records = handoffs.pipe(Effect.flatMap(recordsOf));

export const hc = (args: ReadonlyArray<string>, seconds = 2) =>
  Effect.gen(function* () {
    return yield* run((yield* variable("HC_BIN")) ?? "hc", args, undefined, seconds * 1000);
  });

const stale = Effect.gen(function* () {
  const raw = yield* run(yield* self, ["shep", "stale-code"], undefined, 2000);
  const rows = yield* parseJson(raw);
  return Array.isArray(rows) ? rows.filter(isJsonObject) : [];
}).pipe(Effect.orElseSucceed(() => []));

// A failed detail read fails the snapshot: dropping a working desk could make
// its staged change look ready for review. The queue bounds the scan as a whole.
export const desks = (seconds = 2) =>
  Effect.gen(function* () {
    const rows = at(yield* parseJson(yield* hc(["ls", "--json", "--label", "bercail.role=agent"])), "terminals");
    if (!Array.isArray(rows)) {
      return yield* new FileError({ message: "invalid desk list" });
    }
    const live = rows.filter((row) => at(row, "state") === "live");
    const details = yield* Effect.forEach(
      live,
      (row) =>
        Effect.gen(function* () {
          const address = at(row, "address");
          if (typeof address !== "string" || !address) {
            return yield* new FileError({ message: "missing desk address" });
          }
          const data = yield* parseJson(yield* hc(["get", address, "--json"], seconds));
          if (!isJsonObject(data) || data.address !== address) {
            return yield* new FileError({ message: "missing desk detail" });
          }
          return { address, data };
        }),
      { concurrency: "unbounded" },
    );
    const changed = details.length ? yield* stale : [];
    return yield* Effect.forEach(
      details,
      ({ address, data: d }) =>
        Effect.gen(function* () {
          const label = (key: string) => string(at(d.labels, `bercail.${key}`));
          const cwd = string(d.cwd);
          const desk: Desk = {
            address,
            name: string(d.name),
            cwd,
            turn: typeof d.turn === "number" ? d.turn : null,
            repo: cwd ? ((yield* mainCheckout(cwd)) ?? "") : "",
            state: string(at(d.status, "state")) ?? "unknown",
            issue: label("issue"),
            title: label("issue_title"),
            space: label("space"),
            model: label("model"),
            bg: label("shep") === "bg",
            review_session: label("review.session") ?? undefined,
            stale_code: changed.some(
              (p) => p.terminal === address && typeof d.pid === "number" && (p.pid === d.pid || p.ppid === d.pid),
            ),
          };
          if (desk.bg || (!d.reported && atShell(d))) {
            return desk;
          }
          // Restart uses this Pi's session folder, even if the terminal has moved.
          let folder = cwd;
          if (typeof d.pid === "number" && /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/.test(address)) {
            const session = yield* jsonOf(yield* optional(`${yield* state}/desk-sessions/${address}.json`));
            if (isJsonObject(session) && session.address === address && samePid(session, d)) {
              const processes = yield* Processes;
              const ticks = processes.startTicks(d.pid).pipe(Effect.orElseSucceed(() => undefined));
              if (!session.start_ticks || session.start_ticks === (yield* ticks)) {
                folder = string(session.cwd) || cwd;
              }
            }
          }
          if (folder) {
            // Home can only discount a desk when the folder is known to be gone.
            const found = (yield* RequireComplete) ? yield* entryAt(folder) : yield* directory(folder);
            if (!found) {
              desk.missing_folder = folder;
            }
          }
          return desk;
        }),
      { concurrency: 8 },
    );
  });

// Agents the person opened on a main checkout (the Herdr desk mod's explore
// sessions): no job and no desk, so only the board names them. None when hc does not answer.
export const explorers = Effect.gen(function* () {
  const rows = at(yield* parseJson(yield* hc(["ls", "--json", "--label", "bercail.role=explore"])), "terminals");
  return (Array.isArray(rows) ? rows : []).flatMap((row) =>
    at(row, "state") === "live"
      ? [{ address: string(at(row, "address")) ?? "?", cwd: string(at(row, "cwd")) ?? "?" }]
      : [],
  );
}).pipe(Effect.orElseSucceed(() => []));

export const repoList = (live?: ReadonlyArray<Desk>, history?: ReadonlyArray<Handoff>) =>
  Effect.gen(function* () {
    const { home } = yield* Paths;
    const candidates: Array<{ path: string; from: string; repo?: string }> = [];
    for (const r of toml(yield* discovery(yield* configFile))) {
      if (r.section?.length === 1 && r.section[0] === "git" && "key" in r) {
        candidates.push({ path: r.key, from: "config" });
      }
      if (r.section?.length === 2 && r.section[0] === "policy") {
        candidates.push({ path: r.section[1], from: "config" });
      }
    }
    const raw = yield* discovery(`${yield* state}/policy-trust.json`);
    const trust = yield* jsonOf(raw);
    if (raw && !isJsonObject(trust) && (yield* RequireComplete)) {
      return yield* new FileError({ message: "invalid policy trust" });
    }
    if (isJsonObject(trust)) {
      for (const path of Object.keys(trust)) {
        candidates.push({ path, from: "trust" });
      }
    }
    for (const { path, repo } of history ?? (yield* handoffs)) {
      candidates.push({ path, repo, from: "handoffs" });
    }
    for (const { cwd } of live ?? (yield* desks().pipe(Effect.orElseSucceed(() => [])))) {
      if (cwd) {
        candidates.push({ path: cwd, from: "desks" });
      }
    }
    for (const line of (yield* discovery(`${yield* stateDir}/repos`)).split("\n")) {
      const path = line.trim();
      if (path && !path.startsWith("#")) {
        candidates.push({ path, from: "extras" });
      }
    }
    const mains = yield* checkouts(candidates.map((c) => ({ ...c, path: tilde(home, c.path) })));
    const sources = new Map<string, Set<string>>();
    for (const [i, path] of mains.entries()) {
      if (!path) {
        continue;
      }
      const from = sources.get(path) ?? new Set<string>();
      from.add(candidates[i].from);
      sources.set(path, from);
    }
    return [...sources.keys()]
      .sort(byBytes)
      .map((path) => ({ path, from: [...(sources.get(path) ?? [])].sort(byBytes) }));
  });

const openIssues = (path: string, board: boolean) =>
  Effect.gen(function* () {
    const raw = yield* parseJson(yield* bd(["list", "--all", "--json", "--limit", "0"], path));
    if (!Array.isArray(raw)) {
      return null;
    }
    const out: Array<Issue> = [];
    const holds: Array<[Issue, Hold]> = [];
    const statuses = new Map<string, string>();
    for (const row of raw) {
      if (!isJsonObject(row) || typeof row.id !== "string" || typeof row.status !== "string") {
        return null;
      }
      statuses.set(row.id, row.status);
      if (row.status !== "closed") {
        const issue = { id: row.id, title: string(row.title), status: row.status };
        out.push(issue);
        const hold = board && holdOf(row.metadata);
        if (hold) {
          holds.push([issue, hold]);
        }
      }
    }
    // A blocker can follow the held job, and closed rows never reach the view.
    for (const [issue, hold] of holds) {
      issue.hold = yield* holdStatus(path, hold, statuses);
    }
    return out;
  }).pipe(Effect.orElseSucceed(() => null));

const openTrails = (path: string, board: boolean) =>
  Effect.gen(function* () {
    // Leave the last second to stop the page read and render what arrived.
    const partial = board && !(yield* RequireComplete);
    const deadline = partial ? (yield* Clock.currentTimeMillis) + 5000 : undefined;
    const { trails, cut, blockersCut } = yield* listSnapshot(path, { deadline }).pipe(Effect.timeout(6000));
    const issues: Array<Issue> = [];
    const review: Array<string> = [];
    for (const t of trails) {
      if (t.phase === "building") {
        review.push(t.id.slice(6));
      }
      const phase = string(t.phase);
      const started = t.record !== null || (phase !== null && phase !== "planning" && phase !== "draft");
      issues.push({
        id: t.id,
        title: string(t.title),
        phase,
        waiting: t.waiting_on,
        status: started ? "in_progress" : "open",
      });
    }
    return { issues, review, cut, blockersCut };
  }).pipe(Effect.orElseSucceed(() => false as const));

export const backendOf = (path: string) =>
  gitBackend(path).pipe(
    quiet,
    Effect.map((b) => (b === 130 ? null : b)),
  );
export const repos = (board?: { live: ReadonlyArray<Desk>; rows: ReadonlyArray<Handoff> }) =>
  Effect.gen(function* () {
    const paths = yield* repoList(board?.live, board?.rows);
    return yield* Effect.forEach(
      paths,
      ({ path, from }) =>
        Effect.gen(function* () {
          const backend = yield* backendOf(path);
          const p = yield* policyJson(path);
          const policy = "error" in p ? null : !p.json.file ? "none" : p.json.trusted ? "trusted" : "untrusted";
          const beads = yield* directory(`${path}/.beads`);
          if (!beads && (yield* RequireComplete) && (yield* entryAt(`${path}/.beads`))) {
            return yield* new FileError({ message: `cannot read ${path}/.beads` });
          }
          const entire = backend === "entire";
          const [local, trails] = yield* Effect.all(
            [
              beads ? openIssues(path, !!board) : Effect.succeed([]),
              entire ? openTrails(path, !!board) : Effect.succeed(null),
            ],
            { concurrency: "unbounded" },
          );
          // A missed source is UNKNOWN, never a shorter list of open jobs.
          const issues =
            local === null || trails === false || (!beads && !entire) ? null : [...local, ...(trails?.issues ?? [])];
          return {
            path,
            backend,
            policy,
            open: issues?.length ?? null,
            from,
            issues,
            beads,
            entire,
            review: trails && trails.review,
            trailsCut: !!trails && trails.cut,
            blockersCut: !!trails && trails.blockersCut,
          } satisfies Repo;
        }),
      { concurrency: "unbounded" },
    );
  });

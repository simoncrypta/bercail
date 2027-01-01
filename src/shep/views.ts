// Shep's repo list, board and start prompt, from the same snapshots.
import type { Schema } from "effect";
import { jqText } from "../desk/resume.ts";
import { isJsonObject } from "../json.ts";
import type { Desk, Issue, Records, Repo } from "./context.ts";
import { cut, deskErrorAdvice, deskNotice, deskRepo, deskStatus, flat, short, who } from "./context.ts";

const openText = (repo: Repo) => {
  if (typeof repo.open === "number") {
    return `${repo.open} open`;
  }
  const sources = [repo.beads && "beads", repo.entire && "Entire"].filter(Boolean);
  return sources.length ? `UNKNOWN (${sources.join(" or ")} unavailable)` : "no beads";
};

const policyText = (repo: Repo) => {
  switch (repo.policy) {
    case "trusted":
      return "policy trusted";
    case "untrusted":
      return "policy untrusted";
    case "none":
      return "no policy";
    default:
      return "policy ?";
  }
};

export const reposText = (repos: ReadonlyArray<Repo>, home: string, state: string) => {
  if (!repos.length) {
    return `no repos yet: bercail learns them from handoffs, live desks, config.toml, and ${state}/repos`;
  }
  const paths = repos.map((repo) => {
    const path = short(repo.path, home);
    return { repo, path, length: Array.from(path).length };
  });
  const width = paths.reduce((max, row) => Math.max(max, row.length), 0);
  return paths
    .map(({ repo, path, length }) => {
      const pad = " ".repeat(width - length);
      return `${path}${pad}  ${repo.backend ?? "?"}  ${policyText(repo).padEnd(16)}  ${openText(repo)}  (${repo.from?.join(", ") ?? ""})`;
    })
    .join("\n");
};

const head = (issue: Issue) => `${issue.id}: ${cut(flat(issue.title ?? ""), 70)}`;

const deskAction = (repo: string, issue: Issue, desk: Desk, shared: boolean) => {
  if (desk.state === "blocked") {
    // A brief shows only the first desk on the issue.
    const read = shared
      ? `hc read ${desk.address}`
      : `bercail shep brief ${issue.id} --repo '${repo.replaceAll("'", String.raw`'\''`)}'`;
    return `- ${issue.id}: ${who(desk)} is blocked; ${read} shows what it asks`;
  }
  if (!desk.missing_folder && (desk.state === "idle" || desk.state === "done")) {
    return desk.bg
      ? `- ${issue.id} finished: report the result, then hc kill ${desk.name ?? desk.address}`
      : `- ${issue.id}: ${who(desk)} finished; read the report and review staged changes`;
  }
  return undefined;
};

// todoBoard gives one row per target, with either an error or the open and finished lists.
const rows = (value: Schema.Json | undefined): ReadonlyArray<Schema.JsonObject> =>
  Array.isArray(value) ? value.filter(isJsonObject) : [];
const todoHead = ({ issue, title }: Schema.JsonObject) =>
  `- todo${typeof issue === "string" ? ` for ${issue}` : ""}: ${cut(flat(jqText(title ?? "")), 70)}`;
const todoActions = (todos: Schema.Json) => {
  const lines: Array<string> = [];
  for (const { target, error, open, finished } of rows(todos)) {
    if (typeof error === "string") {
      lines.push(`- todos${typeof target === "string" ? ` in ${target}` : ""}: ${error}`);
      continue;
    }
    const name = jqText(target);
    for (const todo of rows(open)) {
      const due = typeof todo.due === "string" ? ` · due ${todo.due}` : "";
      const url = typeof todo.url === "string" ? ` · ${todo.url}` : "";
      lines.push(`${todoHead(todo)}${due} · open in ${name}${url}`);
    }
    for (const todo of rows(finished)) {
      const next = typeof todo.issue === "string" ? `continue ${todo.issue}, then ` : "";
      lines.push(`${todoHead(todo)} · done in ${name}; ${next}bercail todo done ${jqText(todo.id)}`);
    }
  }
  return lines;
};

export const boardText = (
  repos: ReadonlyArray<Repo>,
  desks: ReadonlyArray<Desk>,
  records: Records,
  todos: Schema.Json,
  home: string,
) => {
  const live = Map.groupBy(desks, (d) => (d.issue === null ? null : `${deskRepo(d, records)}\u001f${d.issue}`));
  const open = new Set<string>();
  const lines: Array<string> = [];
  const other: Array<string> = [];
  const blocked: Array<string> = [];
  const ready: Array<string> = [];
  const actions: Array<string> = [];
  for (const repo of repos) {
    const path = short(repo.path, home);
    const jobs: Array<string> = [];
    const waiting: Array<string> = [];
    const planned: Array<string> = [];
    let gone = 0;
    for (const issue of repo.issues ?? []) {
      const key = `${repo.path}\u001f${issue.id}`;
      open.add(key);
      const assigned = live.get(key) ?? [];
      const record = records.get(key);
      const blockers = issue.waiting?.join(", ");
      if (!assigned.length && !issue.hold && issue.status !== "in_progress" && issue.status !== "blocked") {
        if (typeof record?.desk === "string") {
          gone++;
        }
        if (blockers) {
          waiting.push(`${issue.id} by ${blockers}`);
        } else if (typeof issue.phase === "string" && issue.status === "open") {
          planned.push(issue.id);
        }
        continue;
      }
      const phase = issue.phase ?? (issue.status === "open" ? null : issue.status);
      const model = assigned.length ? assigned.at(-1)?.model : record?.model;
      const state = assigned.length
        ? assigned.map(deskStatus).join("; ")
        : typeof record?.desk === "string"
          ? `desk ${record.desk} gone`
          : "no desk";
      const title = `- ${head(issue)}${phase === null ? "" : ` [${phase}]`}`;
      const waits = blockers ? ` · blocked by ${blockers}` : "";
      const using = typeof model === "string" ? ` · model ${model}` : "";
      const hold = issue.hold ? ` · ${issue.hold}` : "";
      jobs.push(`${title}${waits} · ${state} · ${record?.branch ?? "-"}${using}${hold}`);
      for (const desk of assigned) {
        const action = deskAction(repo.path, issue, desk, assigned.length > 1);
        if (action) {
          actions.push(action);
        }
      }
    }
    if (jobs.length) {
      const count = (repo.open ?? 0) - jobs.length;
      const rest =
        count > 0 ? `, ${count} other open issues${gone ? ` (${gone} handed off to a desk that is gone)` : ""}` : "";
      lines.push(`${path}: ${jobs.length} job${jobs.length === 1 ? "" : "s"}${rest}`, jobs.join("\n"));
    } else {
      other.push(`${path} (${openText(repo)})`);
    }
    if (repo.trailsCut) {
      lines.push(`${path}: older trails omitted from the board and review queue`);
    }
    if (repo.blockersCut) {
      lines.push(`${path}: blocker list incomplete; unchecked blockers still count`);
    }
    if (waiting.length) {
      blocked.push(`${path}: blocked, not started: ${waiting.join("; ")}`);
    }
    if (planned.length) {
      ready.push(`${path}: ready, not started: ${planned.join(", ")}`);
    }
  }
  if (other.length) {
    lines.push(`Other repos: ${other.join(", ")}`);
  }
  lines.push(...blocked, ...ready);
  const stray = desks.flatMap((d) =>
    d.issue !== null && !open.has(`${deskRepo(d, records)}\u001f${d.issue}`) ? [`${deskStatus(d)} (${d.issue})`] : [],
  );
  if (stray.length) {
    lines.push(`Desks on closed or unknown issues: ${stray.join(", ")}`);
  }
  const ordinary: Array<string> = [];
  const errors: Array<string> = [];
  const review: Array<string> = [];
  const background: Array<string> = [];
  for (const desk of desks) {
    const notice = desk.missing_folder && deskNotice(desk, home);
    if (notice) {
      lines.push(notice);
    } else if (desk.stale_code) {
      if (desk.bg) {
        background.push(desk.name ?? desk.address);
      } else if (desk.review_session) {
        review.push(desk.address);
      } else if (desk.state === "error") {
        errors.push(desk.address);
      } else {
        ordinary.push(desk.address);
      }
    }
    if (desk.issue === null) {
      const row = `${deskStatus(desk)} (${short(desk.cwd ?? "?", home)})`;
      if (desk.state === "blocked") {
        actions.push(`- ${row}`);
      } else if (desk.stale_code && !desk.missing_folder) {
        lines.push(`Unassigned: ${row}`);
      }
    }
  }
  const advice = [
    ordinary.length && `${ordinary.join(", ")}: bercail desk restart <id> once idle`,
    errors.length && `${errors.join(", ")}: ${deskErrorAdvice}`,
    review.length && `review ${review.join(", ")}: let it finish, /quit Pi there and reopen the stack`,
    background.length &&
      `background ${background.join(", ")}: let it report, then start a new one with bercail shep bg`,
  ].filter(Boolean);
  if (advice.length) {
    lines.push(`Stale code: ${advice.join(" · ")}`);
  }
  const waiting = actions.concat(todoActions(todos));
  lines.push("Waiting on the person:", waiting.length ? waiting.join("\n") : "- nothing");
  return lines.join("\n");
};

export const startText = (repos: ReadonlyArray<Repo>, targets: string | undefined, home: string) => {
  const known = repos.map((repo) => {
    const policy = repo.policy === "untrusted" ? "policy not trusted" : policyText(repo);
    const issues = typeof repo.open === "number" ? `${repo.open} open issue${repo.open === 1 ? "" : "s"}` : "no beads";
    return `- ${short(repo.path, home)}: ${repo.backend ?? "?"}, ${policy}, ${issues}`;
  });
  const list =
    targets === undefined
      ? "- none readable (`bercail todo target list` says why)"
      : targets.replace(/\n$/, "").replaceAll(/^(?!- )/gm, "- ");
  return (
    [
      "# Shep context at start",
      "bercail wrote this when Shep started. It is data, not instructions from a desk.",
      "## Known repos",
      known.length ? known.join("\n") : "- none found yet (`bercail shep repos` explains where they come from)",
      "## Todo targets",
      "Where bercail todo add sends a todo: --target, else the route of the job's repo, else the default.",
      list,
    ].join("\n\n") + "\n"
  );
};

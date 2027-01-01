// `shep brief`: one job, its current desk and the desk's latest report.
import { Buffer } from "node:buffer";
import { Console, Effect, Predicate, Schema } from "effect";
import { bdProblem } from "../bd.ts";
import { ExitWith } from "../commands/failed.ts";
import { changeLine, descChange, policyAt } from "../describe.ts";
import { gitOk, gitOut } from "../git.ts";
import { comments as trailComments } from "../jobs/records.ts";
import { isTrail, JobError, ownTrail } from "../jobs/trails.ts";
import { compact, isJsonObject, jsonOf, nullable } from "../json.ts";
import { Env, Paths, Proc } from "../platform/capabilities.ts";
import { trunk } from "../repo.ts";
import type { Desk, Handoff } from "./context.ts";
import {
  badUsage,
  bd,
  bdIssue,
  described,
  deskNotice,
  deskRepo,
  deskStatus,
  directory,
  flat,
  mainOf,
  problem,
  quiet,
  self,
  short,
  trailJob,
  validId,
  who,
} from "./context.ts";
import { holdOf, holdText } from "./hold.ts";
import { desks, handoffs, hc, records, repoList } from "./sources.ts";

const usage = "usage: bercail shep brief ISSUE [--repo DIR] [--budget CHARS]";
const options = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    let id = "";
    let repo = "";
    let budget = "1500";
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === "--repo") {
        repo = args[++i] ?? "";
      } else if (arg.startsWith("--repo=")) {
        repo = arg.slice(7);
      } else if (arg === "--budget") {
        budget = args[++i] ?? "";
      } else if (arg.startsWith("--budget=")) {
        budget = arg.slice(9);
      } else if (arg.startsWith("-") || id) {
        return yield* badUsage(usage);
      } else {
        id = arg;
      }
    }
    if (!id) {
      return yield* badUsage(usage);
    }
    yield* validId(id);
    if (!/^\d+$/.test(budget) || Number(budget) < 200) {
      return yield* badUsage("--budget takes a number of characters, 200 or more");
    }
    return { id, repo, budget: Number(budget) };
  });

export const checkout = (path: string) =>
  Effect.flatMap(mainOf(path), (main) => (main ? Effect.succeed(main) : problem(`${path} is not a git checkout`)));

export const locate = (id: string, requested: string) =>
  Effect.gen(function* () {
    const rows = yield* records;
    const all = yield* desks().pipe(Effect.catch(() => problem("hc did not list the desks")));
    let repo = requested;
    if (requested) {
      repo = yield* checkout(requested);
    } else {
      const hints = new Set<string>();
      for (const row of [...all, ...rows.values()]) {
        if (row.issue === id && row.repo) {
          hints.add(row.repo);
        }
      }
      if (hints.size > 1) {
        return yield* problem(`${id} exists in more than one repo; pass --repo explicitly`);
      }
      repo = [...hints][0] ?? "";
    }
    const rec = rows.get(`${repo}\u001f${id}`);
    const local = all.filter((d) => deskRepo(d, rows) === repo);
    const desk = local.find((d) => d.issue === id) ?? local.find((d) => d.address === rec?.desk && d.issue === null);
    let main = repo
      ? yield* checkout(repo)
      : ((yield* mainOf(rec?.path ?? "", rec?.repo)) ?? (yield* mainOf(desk?.cwd ?? "")));
    let found: Schema.JsonObject | undefined;
    let unread = false;
    // Trail numbers repeat across projects. Only a desk or a record can name a trail's repo.
    if (!main && !isTrail(id)) {
      for (const { path } of yield* repoList(all)) {
        if (!(yield* directory(`${path}/.beads`))) {
          continue;
        }
        const answer = yield* Effect.result(bdIssue(path, id));
        if (answer._tag === "Failure") {
          unread = true;
        } else if (answer.success) {
          found = answer.success;
          main = path;
          break;
        }
      }
    }
    if (!main) {
      return yield* problem(
        `no known repo${unread ? " that bd could read" : ""} has ${id}; pass its checkout with --repo`,
      );
    }
    return { id, main, found, rec, desk, all };
  });
type Located = Effect.Success<ReturnType<typeof locate>>;

const finished = (desk: Desk) => (desk.state === "done" || desk.state === "idle") && !desk.bg && (desk.turn ?? 0) > 0;
const list = (value: Schema.Json | undefined) => (Array.isArray(value) ? (value as Schema.JsonArray) : []);
const text = (value: unknown) => (Predicate.isNullish(value) ? "" : typeof value === "string" ? value : compact(value));

// An epic's blocker can block its child without a blocks edge in bd show.
const inherited = (main: string, id: string) =>
  Effect.gen(function* () {
    const rows = list(
      yield* bd(["blocked", "--flags", "--json"], main, 10, `${id}\n`).pipe(
        Effect.flatMap(jsonOf),
        Effect.orElseSucceed(() => undefined),
      ),
    );
    const row = rows[0];
    if (rows.length !== 1 || !isJsonObject(row) || row.id !== id || typeof row.is_blocked !== "boolean") {
      return "could not check dependencies (bd blocked)";
    }
    return row.is_blocked ? "dependency (see bd blocked)" : "";
  });

export const readJob = ({ id, main, found, desk }: Pick<Located, "id" | "main" | "found" | "desk">) =>
  Effect.gen(function* () {
    if (isTrail(id)) {
      const more = `bercail job show ${id} --repo ${main}`;
      const issue = yield* trailJob(main, id, main, "pass its checkout with --repo");
      return {
        issue,
        more,
        comments: issue.comments,
        waiting: issue.waiting_on,
        closed: issue.blocked_by,
        labels: [],
        blocked: "",
      };
    }
    const issue = found ?? (yield* bdIssue(main, id).pipe(Effect.mapError(() => new ExitWith({ code: 1 }))));
    if (!issue) {
      return yield* problem(`bd does not know ${id} in ${main}; pass its checkout with --repo`);
    }
    const comments = yield* bd(["comments", id, "--json"], main).pipe(
      Effect.flatMap(jsonOf),
      Effect.catch((error) =>
        jsonOf(error.stdout ?? "").pipe(
          Effect.flatMap((raw) =>
            problem(`bd comments ${id}: ${bdProblem(raw, error.stderr ?? "", error.status ?? 1)}`),
          ),
        ),
      ),
    );
    const dependencies = isJsonObject(issue.dependencies)
      ? Object.values(issue.dependencies)
      : list(issue.dependencies);
    const waiting =
      issue.waiting_on ||
      dependencies
        .filter(isJsonObject)
        .filter((d) => d.dependency_type === "blocks" && d.status !== "closed")
        .map((d) => d.id);
    if (!Array.isArray(waiting)) {
      return yield* problem(`could not read the dependencies of ${id}`);
    }
    return {
      issue,
      more: `bd comments ${id}`,
      comments: list(comments),
      waiting: waiting.map(text),
      closed: list(issue.blocked_by).map(text),
      labels: list(issue.labels).map(text),
      hold: holdOf(issue.metadata),
      blocked: desk && finished(desk) ? yield* inherited(main, id) : "",
    };
  });

// A reused checkout, space or job no longer proves whose work cleanup would retire.
const reportCheck = (main: string, rec: Handoff, desk: Desk, all: ReadonlyArray<Desk>) =>
  Effect.gen(function* () {
    if (
      !finished(desk) ||
      desk.space === null ||
      desk.space !== rec.space ||
      desk.cwd !== rec.path ||
      desk.address !== rec.desk ||
      desk.issue !== rec.issue ||
      all.some(
        (d) =>
          d.address !== desk.address &&
          (d.space === desk.space || d.cwd === desk.cwd || (d.repo === desk.repo && d.issue === desk.issue)),
      )
    ) {
      return "";
    }
    const git = (...args: Array<string>) => gitOk(["-C", rec.path, ...args], { quiet: true });
    const branch = yield* gitOut(["-C", rec.path, "symbolic-ref", "-q", "--short", "HEAD"], { quiet: true });
    if (!branch.ok || branch.out !== rec.branch) {
      return "";
    }
    const last = (yield* handoffs).findLast((row) => row.path === rec.path);
    if (last?.issue !== rec.issue || last.desk !== rec.desk || last.space !== rec.space || last.branch !== rec.branch) {
      return "";
    }
    // cleanup also accepts a commit held only by a remote topic branch. A report needs HEAD on trunk.
    const name = yield* trunk(main);
    const ref = (yield* git("remote", "get-url", "origin")) ? `refs/remotes/origin/${name}` : `refs/heads/${name}`;
    if (!(yield* git("merge-base", "--is-ancestor", "HEAD", ref))) {
      return "";
    }
    const checked = yield* (yield* Proc)
      .run(yield* self, ["cleanup", "--check", rec.path], { silent: true, env: yield* (yield* Env).vars })
      .pipe(Effect.orElseSucceed(() => undefined));
    return checked?.exitCode === 0 ? `report check: HEAD on ${name} · cleanup --check passed` : "";
  });

const staged = (root: string) =>
  Effect.gen(function* () {
    const change = yield* descChange(root, yield* policyAt(root));
    if (!change.files) {
      return "";
    }
    const check = yield* described(root, false);
    return `staged: ${changeLine(change)} · describe check ${check.ok ? "ok" : `fails: ${check.why}`}`;
  }).pipe(quiet);

const screenTail = (desk: Desk) =>
  Effect.gen(function* () {
    const screen = yield* hc(["read", desk.address]).pipe(Effect.catch((error) => Effect.succeed(error.stdout ?? "")));
    const lines = screen
      .split("\n")
      .map((line) => line.trimEnd())
      .filter((line) => !/^[─━═\s]*$/.test(line))
      .slice(-15);
    const tail = lines.map((line) => Array.from(line).slice(0, 200).join("")).join("\n");
    return Buffer.from(tail).subarray(0, 1200).toString().replace(/\n+$/, "");
  });

const deskLine = (home: string, desk?: Desk, rec?: Handoff) => {
  const parts = [desk ? deskStatus(desk) : rec?.desk ? `desk ${rec.desk} gone` : "no desk"];
  if (desk && desk.turn !== null) {
    parts.push(`turn ${desk.turn}`);
  }
  const space = desk?.space ?? rec?.space;
  if (Predicate.isNotNullish(space)) {
    parts.push(`space ${Predicate.isNotNullish(rec?.label) ? `${rec.label} (${space})` : space}`);
  }
  if (Predicate.isNotNullish(rec?.branch)) {
    parts.push(`branch ${rec.branch}`);
  }
  const path = rec?.path ?? desk?.cwd;
  if (Predicate.isNotNullish(path)) {
    parts.push(`worktree ${short(path, home)}`);
  }
  const model = desk ? desk.model : rec?.model;
  if (Predicate.isNotNullish(model)) {
    parts.push(`model ${model}`);
  }
  return parts.join(" · ");
};

// Never coerce an author into a signature: even ["desk t1"] would stringify as "desk t1".
const CommentView = Schema.Struct({
  author: nullable(Schema.String),
  text: nullable(Schema.String),
  created_at: nullable(Schema.String),
});
export const readComments = Schema.decodeUnknownEffect(Schema.Array(CommentView));
const comment = (row: typeof CommentView.Type, index: number) => ({
  index,
  text: row.text ?? "",
  author: row.author ?? "?",
  at: row.created_at ?? "?",
});
type Comment = ReturnType<typeof comment>;

const isReport = (c: typeof CommentView.Type) => !/^bercail (handoff|todo):/.test(c.text ?? "");

// Prefer the terminal's own report. A known desk can fall back only to notes
// predating actors; a headless job to any but Shep's, a builder's or a judge's.
const latest = (notes: ReadonlyArray<Comment>, address: string) => {
  const reports = notes.filter(isReport);
  if (!address) {
    return reports.findLast((c) => c.author !== "shep" && !/^(builder|judge) /.test(c.author));
  }
  return (
    reports.findLast((c) => c.author.endsWith(` ${address}`)) ??
    reports.findLast(
      (c) =>
        !/^(shep|headless|autopilot)$|^(desk|shep-bg|builder|judge|autopilot|discuss|headless) [^ ]+$/.test(c.author),
    )
  );
};

// A desk already names its checkout. Don't search other repos, read the screen
// or resolve dependencies just to show the request and this desk's last report.
export const jobDetails = (repo: string, id: string, desk: string) =>
  Effect.gen(function* () {
    const trail = isTrail(id);
    const issue = trail ? yield* ownTrail(repo, id) : yield* bdIssue(repo, id);
    if (!issue || (!trail && issue.id !== id) || typeof issue.title !== "string" || !issue.title.trim()) {
      return yield* new JobError({ message: `could not read ${id} in ${repo}` });
    }
    const request = "description" in issue ? issue.description : issue.body;
    const notes = trail
      ? yield* trailComments(repo, id)
      : yield* bd(["comments", id, "--json"], repo).pipe(Effect.flatMap(jsonOf));
    const rows = yield* readComments(notes).pipe(
      Effect.mapError(() => new JobError({ message: `could not read comments on ${id}` })),
    );
    const report = rows.findLast(
      (row) => (row.author === `desk ${desk}` || row.author === `autopilot ${desk}`) && row.text && isReport(row),
    );
    return {
      title: issue.title,
      request: typeof request === "string" ? request : null,
      url: typeof issue.url === "string" ? issue.url : null,
      report: report?.text ?? null,
      reportedAt: report?.created_at ?? null,
    };
  });

const reportText = (report: Comment | undefined, count: number, more: string, budget: number) => {
  if (!report) {
    return `no report yet (${count} comment${count === 1 ? "" : "s"}; ${more})`;
  }
  const at = report.at.replace("T", " ").replace(/:\d{2}(\.\d+)?Z$/, "");
  const heading = `latest report: comment ${report.index + 1} of ${count}, ${report.author} at ${at} (${Array.from(report.text).length} characters):`;
  const text = Array.from(report.text.replaceAll(/\n{3,}/g, "\n\n").replace(/\n+$/, ""));
  const head = Math.floor((budget * 2) / 3);
  const body =
    text.length <= budget
      ? text.join("")
      : `${text.slice(0, head).join("")}\n[… ${text.length - budget} characters cut; the whole comment: ${more}]\n${text.slice(head - budget).join("")}`;
  return `${heading}\n${body}`;
};

export const brief = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { id, repo, budget } = yield* options(args);
    const context = yield* locate(id, repo);
    const { main, rec, desk, all } = context;
    const { issue, comments, more, labels, waiting, blocked, closed, hold } = yield* readJob(context);
    const rows = yield* readComments(comments).pipe(Effect.catch(() => problem(`could not read a comment on ${id}`)));
    const notes = rows.map(comment);
    const report = latest(notes, desk?.address ?? rec?.desk ?? "");
    const screen = desk?.state === "blocked" ? yield* screenTail(desk) : "";
    const home = (yield* Paths).home;
    const priority =
      typeof issue.priority === "number"
        ? `P${issue.priority}`
        : Predicate.isNullish(issue.priority) || issue.priority === "none"
          ? ""
          : `priority ${text(issue.priority)}`;
    const status = [issue.status, issue.phase, priority, issue.issue_type, issue.url]
      .flatMap((part) => (Predicate.isNullish(part) || part === "" ? [] : [text(part)]))
      .join(" ");
    const lines = [
      `${text(issue.id)}: ${flat(text(issue.title))}`,
      `${status}${labels.length ? ` · labels ${labels.join(", ")}` : ""} · repo ${short(main, home)}`,
    ];
    if (waiting.length) {
      lines.push(`blocked: waits on ${waiting.join(", ")}`);
    } else if (blocked) {
      lines.push(`blocked: ${blocked}`);
    } else if (closed.length) {
      lines.push(`ready: ${closed.join(", ")} closed or merged`);
    }
    if (hold) {
      lines.push(holdText(hold));
    }
    lines.push(deskLine(home, desk, rec));
    const root = rec?.path ?? desk?.cwd;
    if (root && (yield* directory(root))) {
      const change = yield* staged(root);
      if (change) {
        lines.push(change);
      } else if (
        desk &&
        rec &&
        !blocked &&
        !waiting.length &&
        issue.id === desk.issue &&
        (issue.status === "open" || issue.status === "in_progress" || issue.status === "closed") &&
        (Predicate.isNullish(issue.changes) || (Array.isArray(issue.changes) && !issue.changes.length)) &&
        report?.index === notes.length - 1 &&
        report.author === `desk ${desk.address}` &&
        /\S/.test(report.text)
      ) {
        const checked = yield* reportCheck(main, rec, desk, all);
        if (checked) {
          lines.push(checked);
        }
      }
    }
    const notice = desk && deskNotice(desk, home);
    if (notice) {
      lines.push(notice);
    }
    for (const note of notes) {
      if (note.text.startsWith("bercail todo:")) {
        lines.push(flat(note.text.slice("bercail ".length)));
      }
    }
    if (desk && screen) {
      lines.push(
        `${who(desk)} is blocked; its screen ends with:`,
        ...screen.split("\n").map((line) => `  | ${line}`),
        `(the whole screen: hc read ${desk.address} --lines 60)`,
      );
    }
    lines.push(reportText(report, notes.length, more, budget));
    yield* Console.log(lines.join("\n"));
  });

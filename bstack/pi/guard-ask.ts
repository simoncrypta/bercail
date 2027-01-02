// The guard's model-free worker for an ask it handed off from Shep's session
// (docs/plans/shep-free-guard.md). No Pi and no model: no turn can rewrite what it runs.
//   bercail guard ask <ticket>   put the card up, wait for the person, run it once on Allow
//   bercail guard check          a guard card's live check: {op, facts} on stdin, {reasons} out
//   bercail guard decide         the guard's decision on a command as Shep: {command, cwd} on stdin
//   bercail guard land-sweep     what bercail land sweep runs
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  argvText,
  blobSha256,
  changedFacts,
  cleanEnv,
  decideLive,
  factsDir,
  graphiteInput,
  guardAsks,
  guardDefault,
  guardOperation,
  landSweep,
  markStart,
  onDisk,
  opTarget,
  opWhat,
  originTip,
  pinOperation,
  policyFromJson,
  readOut,
  runOf,
  stateDir,
  ticketId,
  urlText,
  type GuardDefault,
  type GuardFacts,
  type GuardInput,
  type GuardOp,
  type GuardTicket,
  Unchecked,
  withoutCard,
} from "./extensions/guard.ts";

const bin = () => process.env.BERCAIL_BIN || "bercail";
const poll = () => Number(process.env.BERCAIL_GUARD_ASK_POLL_MS) || 3000;
const runLimit = 3600 * 1000;
// The longest a card that defaults may go unwatched before its deadline, or wait after it:
// many polls. And the time a card must have left when it goes up to default (the
// ledger's GUARD_WINDOW).
const watchGap = 5 * 60 * 1000;
const guardWindow = 50 * 60 * 1000;
type Outcome = "ran" | "unknown" | "denied" | "expired" | "withdrawn" | "changed" | "refused" | "failed";

// bercail shep question OP, its JSON input on stdin: the ledger's only door.
function question(args: string[], input?: unknown): any {
  const out = execFileSync(bin(), ["shep", "question", ...args], {
    input: input === undefined ? "" : JSON.stringify(input),
    encoding: "utf8",
    timeout: 60000,
    stdio: ["pipe", "pipe", "pipe"],
  });
  return JSON.parse(out);
}

// The one guard event, written whole into Shep's inbox as bercail land writes its own.
// defaulted: nobody answered, and the card's default to Allow was recorded at its deadline.
function report(
  ticket: GuardTicket,
  outcome: Outcome,
  extra: { exit?: number; why?: string; log?: string; defaulted?: true } = {},
) {
  // A failure keeps its whole reason in the log; the event says its first line.
  if (outcome === "failed") {
    const why = extra.why?.trim() || "it gave no reason";
    const log = join(guardAsks(), `${ticket.id}.log`);
    writeFileSync(log, `${why}\n`, { mode: 0o600, flag: "a" });
    extra = { ...extra, why: why.split("\n")[0], log };
  }
  const inbox = join(stateDir(), "shep", "inbox");
  mkdirSync(inbox, { recursive: true, mode: 0o700 });
  const event = {
    source: "bercail",
    schema: "bercail.guard_ask/v1",
    kind: "guard",
    sink: "shep",
    at: new Date().toISOString(),
    event_id: `guard:${ticket.id}`,
    terminal: `guard-ask-${ticket.id}`,
    operation: ticket.op.kind,
    target: opTarget(ticket.facts),
    outcome,
    ...extra,
  };
  const file = join(inbox, `guard-${ticket.id}.json`);
  // An untracked worker can still see the same Deny or Close after delivered/ was pruned.
  const receipt = join(guardAsks(), `${ticket.id}.outcome`);
  try {
    writeFileSync(receipt, `${JSON.stringify(event)}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
    throw error;
  }
  linkSync(receipt, file);
  console.log(`${outcome}${extra.why ? `: ${extra.why}` : ""}`);
}

// HH:MM of an ISO time on this machine's clock, as the panel shows it.
function clock(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// What happens when nobody answers by the deadline, for the card and the notice.
const atDeadline = (ticket: GuardTicket, cls: GuardDefault) =>
  cls.defaults
    ? `It defaults to Allow at ${clock(ticket.expires)}: nobody answering by then counts as an Allow, because ${cls.why}, if that still holds then.`
    : `It waits for you because ${cls.why}.`;

// Where a trail's change merges, and with what: Entire takes the trails beneath it in its stack too.
const into = (f: Extract<GuardFacts, { kind: "trail merge" }>) =>
  !f.stack
    ? `with any trails beneath it in its stack, into ${f.base} or the stack's base (entire trail stack could not read it, so this card cannot name them or where they land)`
    : f.stack.beneath.length
      ? `with the trails beneath it in its stack, bottom first ${f.stack.beneath.join(", ")}, all into ${f.stack.base}`
      : `into ${f.base}`;

// What the card says: the operation and every fact it is pinned to, and its deadline. A desk
// answer's starts with the desk's prompt, what the person is asked to say Yes to.
function briefParts(f: GuardFacts) {
  const facts =
    f.kind === "command"
      ? `${argvText(f.argv)} in ${f.dir}, as these ${f.argv.length} words with no shell`
      : f.kind === "cleanup" && "gone" in f
        ? `bercail cleanup --gone ${f.path}, the gone checkout a handoff of ${f.repo} names (branch ${f.branch ?? "none"}): it records it as retired and removes nothing but an empty folder left there`
        : f.kind === "cleanup"
          ? `bercail cleanup of ${f.worktree} (branch ${f.branch ?? "detached"}, HEAD ${f.head}${f.closedJob ? `, its job ${f.closedJob} closed` : ""})`
          : f.kind === "trail merge"
            ? `${f.job ? `bercail job merge ${f.job} --change` : "entire trail merge"} ${f.change} in ${f.checkout}: trail ${f.trailId}, head ${f.head}, ${into(f)}`
            : f.deletes
              ? `git push from ${f.dir} (git dir ${f.gitDir}) to ${urlText(f.url)} that deletes ${f.deletes.map((d) => `${d.ref} (at ${d.old})`).join(", ")}: each delete fails if its ref there is no longer that commit. Right before the run the worker checks each commit is on the remote's default branch; the lease guards the refs, not that branch, so a rewind of it in between is not seen`
              : f.lease
                ? `git push --force-with-lease from ${f.dir} (git dir ${f.gitDir}) to ${urlText(f.url)}: ${f.lease.ref} goes from the old head ${f.lease.old} to the new head ${f.refspecs[0].split(":")[0]}, and the push fails if the branch there is no longer the old head`
                : `git push from ${f.dir} (git dir ${f.gitDir}) to ${urlText(f.url)}: ${f.refspecs.join(", ")}`;
  const diff =
    f.kind === "command" && "diff" in f
      ? `It changes config.toml so:\n${f.diff}\n`
      : f.kind === "command" && "trust" in f
        ? `It trusts this policy file:\n${f.trust}\n`
        : f.kind === "command" && "tag" in f
          ? `${f.tag}\n`
          : f.kind === "command" && "sweep" in f
            ? `It deletes the land CI refs on ${f.sweep} whose commit, or the same change, the default branch there has, each leased at that commit, as it finds them when it runs. bercail land sweep --dry-run ${f.dir} lists them.\n`
            : f.kind === "command" && "space" in f
              ? `It closes ${f.space}, where no terminal is working or blocked.\n`
              : f.kind === "trail merge" && f.policyTrust
                ? `It changes the repo's .bercail/policy.toml: once the merge ran and ${f.base} on origin holds it, your Allow fast-forwards ${f.checkout} there and trusts that file, sha256 ${f.policyTrust.sha256}, as bercail policy trust would. Its diff against ${f.base} on origin:\n${f.policyTrust.diff}\n`
                : "";
  const desk = f.kind === "command" && "answer" in f ? `${f.answer}\n` : "";
  return { desk, facts, diff };
}

export function brief(ticket: GuardTicket, cls: GuardDefault): string {
  const { desk, facts, diff } = briefParts(ticket.facts);
  return `${desk}Shep ran: ${ticket.command}. On Allow, its worker guard-ask-${ticket.id} runs ${facts}, once, and only if none of that has changed. ${diff}${atDeadline(ticket, cls)}`;
}

// Home can omit repeated pins, not the command, warnings or extra effects. The same
// parser as the run rejects hidden characters and a command that no longer matches.
function display(ticket: GuardTicket, cls: GuardDefault) {
  const { command, cwd, facts: f } = ticket;
  const op = guardOperation(command, cwd, process.env.HOME);
  if (typeof op === "string" || op.kind !== f.kind || JSON.stringify(op) !== JSON.stringify(ticket.op)) return;
  let title, allow;
  const details = [];
  if (f.kind === "cleanup" && "gone" in f) {
    title = `Retire ${basename(f.path)}`;
    allow = `Records ${f.path} as retired with nothing lost, once if unchanged. Removes only an empty folder left there. The next dispatch can start a new desk.`;
  } else if (f.kind === "cleanup") {
    title = `Clean up ${basename(f.worktree)}`;
    const target = command.endsWith(` ${f.worktree}`) ? "the checkout" : f.worktree;
    allow = `Once if unchanged, archives .bercail/, ends the desk and its processes, removes ${target} and closes its space.`;
    if (f.branch) allow += " May delete the local branch only if its work is on trunk.";
  } else if (f.kind === "push" && op.kind === "push" && !f.lease && !f.deletes) {
    title = "Push changes";
    const shown = f.refspecs.every((spec) => op.refspecs.includes(spec));
    allow = `Pushes ${shown ? "the listed refs" : f.refspecs.join(", ")} to ${urlText(f.url)}, once if unchanged.`;
  } else {
    const { desk, facts, diff } = briefParts(f);
    title = f.kind === "trail merge" ? `Merge ${f.change}` : "Run command";
    if (f.kind === "push") title = f.deletes ? "Delete remote refs" : "Replace remote branch";
    allow = `Runs ${facts}, once, only if unchanged.`;
    details.push(ticket.reason, desk + diff);
  }
  if (!cls.defaults) details.push(atDeadline(ticket, cls));
  // A landed CI ref may default even on a public repo. Cleanup already says what makes it local.
  else if (f.kind !== "cleanup") details.push(`Allow can be automatic because ${cls.why}.`);
  const detail = details.filter(Boolean).join("\n");
  if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(title + allow + detail.replace(/[\n\t]/g, ""))) return;
  return { command, title, allow, deny: "The worker does not run it.", ...(detail ? { detail } : {}) };
}

// The facts the operation pins to now, and what changed, or why it no longer pins. A read
// of the remote or of a job's issue that fails is tried again, a poll apart; still failing,
// it is unchecked: the worker could not tell, which is no change. shown: what entire showed
// that gave no pin.
async function changed(
  op: GuardOp,
  was: GuardFacts,
  tries = 3,
): Promise<{ moved: string[]; unchecked?: string; shown?: string }> {
  for (let tried = 1; ; tried++) {
    try {
      return { moved: changedFacts(was, await pinOperation(op)) };
    } catch (error) {
      const { shown } = error as { shown?: string };
      const kept = shown === undefined ? {} : { shown };
      if (!(error instanceof Unchecked)) return { moved: [`no longer pins: ${(error as Error).message}`], ...kept };
      if (tried >= tries) return { moved: [], unchecked: `could not check ${error.message}`, ...kept };
      await sleep(poll());
    }
  }
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

// The guard's decision on Shep's command now, as role shep with the person asked out of
// band, and its lookups made with the same reads the guard's are.
async function decideNow(ticket: Pick<GuardTicket, "command" | "cwd">) {
  const home = process.env.HOME;
  const config =
    process.env.BERCAIL_CONFIG ||
    join(process.env.XDG_CONFIG_HOME || join(home ?? "", ".config"), "bercail/config.toml");
  const input: GuardInput = {
    role: "shep",
    hasUI: true,
    cwd: ticket.cwd,
    home,
    protectedFiles: [
      join(home ?? "", ".config/bercail/config.toml"),
      join(stateDir(), "policy-trust.json"),
      join(stateDir(), "shep/questions.json"),
      join(stateDir(), "shep/questions.lock"),
      config,
    ],
    protectedDirs: [join(stateDir(), "shep"), guardAsks()],
    todoFiles: [join(config, "..", "todo.json")],
    ...graphiteInput(),
    readOnlyWrites: { tmp: ["/tmp"], root: ticket.cwd, exists: onDisk },
  };
  return decideLive("bash", ticket.command, input, undefined, {
    branch: (dir) => readOut("git", ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"], dir).catch(() => ""),
    policy: async (dir) =>
      policyFromJson(
        await readOut(bin(), ["policy", "show", "--json", dir], dir)
          .then((out) => JSON.parse(out))
          .catch(() => undefined),
      ),
    entireHelp: async (key) => {
      const out = await readOut("entire", ["agent-help", ...(key ? [key] : []), "--json"], ticket.cwd).catch(
        () => "{}",
      );
      const subs = (JSON.parse(out) as { subcommands?: { name?: unknown; audience?: unknown }[] }).subcommands ?? [];
      return subs
        .filter((sub) => sub.audience === "read-only" && typeof sub.name === "string")
        .map((s) => s.name as string);
    },
    // The worker does not read hc: a terminal the command types into counts as the picker's.
    terminal: async () => "picker" as const,
  });
}

// The pinned argv, once: its own process group, stdin closed, output to the log, an hour at most.
function run(ticket: GuardTicket, log: string): Promise<{ exit?: number }> {
  const { argv, cwd } = runOf(ticket.facts);
  const fd = openSync(log, "a", 0o600);
  return new Promise((done) => {
    const child = spawn(argv[0], argv.slice(1), { cwd, env: cleanEnv(), stdio: ["ignore", fd, fd], detached: true });
    // A worker told to stop ends the group first, so nothing runs on unwatched.
    const end = () => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {}
    };
    const limit = setTimeout(end, runLimit);
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, end);
    child.on("error", (error) => {
      clearTimeout(limit);
      writeFileSync(fd, `${error.message}\n`);
      done({ exit: 127 });
    });
    child.on("exit", (code) => {
      clearTimeout(limit);
      closeSync(fd);
      done(code === null ? {} : { exit: code });
    });
  });
}

const fingerprint = (ticket: GuardTicket) => createHash("sha256").update(JSON.stringify(ticket)).digest("hex");

async function ask(id: string, token?: string) {
  if (!ticketId.test(id)) throw new Error(`${id} is not a guard ticket`);
  const ticket = JSON.parse(readFileSync(join(guardAsks(), `${id}.json`), "utf8")) as GuardTicket;
  if (ticket.id !== id) throw new Error(`ticket ${id} names another id`);
  const retry = onDisk(join(guardAsks(), `${id}.state`));
  // The guard gave up on this start: no card.
  if (markStart(id, "started") !== "started") return console.log("void: the guard refused it before this started");
  const find = () => question(["json"]).questions.find((q: any) => q.guard?.ticket === id);
  const card = token ? question(["get", token]) : retry && find();
  if (card) {
    if (card.guard?.ticket !== id || card.guard.sha256 !== fingerprint(ticket)) return;
    if (card.guardClaim) return console.log(`not run: its Allow was already claimed at ${card.guardClaim.at}`);
    if (card.guardLost) return console.log(`not run: Shep's sweep found its worker gone at ${card.guardLost.at}`);
    if (card.status !== "pending" || card.guard.expires !== null) return;
  }
  let phase = "creating";
  try {
    await handle(ticket, card, (next) => (phase = next));
  } catch (error) {
    // Before a claim another worker could still run it. Retry a failed restart on
    // the next sweep; on a failed create, withdraw even if only the reply was lost.
    if (phase === "watching") throw error;
    if (phase === "creating") {
      const own = find();
      if (own && own.status !== "pending") return;
      if (own)
        question(["withdraw"], {
          requestId: `guard-${id}-failed`,
          token: `${own.id}@${own.revision}`,
          reason: "its worker stopped",
        });
    }
    report(ticket, "failed", { why: (error as { stderr?: string }).stderr?.trim() || String(error) });
  }
}

type Phase = (next: "watching" | "claimed") => void;
async function handle(ticket: GuardTicket, existing: any, phase: Phase) {
  const id = ticket.id;
  const worker = `guard-ask-${id}`;
  // What entire showed that gave no pin goes in the ticket's log, which its event names.
  const keep = (shown?: string) => {
    if (shown === undefined) return {};
    const log = join(guardAsks(), `${id}.log`);
    writeFileSync(log, `entire trail show gave this, which did not pin:\n${shown}\n`, { mode: 0o600, flag: "a" });
    return { log };
  };
  if (existing) return watch(ticket, existing, keep, phase);
  // Whether nobody answering counts as an Allow: read before the card goes up, so the card
  // says it. A card going up with less than most of its hour left waits for the person.
  const read = await guardDefault(ticket.facts);
  const cls: GuardDefault =
    Date.parse(ticket.expires) - Date.now() < guardWindow
      ? { defaults: false, why: "its card went up with less than most of its hour left" }
      : read;
  const card = question(["guard-create"], {
    requestId: `guard-${id}`,
    prompt: ticket.reason,
    brief: brief(ticket, cls),
    origin: { event: `guard:${id}`, session: ticket.shep.session || "unknown", entry: null },
    // The card binds to the repo whose policy speaks for it.
    dir: factsDir(ticket.facts),
    guard: {
      ticket: id,
      worker,
      sha256: fingerprint(ticket),
      display: display(ticket, cls),
      op: ticket.op,
      facts: ticket.facts,
      expires: cls.defaults ? ticket.expires : null,
      ...(cls.defaults ? { defaults: { why: cls.why } } : {}),
    },
  });
  // The panel often starts hidden: a desktop notice says a card is up. Not awaited.
  try {
    const when = card.guard.defaults ? `It defaults to Allow at ${clock(ticket.expires)}.` : "It waits for you.";
    spawn("notify-send", ["Bercail", `Decisions: allow ${opWhat(ticket.facts)}? ${when}`], {
      stdio: "ignore",
      detached: true,
    })
      .on("error", () => {})
      .unref();
  } catch {}
  return watch(ticket, card, keep, phase);
}

async function watch(ticket: GuardTicket, card: any, keep: (shown?: string) => object, phase: Phase) {
  phase("watching");
  const id = ticket.id;
  const said: string | undefined = card.guard.defaults?.why;
  const token = `${card.id}@${card.revision}`;
  const withdraw = (reason: string) => {
    try {
      question(["withdraw"], { requestId: `guard-${id}-withdraw`, token, reason });
      return true;
    } catch {
      return false;
    }
  };
  // When the worker last saw the card pending before its deadline. A default needs it seen
  // in the last minutes before its deadline and acted on in the first minutes after:
  // a machine that slept through it gave the person no hour, or acts on a stale reading.
  let seenAt = 0;
  const watched = (now: number) =>
    Date.parse(ticket.expires) - seenAt <= watchGap && now - Date.parse(ticket.expires) <= watchGap;
  for (;;) {
    const q = question(["get", token]);
    const now = Date.now();
    // Shep's sweep took the card from a worker hc no longer knew of, and told Shep itself.
    if (q.status === "withdrawn" && q.withdrawal?.requestId === `guard-${id}-orphan`)
      return console.log("not run: Shep's sweep withdrew its card, its worker gone");
    if (q.status === "withdrawn") return report(ticket, "withdrawn", { why: q.withdrawal?.reason });
    if (q.status === "answered") {
      if (q.answer.choice !== "Allow") return report(ticket, "denied");
      break;
    }
    if (q.status !== "pending") return report(ticket, "failed", { why: `its card is ${q.status}` });
    const due = q.guard.defaults && Date.parse(ticket.expires) <= now;
    const reading = due && watched(now) ? await guardDefault(ticket.facts) : undefined;
    const { moved, shown, unchecked } = await changed(ticket.op, ticket.facts);
    if (moved.length) {
      if (withdraw(`changed since it was asked: ${moved.join(", ")}`))
        return report(ticket, "changed", { why: moved.join(", "), ...keep(shown) });
      continue;
    }
    if (due) {
      // Only the ledger can retire the default: a pick or Close may have won during the reads.
      let why = "its card was not watched through its deadline (the machine slept, or the worker was late)";
      if (reading && watched(Date.now())) {
        if (!unchecked && reading.defaults && reading.why === said) {
          const took = question(["guard-default", token, id], { why: reading.why });
          if (took.accepted) break;
          if (took.question.status !== "pending") continue;
          why = took.reason;
        } else why = unchecked ?? `the default could not be confirmed: ${reading.why}`;
      }
      question(["guard-wait", token, id], { brief: brief(ticket, { defaults: false, why }) });
      continue;
    }
    seenAt = now;
    await sleep(poll());
  }
  // Once claimed, never run again: a second worker, or a restart, stops here.
  const claim = question(["guard-claim", token, id]);
  if (!claim.accepted) return console.log(`not run: ${claim.reason}`);
  phase("claimed");
  // What the claim took, the person's Allow or the card's default, decides the checks and the event.
  const defaulted: { defaulted?: true } =
    claim.question.answer.source === "guard default at expiry" ? { defaulted: true } : {};
  // What the card showed is what runs: a ticket rewritten since then runs nothing.
  if (JSON.stringify(JSON.parse(readFileSync(join(guardAsks(), `${id}.json`), "utf8"))) !== JSON.stringify(ticket))
    return report(ticket, "changed", { why: "its ticket changed since the card went up", ...defaulted });
  const { decision } = await decideNow(ticket);
  if (decision.action === "block") return report(ticket, "refused", { why: decision.reason, ...defaulted });
  const again = guardOperation(ticket.command, ticket.cwd, process.env.HOME);
  if (typeof again === "string" || JSON.stringify(again) !== JSON.stringify(ticket.op))
    return report(ticket, "changed", { why: "the command no longer reads as the same operation", ...defaulted });
  const { moved, unchecked, shown } = await changed(ticket.op, ticket.facts);
  if (moved.length) return report(ticket, "changed", { why: moved.join(", "), ...keep(shown), ...defaulted });
  if (unchecked)
    return report(ticket, "failed", { why: `${unchecked}, so it ran nothing`, ...keep(shown), ...defaulted });
  // A default runs only while it still reads as the card said, right before the run, and
  // soon after its deadline.
  if (defaulted.defaulted) {
    const reading = await guardDefault(ticket.facts);
    if (!reading.defaults || reading.why !== said)
      return report(ticket, "expired", {
        why: `nobody answered, and right before the run ${reading.why}`,
        ...defaulted,
      });
    if (Date.now() - Date.parse(ticket.expires) > 2 * watchGap)
      return report(ticket, "expired", {
        why: "nobody answered, and it came too long after its deadline",
        ...defaulted,
      });
  }
  const log = join(guardAsks(), `${id}.log`);
  const ran = await run(ticket, log);
  const f = ticket.facts;
  if (ran.exit === undefined) report(ticket, "unknown", { why: "killed before it finished", log, ...defaulted });
  else if (f.kind === "trail merge" && f.policyTrust && ran.exit === 0 && !defaulted.defaulted)
    report(ticket, "ran", { exit: ran.exit, log, why: await trustMerged(f, f.policyTrust.sha256, log) });
  else report(ticket, "ran", { exit: ran.exit, log, ...defaulted });
}

// After a trail merge the person allowed that changes the policy file, and that exited 0:
// once the trunk on origin holds exactly the file its card showed, fast-forward the main
// checkout to it and trust that file, as a land card's pick does (src/landCard.ts). The worker
// does not know the landed commit, so bercail policy trust-pinned trusts the file only
// while the checkout's copy is that sha256. What it did, for the event.
async function trustMerged(f: Extract<GuardFacts, { kind: "trail merge" }>, want: string, log: string) {
  const trunk = f.base;
  const ref = `refs/heads/${trunk}`;
  const not = (why: string) =>
    `did not trust .bercail/policy.toml sha256 ${want.slice(0, 12)}: ${why}; once ${f.checkout} holds it, the person runs bercail policy trust ${f.checkout}`;
  const git = (...args: string[]) =>
    readOut("git", ["-C", f.checkout, "--no-replace-objects", ...args], f.checkout, { GIT_GRAFT_FILE: "/dev/null" });
  try {
    const tip = await originTip(f.checkout, trunk);
    if (!tip) return not(`origin has no ${trunk}`);
    const got = await blobSha256(f.checkout, `${tip}:.bercail/policy.toml`);
    if (got !== want) return not(`${trunk} on origin at ${tip.slice(0, 12)} has sha256 ${got.slice(0, 12)}`);
    if ((await git("symbolic-ref", "--quiet", "HEAD").catch(() => "")) !== ref)
      return not(`${f.checkout} is not on ${trunk}, so it was not fast-forwarded`);
    if (await git("status", "--porcelain", "--untracked-files=no"))
      return not(`${f.checkout} has changes, so it was not fast-forwarded`);
    if (
      !(await git("merge-base", "--is-ancestor", "HEAD", tip).then(
        () => true,
        () => false,
      ))
    )
      return not(`${f.checkout} has commits ${trunk} on origin does not, so it was not fast-forwarded`);
    // An ignored file in the way, such as a local policy.toml, stops the merge instead of being overwritten.
    await git("merge", "--ff-only", "--no-overwrite-ignore", "-q", tip);
  } catch (error) {
    writeFileSync(log, `${(error as Error).message}\n`, { flag: "a" });
    return not("git failed (the log says why)");
  }
  const fd = openSync(log, "a", 0o600);
  try {
    execFileSync(bin(), ["policy", "trust-pinned", want, f.checkout, f.checkout], {
      cwd: f.checkout,
      env: cleanEnv(),
      stdio: ["ignore", fd, fd],
      timeout: 60000,
    });
  } catch {
    return not("bercail policy trust-pinned refused it (the log says why)");
  } finally {
    closeSync(fd);
  }
  return `trusted ${f.checkout}/.bercail/policy.toml, sha256 ${want.slice(0, 12)}, as its card said`;
}

// A guard card's live check: what changed since its facts were pinned.
async function check() {
  const { op, facts } = JSON.parse(readFileSync(0, "utf8"));
  if (!["cleanup", "trail merge", "push", "command"].includes(op?.kind) || op.kind !== facts?.kind)
    throw new Error("check reads {op, facts} of one guard operation on stdin");
  // One try: the board and the panel wait on it. Could not check is unavailable, not stale.
  const { moved, unchecked } = await changed(op, facts, 1);
  if (unchecked) throw new Error(unchecked);
  console.log(JSON.stringify({ reasons: moved }));
}

// What the guard decides on a command Shep would run, the operation and facts it pins to,
// and whether the repo's shep_may_run lets it run with no card: the land worker's veto
// before each effect (src/landCard.ts), and job merge's on its cleanup. It reads; it runs nothing.
async function decide() {
  const { command, cwd } = JSON.parse(readFileSync(0, "utf8"));
  if (typeof command !== "string" || typeof cwd !== "string" || !command || !cwd)
    throw new Error("decide reads {command, cwd} on stdin");
  const { decision } = await decideNow({ command, cwd });
  const op = guardOperation(command, cwd, process.env.HOME);
  let facts: GuardFacts | null = null;
  let why: string | null = typeof op === "string" ? op : null;
  if (typeof op !== "string")
    try {
      facts = await pinOperation(op);
    } catch (error) {
      why = (error as Error).message;
    }
  console.log(
    JSON.stringify({
      action: decision.action,
      reason: "reason" in decision ? (decision.reason ?? null) : null,
      op: typeof op === "string" ? null : op,
      facts,
      why,
      withoutCard: facts ? await withoutCard(facts) : null,
    }),
  );
}

// bercail land sweep [--dry-run] <checkout>: what it deletes, or would, and why each other land ref stays.
async function sweep(args: string[]) {
  const [checkout = "", ...more] = args.filter((arg) => arg !== "--dry-run");
  if (!checkout || checkout.startsWith("-") || more.length || args.length > 2) {
    console.error("bercail land: usage: bercail land sweep [--dry-run] <checkout>");
    process.exitCode = 2;
    return;
  }
  if (process.env.BERCAIL_ROLE !== "shep") throw new Error("a land ref sweep is Shep's (BERCAIL_ROLE=shep)");
  const { deletes, kept, argv, cwd } = await landSweep(resolve(checkout));
  for (const { ref, why } of kept) console.log(`kept ${ref}: ${why}`);
  if (args.length === 2) {
    for (const { ref } of deletes) console.log(`would delete ${ref}`);
    return console.log(`would delete ${deletes.length}, keep ${kept.length}`);
  }
  // git names each ref it deletes, and one its lease refuses; the rest still go.
  if (deletes.length && spawnSync(argv[0], argv.slice(1), { cwd, env: cleanEnv(), stdio: "inherit" }).status !== 0)
    throw new Error("git push did not delete every ref it was given (see above); run the sweep again");
  console.log(`deleted ${deletes.length}, kept ${kept.length}`);
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === "ask" && (args.length === 1 || args.length === 2)) return ask(args[0], args[1]);
  if (cmd === "check" && !args.length) return check();
  if (cmd === "decide" && !args.length) return decide();
  if (cmd === "land-sweep") return sweep(args);
  throw new Error("usage: bercail guard ask <ticket> | bercail guard check | bercail guard decide");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`bercail guard: ${(error as Error).message}`);
    process.exitCode = 1;
  });
}

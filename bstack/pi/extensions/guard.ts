// bercail's Pi guard. The decision functions are pure; the default export wires
// tool_call and tool_result, the repo's git policy (bercail policy show), the
// approval log, and the log of warnings and refusals.
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  accessSync,
  constants as fsConstants,
  appendFileSync,
  closeSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** The part of a repo's effective policy (lib/policy.sh) the guard enforces. */
export type Policy = {
  push: "ask" | "branch" | "main";
  agentMayRelease: boolean;
  /** Entire may capture sessions here through repo or global settings. */
  entire: boolean;
  /** production_scripts, as absolute paths in this checkout: the guard asks before one runs. */
  production: string[];
  /** bercail policy show failed here: the guard knows no production_scripts it may be missing. */
  unread?: true;
  /** For the log: the main checkout, and where each value came from. */
  repo: string;
  from: Record<string, string>;
};

/** A repo's desk secret (lib/desk-secret.sh): its token file, and the worktree the agent works in. */
export type DeskSecret = { file: string; root: string };

export const defaultPolicy: Policy = {
  push: "ask",
  agentMayRelease: false,
  entire: false,
  production: [],
  repo: "",
  from: {},
};

export type GuardInput = {
  role: string;
  hasUI: boolean;
  /** undefined: after a cd the guard could not follow, or when the shell may be in more than one dir. */
  cwd: string | undefined;
  /** Within one command: each dir the shell may be in, as after A && cd X; undefined: one it lost. */
  cwds?: (string | undefined)[];
  /** For the rest of the command the guard cannot vouch for cwds: they outgrew its count, or
   *  a function was defined, whose body may cd anywhere. Unlike a dir it lost, a relative
   *  write is declined for a read-only role; the known dirs are still checked. */
  cwdsCapped?: boolean;
  /** cwds outgrew the guard's count, which dropped the known ones: a relative write is
   *  refused for every role, for the rest of the command. */
  cwdsOverflowed?: boolean;
  /** Current branch per git dir. Missing: not looked up. "": lookup failed. */
  branches?: Record<string, string>;
  /** Effective policy per git dir. Missing: not looked up. */
  policies?: Record<string, Policy>;
  /** Graphite alias names from its config file. Missing: unknown; []: no aliases. */
  graphiteAliases?: readonly string[];
  /** What each Graphite alias runs, as its config file said before the command. Missing: unknown. */
  graphiteAliasRuns?: ReadonlyMap<string, readonly string[]>;
  /** Files that decide what the guard lets through: the person edits them. */
  protectedFiles?: string[];
  /** Folders whose every file is protected, such as Shep's state. */
  protectedDirs?: string[];
  /** Todo targets and routes: only bercail todo target and route write them. */
  todoFiles?: string[];
  home?: string;
  /** Within one command: a GIT_* variable now points git somewhere the guard cannot place. */
  gitEnv?: boolean;
  /** Within one command: a GIT_CONFIG* variable now points git at other config. */
  gitConfigEnv?: boolean;
  /** Within one command: the agent gave this program a beads migration variable. */
  bdMigrate?: boolean;
  /** Within one command: it runs in bercail sandbox, where a read-only role proves things on
   *  throwaway repos, so it may commit, change the tree and write files there. */
  boxed?: true;
  /** What entire agent-help lists as read-only: top-level names under "", subcommands under their command. */
  entireHelp?: Record<string, readonly string[]>;
  /** Within one command: an earlier part may have switched the branch. */
  branchMoved?: boolean;
  /** The repo has a desk secret: the guard keeps its file, the token and the vault out of sight. */
  deskSecret?: DeskSecret;
  /** User-level token: file protections only. A shell never gets this account. */
  searchFiles?: string[];
  /** The call's own input, for a tool other than bash: a web or MCP call's URL, query and payload. */
  toolArgs?: unknown;
  /** Within one command: this text runs in a $( ), so what it prints is captured, not shown. */
  captured?: boolean;
  /** Where a read-only role's write tool may write: the temp dirs, and new files under ROOT/.bercail/. */
  readOnlyWrites?: { tmp: string[]; root: string; exists: (path: string) => boolean };
  /** Per hc terminal a command types into: "own" for this agent's own (itself, a child it
   *  started, or, for a bstack sibling, its lead), "picker" for one that runs the person's
   *  terminal picker or whose program hc could not say, else "other". Missing: not looked up. */
  terminals?: Record<string, TerminalKind>;
  /** The command may select a different core from the one that supplied terminals. */
  hcEnv?: boolean;
  /** The guard's own HC_TERMINAL_ID, not one set in the command. */
  selfTerminal?: string;
  /** A remote hc machine or a separate systemd root. Paths there cannot name a local checkout. */
  machine?: string;
  /** This command came through a runner from words with a substitution, whose output may
   *  change an argument the guard reads. */
  subbed?: true;
  /** A runner or sh -c may have received words the guard missed from a substitution
   *  or inexact word, so a git push in it asks (bercail-9bfs). */
  unreadPush?: true;
  /** xargs or env -S may add arguments to a push, even through a runner or sh -c. */
  wrapperArgs?: true;
  /** Unlike env -S, xargs can append words the guard never sees. */
  xargs?: true;
  /** The agent's own TMPDIR, when it is not /tmp: a write under a literal /tmp then warns. */
  tmpdir?: string;
  /** The whole command is this one plain command: no other part, substitution or quoting. */
  sole?: boolean;
  /** Why a leased push cannot run as a standalone command. */
  pipeOrRedirect?: boolean;
  /** Within one command: these words are what an interpreter (node, bash, python) was given,
   *  so the first is a file, whatever its name. */
  startedFile?: boolean;
  /** Within one command: a runner moved to a folder the guard cannot place (npm -w, pnpm --filter). */
  runnerLost?: boolean;
  /** The program may get other words or settings than the guard reads: a $( ), a backtick
   *  or a wrapper adds words, an empty word is dropped, an inexact word (segmentsOf) may
   *  differ, an assignment or export may change what runs, and a runner other than a bare
   *  npx, or a sh -c or eval, may change them. What such a command holds inherits it. */
  hiddenArgs?: boolean;
  /** The only tool call its assistant message made, so no other call of the session runs beside it. */
  alone?: boolean;
  /** Other tool calls share its assistant message: Pi checks them all before it runs any. */
  beside?: boolean;
  /** Filled in as the guard reads the command: each git step in it that changes HEAD, the
   *  index or refs (changesRepo), as git <subcommand>. */
  gitSteps?: string[];
  /** A desk's worktree and the branch its handoff record names, when that is not the trunk.
   * mapped: git config may send a refspec with no :dst to another branch. */
  deskBranch?: { path: string; branch: string; mapped: boolean };
  /** A plain lightweight tag in a scratch repo with no remotes: the checked call and where its refs live. */
  scratchTag?: { dir: string; args: string; common: string };
  /** A plain git push's folder and remote, read before it runs, when the one URL git would
   *  push to is a repo in bercail's scratch root (scratchAt): url, its git dir's real path. */
  scratchPush?: { dir: string; remote: string; url: string };
};

/** A git push a Decisions answer may approve: commit hashes to full refs, from dir. */
export type PushRequest = { dir: string; remote: string; refspecs: string[] };

/** What an asked command may do that a desk's job may not cover (bercail-2zui). unknown:
 *  the guard cannot read what it does, so it may write, spend or publish. */
export type Reach = "publish" | "spend" | "setup" | "delete" | "unknown";

// warnings: lines the command runs with, shown in its result and logged. push: an ask
// that the person's Decisions answer may approve instead (approvable). may: what it may
// do, for a desk's prompt.
export type GuardDecision =
  | { action: "allow"; approved?: string[]; warnings?: string[] }
  | { action: "block"; reason: string }
  | { action: "ask"; reason: string; warnings?: string[]; push?: PushRequest; may?: Reach[] }
  | { action: "need-branch"; dir: string }
  | { action: "need-policy"; dir: string }
  | { action: "need-entire-help"; command: string }
  | { action: "need-terminal"; target: string };

export type TerminalKind = "own" | "other" | "picker" | "web";

const force = "Force-push is blocked. Push without --force, or ask the person.";
const autopilotForce =
  "Force-push is blocked: autopilot does not publish a rewritten branch, the person does. Stop and report the branch, the PR head you fetched before the restack, the new head, and the checks you ran (the autopilot skill's section 4).";
const leaseShape =
  "Force-push is blocked. Shep's force pushes go to a guard card in three shapes only, with full hashes and no other flag: a desk's restack, git -C <worktree> push --force-with-lease=refs/heads/<branch>:<old head> <remote> <new head>:refs/heads/<branch>; a delete of landed CI refs, git -C <checkout> push --force-with-lease=refs/heads/bercail-land/<ref>:<its commit>... <remote> :refs/heads/bercail-land/<ref>..., one lease per ref, in the same order; and a delete of one leftover branch whose commit the remote's trunk holds, git -C <checkout> push --force-with-lease=refs/heads/<branch>:<its commit> <remote> :refs/heads/<branch>.";
const forceFor = (input: GuardInput) =>
  block(input.role === "autopilot" ? autopilotForce : input.role === "shep" ? leaseShape : force);
const plusRef = "A refspec starting with + is a force-push. Push the branch without +.";
const staleTrunk =
  "gt --ignore-out-of-sync-trunk is blocked: it skips Graphite's check that local trunk matches origin, so pull requests can go up on a stale base. Run gt sync (or fast-forward main to origin) first, then submit without the flag.";
const leaseToMain = "A force push to main or master is blocked, lease or not.";
const leaseAsk = ({ remote, spec, lease }: Restack) =>
  `Allow this force-with-lease push to ${remote}: ${spec.split(":")[0]} as ${lease.ref}, replacing ${lease.old}? It fails if ${lease.ref} there is no longer ${lease.old}. No keeps it local for the person.`;
const landDeleteAsk = ({ remote, deletes }: LandDeletes) =>
  `Allow this delete on ${remote} of ${deletes.map((d) => `${d.ref} at ${d.old}`).join(", ")}? Each fails if its ref there is no longer that commit. No keeps them for the person.`;
const landSweepAsk =
  "Sweep the land CI refs of this checkout's origin? It deletes each one whose commit, or the same change, the trunk there has, and leaves the rest.";
const landSweepShape = "a land ref sweep is handed off only as bercail land sweep <checkout>";
const landDeleteBeside =
  "A leased delete goes alone in its message: Pi checks every call of a message before it runs any, so the guard would read the trunk before a push beside it lands. Send it again, alone, once the trunk push has returned.";
const mirror = "git push --mirror is blocked.";
const deleteMain = "Deleting main or master is blocked.";
const noVerify = "Skipping git hooks with --no-verify is blocked. Run the command so the hooks run.";
const hooksPath = "Skipping git hooks with core.hooksPath is blocked. Run the command so the hooks run.";
const configKey = (key: string) =>
  `Setting ${key} changes what a later git push or commit does without the guard seeing it. Leave it as it is.`;
const prMerge =
  "Pull request merging is blocked (gh pr merge, gh stack merge, gt merge, gh api REST or GraphQL merges). Do not merge the pull request.";
const toMain = "A push to main or master is blocked. Push the pull request branch instead.";
const headless = "A headless run stages its changes and leaves the push to the person.";
const deskCommit =
  "This commit ran, but desks stage their changes and leave them uncommitted: Shep or the person lands them. Review shows only uncommitted changes, so this commit hides the work from it. Say in your report that you committed.";
const shepCommit = "This commit ran. It stays local; a push still asks. Say in your report what you committed.";
const shepBgCommit =
  "Background Shep reads, runs checks and waits; it does not commit. Report what is ready, and Shep lands it from its own session.";
const headlessRelease = "A headless run does not tag or release. Leave the release to the person.";
const autopilotRelease = "Autopilot does not tag or release. Leave the release to the person.";
const readOnly = "This role is read-only. Do not edit files or change the git tree.";
const backgroundOnly =
  "A background Shep waits and reports: it does not commit, push, tag or edit files. Put the next step in your report on the issue; Shep runs it.";
const readOnlyTool =
  "This role is read-only. Do not edit files. Write only under /tmp or $TMPDIR, or a new file under the worktree's .bercail/ (not description.md, validate.json, handoff-result.json or policy.toml).";
const unknownBranch = "Could not read the current branch, so this push is blocked. Push the branch by name.";
const unknownBranchAsk =
  "Could not read the current branch. Allow this push? Say yes only if it is not main or master.";
// Do not repeat an argument: it may hold a credential.
const unreadPushWhy = "The guard cannot read every argument to this push. One could name main or add --force.";
const unreadPush = `${unreadPushWhy} Write the remote and branch out.`;
const unreadPushAsk = `${unreadPushWhy} Allow it?`;
const scratchTagged = (common: string) =>
  `This tag stays in ${common}, a repo in bercail's scratch folder with no remotes, so it ran without asking.`;
const scratchPushed = (url: string) =>
  `This push goes to ${url}, a repo in bercail's scratch folder on this machine, so it ran without asking.`;
const tooManyRepos = "This command touches too many repos to check. Split it into one command per repo.";
const tooManyReposAsk = "This command touches more repos than the guard checks. Allow it?";
const trustCommand =
  "Trusting a repo's policy is the person's call, on a Decisions card Shep puts up or in their own shell. Say in your report which repo's policy needs trusting, and Shep asks.";
const trustAsk =
  "Trust this repo's .bercail/policy.toml, so its looser values count? The card shows the repo, the file's sha256 and its diff against the version you last trusted.";
const protectedFile = "This file decides what bercail's guard lets through. Ask the person to edit it.";
const answerCommand =
  "Answering one of Shep's questions is the person's pick, on a Decisions card or in Discuss. Leave it to them.";
const broadKill =
  "pkill or killall can stop another desk's work. Use kill <pid> for a process you started or hc kill for your own terminal.";
const hcParentRefused =
  "Only Shep may name another terminal as the parent of hc run. Omit --parent, use --no-parent or give your own local terminal ID literally, without substitutions.";
const hcInputUnread =
  "The guard cannot read which terminal this hc command targets. Use this core (no HC_SESSION or HC_SOCKET override) and a plain address or name, with no $( ) or backtick: hc send <terminal> <text>.";
const hcInputRefused = (target: string) =>
  `hc send, keys and interrupt type only into your own terminals: those you started, and, for a bstack sibling, its lead. ${target} is not one of them, or hc does not know it. Work reaches another desk only through Shep's dispatch: put what it needs in your report.`;
const hcInputPicker = (target: string) =>
  `${target} runs the person's terminal picker (bercail shep pick), or hc could not say what runs there. Keys typed into it would answer Shep's Decisions cards as the person, so no agent types there, Shep included. Leave the card to the person.`;
const hcAttach =
  "hc attach without --observe, a bare hc, and hc connect can type into any terminal, the person's picker included, and the guard cannot read which. Read a terminal with hc read or hc attach --observe, and type with hc send, keys or interrupt.";
const pickCommand =
  "The terminal picker (bercail shep pick) is the person's, at their own terminal: it answers Shep's Decisions cards as them. Leave it to them.";
const routineAsk = "A request about a routine is the person's, sent from the Routines panel. Leave it to them.";
const configEditRefused =
  "config.toml is the person's: only Shep changes it, on a Decisions card they answer. Say in your report what should change (bercail config set <section> <key> <value>, or bercail routine enable <name>), and Shep asks.";
const configEditAsk = "Change your config.toml? The card shows each line it adds or removes.";
const syntheticInput =
  "Typing or clicking for the person (wtype, ydotool, xdotool, /dev/uinput, hyprctl's key dispatchers) is blocked: it could answer for them.";
const discussOnly =
  "A Discuss branch is for talking a question over: it runs no commands and changes nothing. Say what you would do instead.";
const staleGuard =
  "bercail's guard changed on disk after this Pi loaded it (bercail update or an install), so the rules it runs are not the installed ones. Nothing runs until Pi reloads it, which it does once this turn ends; then it tells you, and you run this again if it still fits the task.";
const staleGuardHeadless =
  "bercail's guard changed on disk after this headless run loaded it (bercail update or an install), so the rules it runs are not the installed ones, and nothing runs. Stop and report that; a new run gets the installed guard.";
const guardGone =
  "bercail's guard cannot read its own file, so it cannot tell whether bercail update replaced it, and nothing runs. Tell the person: once bercail is installed again, restart this Pi.";
const guardBroken =
  "bercail's guard changed on disk after this Pi loaded it, and the new one does not load, so Pi keeps the old one and nothing runs. Tell the person: reinstall bercail; the guard reloads once its file loads.";
const guardLost =
  "bercail's guard changed on disk and Pi did not load the new one, so Pi exits rather than run without a guard. Reinstall bercail, then start this Pi again: its session is kept.";
const guardReloaded =
  "bercail's guard reloaded from disk with the installed rules: Pi reloaded every extension and kept this session. Run again what the old guard held back, if it still fits the task.";
const pushAllEntire =
  "In an Entire repo, pushing every branch (--all, --branches, a refs/heads/* glob) would also push Entire's shadow branches, which hold unredacted snapshots. Push the branch by name.";
const entireMerge =
  "Approving or merging an Entire trail, switching its auto-merge on, or dismissing its findings, is the person's call. Do not do it.";
const autoMergeDefault =
  'A trail create or link that makes a change needs --no-auto-merge: where the repository switches auto-merge on by default, Entire would merge that change once its gates pass, with no ask to the person. Write it right after create, or after a link\'s trail number, as entire itself with no wrapper, in words bash passes as written (docs/entire.md), such as entire trail create --no-auto-merge --title "$(cat .bercail/title.txt)" --body "$(cat .bercail/body.md)".';
const shepMerge =
  "Shep merges a trail only as a plain entire trail merge [<trail>], when the person asks: no --force, which skips the trail's gates, and no flag before merge that bercail does not know.";
const entirePerson =
  "This entire command changes Entire's setup, hooks, login, or repositories. Suggest it to the person; do not run it.";
const repoHeadless =
  "A headless run does not create Entire repositories or grant access to them. Put what you need in your report, and Shep asks the person on a card.";
const repoShapes =
  "entire repo create <name> --project <project> --visibility public|private [--json], or entire repo grant add et/<project>/<repo> <provider>:<handle> --role reader|writer|admin [--json]";
const repoHelpNote = `This only printed entire repo's help. A repo create or grant goes to the person's Allow, Shep's on a guard card, only as ${repoShapes}.`;
const repoShape = `A repo create or grant goes to the person's Allow only as ${repoShapes}, so the question shows all it does. Any other shape is the person's to run.`;
const entireDestroy =
  "This entire command amends a commit, resets git state, or deletes checkpoints. Ask the person to run it.";
const entireUnknown = "A headless run only uses entire commands bercail knows. Leave this one to the person.";
const shepTrail =
  "This wrote a trail on entire.com, which the person's team sees. Say in your report which trail you created or changed, with its URL.";
const trailAsk = "Create a trail on entire.com? The team sees it; it pushes no branch.";
const trailHeadless =
  "A headless run does not create trails on entire.com. Put the trail you need in your report, and Shep or the person creates it.";
const bdMigrateAsk =
  "Allow bd to migrate the beads store? Migration is one-way. Migrating two clones separately can break sync permanently.";
const bdMigrateHeadless = "A beads migration needs the person's yes. Leave it to the person or ask from a desk.";
const bdPullAsk = "Allow this bd dolt pull? It can bring in a one-way beads migration from the remote.";
const bdPullRefused = "A bd dolt pull can migrate the beads store. Run it directly in a desk, alone in its message.";
const bdEnvFile = "Only the person may edit .beads/.env. A migration setting there survives the command.";
const deskAddress = /^[\w.-]+$/;
const cleanupAsk =
  "Retire this worktree? bercail cleanup archives its .bercail/, ends its desk, removes the worktree and closes its space. It may delete the local branch only once its work is on the trunk.";
const cleanupGoneAsk =
  "Record this gone checkout as retired? bercail cleanup --gone removes nothing but an empty folder left there: it notes in retired.jsonl that the checkout went with nothing lost, so its job's next dispatch starts a new desk.";
const cleanupHeadless =
  "bercail cleanup removes a worktree, so it runs only where the person can say yes. Leave it to Shep or the person.";
const spaceCloseAsk = "Close this Herdr space? It ends every terminal in it.";
const spaceCloseHeadless =
  "Closing a Herdr space ends its terminals, so it runs only where the person can say yes. Leave it to Shep or the person.";
const toolUpdateAsk =
  "Update this program on this machine? bercail tool update downloads its release, checks the checksum and replaces the program PATH finds.";
const toolUpdateHeadless =
  "bercail tool update replaces a program on this machine, so it runs only where the person can say yes. Leave it to Shep or the person.";
const brainSetup =
  "This Brain or Graph command sets it up, syncs memories, runs background work, or runs a binary it names. Suggest it to the person; do not run it.";
const brainSpend =
  "This Brain command calls a model on the person's tokens (distill, recall --expand, remember without --path, refresh --agent). Leave it to the person.";
const brainSpendAsk = "This Brain command calls a model on your tokens. Allow it?";
// By the command's dotted path; none calls a model or uploads Brain data (bercail-a18pj, bercail-yye4l).
const brainLocalAsk: Record<string, string> = {
  "brain.workspace.add":
    "Add the repository it names to a local Brain workspace? It calls no model and uploads no Brain data.",
  "brain.workspace.remove":
    "Remove from a local Brain workspace? With a repo key it takes that repository out; with only a workspace name it deletes the whole workspace. It calls no model and uploads no Brain data.",
  "brain.setup":
    "Remove Brain's background watcher? setup --uninstall-daemon stops and removes it, and tries to remove the Brain pre-push hook of the repository it runs in. It calls no model and uploads no Brain data.",
  "brain.disconnect":
    "Stop Brain's hosted sync for the repository it runs in? This machine stops sending that repository's memories to Entire and pulling its team's, and its Brain pre-push hook goes. It does not delete memories already uploaded.",
};
const brainLocalHeadless =
  "A headless run does not change Brain's setup. Put the command in your report, and Shep asks the person on a card.";
const entireListed =
  "bercail does not know this entire command; it ran because entire agent-help lists it as read-only.";
const brainRemember =
  'A memory reaches every branch and desk at once. Propose it in your report as Memory: "<text>" --path <p>, and Shep records it.';
const emptySecret =
  'A command fed by op read, op inject or op item get --fields still runs on an empty value when 1Password fails or its prompt is dismissed. Read the secret into a variable, check it is not empty, then use it: set -o pipefail; pw="$(op read \'op://…\')"; : "${pw:?op read failed}"; then pass "$pw". Or write a small script that starts with set -euo pipefail and does the same.';
const secretFile = "An agent or desk secret is for bercail's op shim alone. Do not read, copy or decrypt the file.";
const printsToken =
  "In a repo with a desk secret, printing the environment or OP_SERVICE_ACCOUNT_TOKEN is blocked. Name the variable you need (printenv HOME), or run op.";
const vaultShown =
  'In a repo with a desk secret, listing the vault or printing a secret is blocked. Read the one field you need into a variable and check it: pw="$(op read \'op://…\')"; : "${pw:?op read failed}". Or write it with -o to a file outside the worktree.';
const basecampWrite =
  "Writing to Basecamp, or to the person's todos, is Shep's. When the person has to do something themselves, put it in your report as Todo: \"<text>\", and Shep adds it. Reads still work: basecamp todos list, show, search.";
const basecampAuth =
  "Logging Basecamp in or out (auth, login, logout, setup, profile create or delete), and its token, are the person's. They run basecamp auth login --device-code in their own shell.";
const todoTargets =
  "Where the person's todos go (bercail todo target add|rm, bercail todo route) is Shep's. Say in your report which list a todo belongs on, and Shep sets it.";
const deskAnswerRefused =
  "Answering a desk's guard prompt is Shep's (bercail desk answer), or the person's at the desk. Leave it to them.";
const deskAnswerAsk = "Answer Yes to a desk's guard prompt? The card shows what the desk asked to run.";
const deskAnswerShape =
  "bercail desk answer runs only alone, as bercail desk answer DESK no --prompt ID --reason TEXT, DESK yes --prompt ID, or either with a last --dry-run.";
const deskAnswerNo =
  "You answered No to a desk's guard prompt for the person: say in your report which desk, what it asked, and why.";
const landCommand =
  "Landing a change (bercail land) is Shep's. Stage it, finish with /validate, and Shep lands it once it is reviewed.";
const todoFile =
  "Todo targets and routes change only through bercail todo target and bercail todo route, which read the list before they keep it. Shep runs them.";
const basecampFlags =
  "Put basecamp's flags after its command and action (basecamp todos list --in 1), so the guard can tell what it runs.";
const fizzyWrite =
  'Writing to Fizzy is Shep\'s. When the person has to do something themselves, put it in your report as Todo: "<text>", and Shep adds it. Reads still work: fizzy card list, show, search.';
const fizzyAuth =
  "Logging Fizzy in or out (setup, signup, auth login, logout or switch), its tokens, which config folders it trusts, and its MCP server are the person's. They run fizzy setup in their own shell.";
const fizzyFlags =
  "Put fizzy's flags after its command and action (fizzy card list --board 1), so the guard can tell what it runs.";
const unclosedSub =
  "The guard could not read this command to its end: a $( or backtick it could not close, or a case it could not parse. Write the body to a file first, then pass its path.";
const unclosedWarn =
  "The guard could not read a $( or backtick, or a case, to its end, so it did not check the rest of this command. Next time, write the body to a file first, then pass its path.";
const tooManyCwds =
  "The guard lost track of the folder (more cds than it follows), so it cannot place a relative path. Write the target as an absolute path.";
const lostCwd =
  "The guard lost track of the folder after a cd it could not follow, so it checked a relative write target by its name only.";
// Never the name it pushes under: the warning is logged before the push runs.
const pushApproved = (token: string, remote: string, url: string) =>
  `Allowed this push without asking: the person's Decisions answer ${token} approves it, once. Say so in your report. It pushes to ${url}, the URL the card showed, not through ${remote}, so ${remote}'s remote-tracking refs do not move: before a cleanup or a release base reads them, check that ${remote} still pushes to that URL, then fetch it.`;
const pushApprovalCommand =
  "Which Decisions answer approves a push is the guard's to check and spend. Push, and the guard checks.";
const guardAskCommand =
  "A guard card and its worker are the guard's: it starts them when Shep runs a command it would ask about. Run the command, and the guard hands it off.";
const landWorker =
  "A land card is bercail's to put up, and its chain (bercail land run and the ledger's land steps) runs only on the person's pick on the panel. No agent runs them, Shep included.";
const productionAsk = (what: string) =>
  `This changes production or reads its secrets: ${what}. Allow it? No leaves it for the person.`;
const productionHeadless =
  "A headless run does not change production or read its secrets (a wrangler or cf command that may act on Cloudflare, a script run with --remote, or one the repo's production_scripts lists). Put the command in your report, and Shep or the person runs it.";
const rootAsk =
  "This runs as root (sudo, sudoedit, doas, pkexec or run0). Allow it? No leaves it for the person. (bercail root asks in the polkit dialog instead, with a reason.)";
const rootHeadless =
  'A headless run does not run commands as root (sudo, sudoedit, doas, pkexec, run0). Put the command in your report as Todo: "<command>", and the person runs it.';
const rootShep =
  "Shep does not run commands as root with sudo, sudoedit, doas, run0 or a bare pkexec, which would show the person no reason. Ask with bercail root --issue <id> --why '<what it is for>' -- <program> <arg>...: they approve it in the polkit dialog. Where it says no dialog can come up, make the command a todo for them.";
const rootShape =
  "bercail root runs only as bercail root --issue <id> --why '<what it is for>' -- <program> <arg>..., with every word written out: no variable, substitution, glob, assignment or wrapper, so the guard reads the command the dialog shows.";
const tmpWrite = (tmpdir: string) =>
  `This writes under /tmp, which holds RAM and keeps a file for days. Put scratch in $TMPDIR (${tmpdir}) or a mktemp -d folder instead: bercail removes it when you exit.`;

// Tools that run no command of their own: Pi's path tools; tool_search, whose tools come
// back through tool_call when called; and bercail's own.
const knownTools = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "tool_search",
  "shep_wait",
  "shep_question",
  "shep_question_withdraw",
]);
const knowsTool = (tool: string) => tool === "bash" || tool === "edit" || tool === "write" || knownTools.has(tool);
// A web fetch does no more than the curl bash already runs, but a page is
// untrusted text. The lead, the builder and Shep, foreground or background, read it;
// Discuss, the judge, and autopilot, which pushes unattended, do not.
const webTools = new Set(["web_fetch", "web_search"]);
const webHolderOnly =
  "Only the person controls the web holder: restarting it can raise a 1Password prompt. Use bercail web status to check it.";
export const webRoles: ReadonlySet<string> = new Set(["", "lead", "builder", "shep", "shep-bg"]);
// All the web reader may call: pages in, one answer out (docs/plans/web-reader.md). It is no
// webRole, so searchKey never reads the Exa key for it.
const readerTools = new Set([...webTools, "answer"]);
const readerOnly =
  "The web reader has only web_search, web_fetch and answer: it reads strangers' pages, so it runs and changes nothing.";
const webRefused = (tool: string) =>
  `The ${tool} tool is for a desk's lead, a builder and Shep: a fetched page is untrusted text, and this role's word carries weight. Work from the repo, or leave the page for a desk to read.`;
// A 1Password service-account token, a desk secret's kind: ops_ and a Base64 JSON object
// of a few hundred characters, as gitleaks reads it.
const opsToken = /ops_eyJ[A-Za-z0-9+/_-]{250,}/;
const tokenOut =
  "This call would send a 1Password service-account token off the machine, in its URL, query or payload. Never put a token in a tool call: op reads the desk secret for you.";
// A web or MCP call's URL, query or payload holds a token, as sent or percent-decoded: %
// is no Base64 character, so decoding keeps every token sent as is.
function sendsToken(args: unknown): boolean {
  const text = JSON.stringify(args) ?? "";
  return opsToken.test(text.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))));
}
// What the log keeps of a web call: web_fetch's host, never its path or query; nothing of a search.
function webHost(tool: string, args: unknown): string {
  const url = (args as { url?: unknown } | undefined)?.url;
  if (tool !== "web_fetch" || typeof url !== "string") return "";
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}
const unknownToolAsk = (tool: string) =>
  tool === "powershell"
    ? "The guard cannot read PowerShell yet, so it did not check this command. Allow it?"
    : `The guard does not know the ${tool} tool, so it cannot tell what this call runs or changes. Allow it?`;
const unknownToolHeadless = (tool: string) =>
  `The guard cannot read what the ${tool} tool runs, and a headless run has no one to ask. Use bash, read, edit or write, or put what you need in your report.`;
const unknownToolShep = (tool: string) =>
  `The guard cannot read what the ${tool} tool runs, and Shep's session never waits on a confirm. Use bash, or leave it to the person.`;
// A codemode script reaches models through `models` with no tool call, and reads bash's
// structured result, which leaves out the guard's warning.
const codemodeOff =
  "bercail turns codemode off: a script's model calls never reach the guard, and its bash results leave out the guard's warnings. Call the tools directly.";

const allow: GuardDecision = { action: "allow" };
const block = (reason: string): GuardDecision => ({ action: "block", reason });
const ask = (reason: string, may?: Reach): GuardDecision => ({ action: "ask", reason, ...(may ? { may: [may] } : {}) });
const approve = (reason: string): GuardDecision => ({ action: "allow", approved: [reason] });
const warn = (warning: string): GuardDecision => ({ action: "allow", warnings: [warning] });

// A UI asks the person; with no one to ask, it is a refusal.
const askOr = (input: GuardInput, question: string, refusal: string, may?: Reach): GuardDecision =>
  input.hasUI ? ask(question, may) : block(refusal);

function readOnlyRole(role: string): boolean {
  return role === "judge" || role === "discuss";
}

// Where a background Shep's shell may write besides its temp dirs.
const stream = /^\/dev\/(null|stdout|stderr|tty|fd\/[0-9]+)$/;

// What refuses a commit, a push, a tag or a tree change: the read-only roles,
// and background Shep, which runs commands only to wait and report.
function noChange(role: string): GuardDecision | undefined {
  if (readOnlyRole(role)) return block(readOnly);
  if (role === "shep-bg") return block(backgroundOnly);
  return undefined;
}

// bercail reads these as the desk's own (describe check's evidence, a handoff's
// result) or the repo's (its policy, whose rules need no trust), so a reviewer
// may not write them.
const deskFiles = new Set(["description.md", "validate.json", "handoff-result.json", "policy.toml"]);

// A read-only role writes its answer and scratch files: anywhere under the temp
// dirs, and a new file under the worktree's .bercail/, which git ignores. Both the
// path as spelled and the file it lands on, through symlinks, must be one of those.
// Pi's tools drop a .. before they open a path; the shell has the kernel follow it.
// Those places are this machine's: none is on another (hc exec --on).
function readOnlyWrite(path: string, input: GuardInput, cwd = input.cwd, shell = false): boolean {
  const where = input.readOnlyWrites;
  if (!where || input.machine !== undefined || (cwd === undefined && !isAbsolute(path))) return false;
  const spelled = resolve(cwd ?? "/", path);
  const opened = shell && !isAbsolute(path) ? `${cwd}/${path}` : shell ? path : spelled;
  try {
    return [spelled, canonical(opened)].every((full) => readOnlyPlace(full, where));
  } catch {
    return false; // A symlink loop: the guard cannot tell where the write lands.
  }
}

// The .bercail/ rules come first, since a worktree may itself live under /tmp. That
// worktree is still the one under review: the rest of it, the worktree itself, or a
// folder holding it is not scratch. A temp dir itself is, as cp's destination.
function readOnlyPlace(full: string, where: NonNullable<GuardInput["readOnlyWrites"]>): boolean {
  if (basename(dirname(full)) === ".bercail" && deskFiles.has(basename(full))) return false;
  const spellings = (dir: string) => [resolve(dir), canonical(dir)];
  const within = (path: string, dir: string) => spellings(dir).some((d) => path.startsWith(`${d}/`));
  if (within(full, join(where.root, ".bercail"))) return !where.exists(full);
  const roots = spellings(where.root);
  const tree = roots.some((root) => full === root || full.startsWith(`${root}/`) || root.startsWith(`${full}/`));
  if (tree && roots.some((root) => where.tmp.some((dir) => within(root, dir)))) return false;
  return where.tmp.some((dir) => spellings(dir).includes(full) || within(full, dir));
}

function isMainRef(ref: string): boolean {
  const bare = ref.replace(/^\+/, "").replace(/^refs\/heads\//, "");
  return bare === "main" || bare === "master";
}

function refDest(spec: string): string {
  const bare = spec.replace(/^\+/, "");
  const colon = bare.lastIndexOf(":");
  return colon >= 0 ? bare.slice(colon + 1) : bare;
}

// Config that changes what a later push or commit does: its refspecs, mirroring,
// hooks, aliases, and included files.
const riskyConfig = /^(remote\..+\.(push|mirror)|push\..+|core\.hookspath|alias\..+|include\..+|includeif\..+)$/i;

function configBlock(key: string): GuardDecision {
  return block(/^core\.hookspath$/i.test(key) ? hooksPath : configKey(key));
}

// A tag by its ref, or by a version-shaped name such as v1.2.3.
const versionTag = /^v?\d+(\.\d+)+([-+.][0-9A-Za-z.-]*)?$/;

function isTagRef(ref: string): boolean {
  const bare = ref.replace(/^\+/, "");
  return bare.startsWith("refs/tags/") || versionTag.test(bare);
}

function specIsTag(spec: string): boolean {
  const bare = spec.replace(/^\+/, "");
  const colon = bare.lastIndexOf(":");
  return isTagRef(colon >= 0 ? bare.slice(0, colon) : bare) || isTagRef(refDest(bare));
}

// At a shell character boundary, never inside a literal or past an escaped backslash.
// Keep indices in the original text: a nested command gets to read its own quotes.
function skipContinuations(text: string, i: number): number {
  while (text[i] === "\\" && text[i + 1] === "\n") i += 2;
  return i;
}

// Past the blanks and backslash-newlines at i, never a real newline.
function blanksEnd(text: string, i: number): number {
  i = skipContinuations(text, i);
  while (text[i] === " " || text[i] === "\t") i = skipContinuations(text, i + 1);
  return i;
}

type Heredoc = { delim: string; strip: boolean; quoted: boolean };

// An unknown delimiter invalidates the enclosing substitution's boundary too.
class UncertainHeredoc extends Error {}

// The heredoc a << at i opens, and where its delimiter word ends. A <<< is a here-string.
function heredocAt(text: string, i: number): (Heredoc & { end: number }) | undefined {
  const op = text[i] === "<" ? operatorAt(text, i) : undefined;
  if (op?.op !== "<<") return undefined;
  let j = skipContinuations(text, op.end);
  const strip = text[j] === "-";
  if (strip) j++;
  j = blanksEnd(text, j);
  let delim = "";
  let quoted = false;
  let ansi = false;
  let double = false;
  for (; j < text.length; j = skipContinuations(text, j)) {
    const ch = text[j];
    if (!double && wordBreak.includes(ch)) break;
    if (ch === '"') {
      quoted = true;
      double = !double;
      j++;
      continue;
    }
    // Bash may translate $"..." and decodes escapes in $'...' before matching lines.
    const next = !double && ch === "$" ? skipContinuations(text, j + 1) : j;
    if (next !== j && text[next] === '"') throw new UncertainHeredoc();
    if (!double && text[next] === "'") {
      quoted = true;
      const end = text.indexOf("'", next + 1);
      if (end < 0) {
        if (next !== j) throw new UncertainHeredoc();
        j = text.length;
        break;
      }
      const part = text.slice(next + 1, end);
      if (next !== j) {
        if (part.includes("\\")) throw new UncertainHeredoc();
        ansi = true;
      }
      delim += part;
      j = end + 1;
      continue;
    }
    if (ch === "\\" && (!double || '$`"\\'.includes(text[j + 1]))) {
      quoted = true;
      delim += text[j + 1] ?? "";
      j += 2;
      continue;
    }
    delim += ch;
    j++;
  }
  // $'' ends at the first blank line.
  return delim || ansi ? { delim, strip, quoted, end: j } : undefined;
}

// A heredoc's body from the line start at i: its lines, and where the line after
// its delimiter starts.
function heredocBody(text: string, i: number, doc: Heredoc): { lines: string[]; end: number } {
  const lines: string[] = [];
  let line = "";
  while (i < text.length) {
    let end = text.indexOf("\n", i);
    if (end < 0) end = text.length;
    // In an expanding body bash joins lines before even testing the delimiter.
    let k = end;
    if (!doc.quoted && end < text.length) {
      while (k > i && text[k - 1] === "\\") k--;
    }
    const continued = (end - k) % 2 === 1;
    line += text.slice(i, continued ? end - 1 : end);
    i = end + 1;
    if (continued && i < text.length) continue;
    if ((doc.strip ? line.replace(/^\t+/, "") : line) === doc.delim) break;
    lines.push(line);
    line = "";
  }
  return { lines, end: i };
}

// Where a string that ends at an unescaped quote closes: a backtick's, or $'...''s
// from its first character. -1 when it never does.
function escapedEnd(text: string, i: number, quote: string): number {
  while (i < text.length) {
    if (text[i] === "\\") i += 2;
    else if (text[i] === quote) return i + 1;
    else i++;
  }
  return -1;
}

// Characters that end a word, so what follows starts one.
const wordBreak = " \t\n;&|()<>";

// The marker after ${ that makes it a Bash 5.3 ${ cmd; } or ${| cmd; }.
function braceMarker(text: string, brace: number): number | undefined {
  const marker = skipContinuations(text, brace + 1);
  return marker < text.length && " \t\n|".includes(text[marker]) ? marker : undefined;
}

function processAt(text: string, i: number): boolean {
  return (text[i] === "<" || text[i] === ">") && text[skipContinuations(text, i + 1)] === "(";
}

// paren: a (; sub: a $(, <( or >(; brace: a ${ cmd; } or ${| cmd; }; param: a ${NAME...}; quote: a ".
// cases: the case commands open in it; groups: the { } groups open in a brace, each by
// the cases open when it opened; command: a ( opened where a command starts, so its )
// ends a subshell.
type Frame = {
  kind: "paren" | "sub" | "brace" | "param" | "quote";
  at: number;
  cases: number;
  groups: number[];
  command: boolean;
};

// The body of the ( at open and where it ends, as bash finds its ): past quotes,
// $'...', backslashes, # comments, heredoc bodies, nested ( ), "$( )", ${ }, backticks,
// and a case's pattern ). brace: open is the marker of a ${ cmd; } or ${| cmd; }, whose
// } closes where a command may start, glued to its word or not. One pass, so a $( that
// never closes costs one scan.
function readBalanced(text: string, open: number, brace = false): { body: string; end: number } | undefined {
  const frames: Frame[] = [];
  const push = (kind: Frame["kind"], at: number, command = false) =>
    frames.push({ kind, at, cases: 0, groups: [], command });
  push(brace ? "brace" : "paren", open);
  const docs: Heredoc[] = [];
  let command = true;
  // At a word's start: set as characters are read, so an escaped blank stays in its word.
  let start = true;
  // A { here opens a function's body: after NAME () or function NAME.
  let head = false;
  let named = false;
  let i = open + 1;
  while (i < text.length) {
    const c = text[i];
    const frame = frames[frames.length - 1];
    if (c === "\\") {
      if (text[i + 1] !== "\n") command = start = false;
      i += 2;
      continue;
    }
    if (c === "`") {
      i = escapedEnd(text, i + 1, "`");
      if (i < 0) return undefined;
      command = start = false;
      continue;
    }
    const next = skipContinuations(text, i + 1);
    const dollar = c === "$" ? text[next] : undefined;
    // In double quotes only a $( or ${ cmd; } opens one; a ${NAME} stays text.
    if (dollar === "{") {
      const marker = braceMarker(text, next);
      if (marker !== undefined || frame.kind !== "quote") {
        if (marker === undefined) push("param", next);
        else push("brace", marker);
        command = start = marker !== undefined;
        i = (marker ?? next) + 1;
        continue;
      }
    }
    if (dollar === "(" || (frame.kind !== "quote" && frame.kind !== "param" && processAt(text, i))) {
      push("sub", next);
      command = start = true;
      i = next + 1;
      continue;
    }
    if (frame.kind === "quote") {
      start = false;
      if (c === '"') frames.pop();
      i++;
      continue;
    }
    if (c === "'" || dollar === "'") {
      i = c === "'" ? text.indexOf("'", i + 1) + 1 : escapedEnd(text, next + 1, "'");
      if (i <= 0) return undefined;
      command = start = false;
      continue;
    }
    // A ${NAME...} ends at its }, past its quotes and the substitutions in it.
    if (frame.kind === "param") {
      if (c === "}") {
        frames.pop();
        command = start = false;
      } else if (c === '"') push("quote", i);
      i++;
      continue;
    }
    if (c === "#" && start) {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
      continue;
    }
    if (c === '"') {
      push("quote", i);
      command = start = false;
      i++;
      continue;
    }
    const doc = heredocAt(text, i);
    if (doc) {
      docs.push(doc);
      i = doc.end;
      start = false;
      continue;
    }
    if (c === "\n" && docs.length) {
      i++;
      for (const open of docs.splice(0)) i = heredocBody(text, i, open).end;
      command = start = true;
      continue;
    }
    // After ( or ;, and after a case pattern's ), a command starts; after a subshell's
    // ), and after fi, done, esac or a group's }, only a } may.
    if (c === "(") {
      push("paren", i, command);
      command = true;
    } else if (c === ")" && !frame.cases) {
      // In a ${ cmd; } a ) that ends nothing is a syntax error.
      if (frame.kind !== "paren" && frame.kind !== "sub") return undefined;
      frames.pop();
      if (!frames.length) return { body: text.slice(open + 1, i), end: i + 1 };
      command = frame.command;
      head = frame.kind === "paren" && !frame.command && blanksEnd(text, frame.at + 1) === i;
    } else if (
      c === "}" &&
      start &&
      command &&
      frame.kind === "brace" &&
      // In an open case, a } with no group of its own may be a pattern. Only the
      // substitution's own } may be glued to more of its word.
      (frame.groups.length
        ? frame.groups.at(-1) === frame.cases && (next === text.length || wordBreak.includes(text[next]))
        : !frame.cases)
    ) {
      if (frame.groups.length) frame.groups.pop();
      else {
        frames.pop();
        if (!frames.length) return { body: text.slice(open + 1, i), end: i + 1 };
        command = false;
      }
    } else if (start && !wordBreak.includes(c)) {
      let word = "";
      let j = i;
      while (j < text.length && /[A-Za-z!{]/.test(text[j])) {
        word += text[j];
        j = skipContinuations(text, j + 1);
      }
      const whole = word !== "" && (j === text.length || wordBreak.includes(text[j]));
      if (command && whole && word === "case") frame.cases++;
      if (command && whole && word === "esac" && frame.cases) frame.cases--;
      const group = frame.kind === "brace" && (command || head) && whole && word === "{";
      if (group) frame.groups.push(frame.cases);
      head = named;
      named = command && whole && word === "function";
      command = group || (command && whole && (shellPrefixes.has(word) || ["fi", "done", "esac"].includes(word)));
    } else if (";&|\n".includes(c) || (c === ")" && frame.cases)) command = true;
    // A substitution ends inside its word: a # glued to it is not a comment.
    start = wordBreak.includes(c) && !(c === ")" && frame.kind === "sub" && !frame.cases);
    i++;
  }
  return undefined;
}

// The $( ), ${ cmd; }, ${| cmd; } or backtick that opens at i, and with process the
// <( ) or >( ): its body and end (-1 when it never closes); undefined when none opens
// there. output: a >( ) or ${| }, whose output is the command's. temp: a $( ) or
// backtick that makes a mktemp -d dir; a ${ mktemp -d; } is checked as a command.
type Sub = { body: string; end: number; output: boolean; temp: boolean };
function scanSub(text: string, i: number, process = false): Sub | undefined {
  const c = text[i];
  if (c === "`") {
    const end = escapedEnd(text, i + 1, "`");
    const body = end < 0 ? "" : text.slice(i + 1, end - 1);
    return { body, end, output: false, temp: makesTempDir(body) };
  }
  if (c !== "$" && !(process && (c === "<" || c === ">"))) return undefined;
  const next = skipContinuations(text, i + 1);
  const marker = c === "$" && text[next] === "{" ? braceMarker(text, next) : undefined;
  if (marker !== undefined) {
    const inner = readBalanced(text, marker, true);
    return { body: inner?.body ?? "", end: inner?.end ?? -1, output: text[marker] === "|", temp: false };
  }
  if (text[next] !== "(") return undefined;
  const inner = readBalanced(text, next);
  const body = inner?.body ?? "";
  return { body, end: inner?.end ?? -1, output: c === ">", temp: c === "$" && makesTempDir(body) };
}

// The substitutions in an unquoted heredoc's body, which still run.
// unclosed: one that never closes; the rest is not read.
function subsIn(text: string): { subs: Sub[]; unclosed: boolean } {
  const subs: Sub[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    const sub = scanSub(text, i);
    if (!sub) continue;
    if (sub.end < 0) return { subs, unclosed: true };
    subs.push(sub);
    i = sub.end - 1;
  }
  return { subs, unclosed: false };
}

// $(mktemp -d ...) and nothing else, not a dry run: it prints a new, empty directory.
function makesTempDir(body: string): boolean {
  const words = body.trim().split(/\s+/);
  return (
    words[0] === "mktemp" &&
    words.every((word) => /^[\w./%+=-]+$/.test(word) && word !== "--dry-run" && !/^-[^-]*u/.test(word)) &&
    words.some((word) => word === "--directory" || /^-[qt]*d[qt]*p?$/.test(word))
  );
}

// A mktemp -d dir stands in a word as a path no real dir can have (it holds a NUL),
// so the guard never looks it up and .. out of it lands nowhere it knows.
const tempPrefix = "/\0mktemp";

function tempRoot(path: string | undefined): string | undefined {
  return path?.startsWith(tempPrefix) ? path.split("/").slice(0, 2).join("/") : undefined;
}

// Where TARGET is from BASE, or undefined when the guard cannot tell.
function placeIn(base: string | undefined, target: string, physical = false): string | undefined {
  if (/[$`]/.test(target)) return undefined;
  const full = isAbsolute(target) ? target : base === undefined ? undefined : `${base}/${target}`;
  if (full === undefined) return undefined;
  const root = tempRoot(full);
  // chdir and cd -P follow links even if .. comes in a later command.
  if (physical && !root) {
    try {
      return canonical(full);
    } catch {
      return undefined;
    }
  }
  const out = resolve(full);
  if (root && out !== root && !out.startsWith(`${root}/`)) return undefined;
  return out;
}

// Stands in a word for a $ the shell leaves as it is (single quotes, a backslash),
// so only a live $NAME is read as a mktemp -d dir.
const literalDollar = "\u0001";
const literal = (text: string) => text.replaceAll("$", literalDollar);

// A redirect: 2>&1 is fd 2, op >&, target 1. The target is in marked form, and
// undefined when there is none or the guard cannot read it as one word (>$(x)); text
// keeps its literal parts all the same ("$PW" of >"$PW$(date)").
type Redirect = { fd: string; op: string; target: string | undefined; text: string; body?: string };

// Shell words, redirects, operators, substitutions, and lines of unquoted heredocs.
type Token =
  | { kind: "op"; op: string; end: number }
  | {
      kind: "word";
      value: string;
      quoted: boolean;
      literal: boolean;
      inexact: boolean;
      plain: boolean;
      start: number;
      end: number;
    }
  | ({ kind: "redirect" } & Redirect)
  | { kind: "sub"; value: string; end: number; output?: boolean; process?: boolean }
  | { kind: "doc"; value: string }
  | { kind: "unclosed" };

const redirectOps = ["&>>", "&>", "<<<", "<<", "<>", "<&", "<", ">>", ">|", ">&", ">"];
// A redirect's fd, glued on, unquoted and unescaped: 2>&1, {fd}>x.
const redirectFd = /^(?:\d+|\{[A-Za-z_]\w*\})$/;
// The escapes of $'...' the guard decodes; it keeps any other as written.
const ansiEscapes: Record<string, string> = { "\\": "\\", "'": "'", '"': '"', n: "\n", t: "\t" };

// Longest first. A <( or >( is a process substitution, not a redirect.
const operators = [...redirectOps, ";;&", ";;", ";&", "&&", "||", ";", "&", "|"];
function operatorAt(command: string, i: number): { op: string; end: number } | undefined {
  if (command[i] === "\n") return { op: "\n", end: i + 1 };
  if (!"<>&|;".includes(command[i]) || processAt(command, i)) return undefined;
  let text = "";
  const ends: number[] = [];
  let j = i;
  while (text.length < 3) {
    j = skipContinuations(command, j);
    if (j >= command.length || !"<>&|;".includes(command[j])) break;
    text += command[j++];
    ends.push(j);
  }
  const op = operators.find((candidate) => text.startsWith(candidate));
  return op ? { op, end: ends[op.length - 1] } : undefined;
}

// What a $( ), backtick or ${ cmd; } stands as in its word: a word of unknown value.
const subWord = "$(…)";

// tag keeps the mktemp -d dirs of nested commands apart. split: read an unquoted
// substitution as ending its word and a quoted one as nothing, as when it prints a space
// or nothing (git push$(printf " ")origin, git "$(true)" push).
function tokenize(command: string, tag = "", split = false, tempBodies: string[] = []): Token[] {
  const tokens: (Token | Token[])[] = [];
  // Keep the commands behind the markers for the /tmp warning. Rescanning the
  // raw command would also read substitutions in literal heredoc bodies.
  const tempDir = (body: string) => {
    const id = tempBodies.length;
    tempBodies.push(body);
    return `${tempPrefix}${tag}.${id}`;
  };
  // Read bodies after the newline, but keep their tokens with the command that owns them.
  const heredocs: { doc: Heredoc; input: Redirect; tokens: Token[] }[] = [];
  let i = 0;
  // The fd glued before the redirect at i.
  let fd = "";
  // Where the last sub token read from the top ended: a # there is in its word.
  let glued = -1;
  // One that becomes a sub token, not part of a word: all but a $(mktemp -d).
  const subAt = (j: number) => {
    const sub = scanSub(command, j, true);
    return sub && sub.end > 0 && !sub.temp ? sub : undefined;
  };
  // quoted: it had quotes; literal: quotes or a backslash, so ( or case in it is text.
  // inexact: the shell may pass it otherwise than it reads here: a $ outside quotes can
  // split it, inside double quotes a backslash stays before most characters, and a $'...'
  // may hold an escape the guard does not decode ($'m\x61in' is main). plain: bash passes
  // it as one word, as read here: unquoted text of [\w./:@=,+%-] that is no assignment, or
  // one quoted string that holds no expansion, or only a whole $( ).
  const readWord = () => {
    const start = i;
    let word = "";
    let quoted = false;
    let escaped = false;
    let inexact = false;
    // The word's pieces so far: none, plain unquoted text, one quoted string, or anything else.
    let shape = "" as "" | "bare" | "quoted" | "mixed";
    const piece = (kind: "bare" | "quoted" | "mixed") => {
      shape = shape === "" || (shape === "bare" && kind === "bare") ? kind : "mixed";
    };
    while (i < command.length) {
      const ch = command[i];
      if (" \t\n;|&".includes(ch)) break;
      // An unquoted < or > ends the word, as in bash: echo hi>x writes x. A <( or >(
      // here is one the top could not close: the rest is left unchecked.
      if (ch === "<" || ch === ">") {
        if (i === start && processAt(command, i)) {
          tokens.push({ kind: "unclosed" });
          i = command.length;
        }
        break;
      }
      // A sub that does not close leaves the rest unchecked. One that does keeps its place
      // in the word, as subWord (git -C $(pwd) push), unless split.
      const sub = scanSub(command, i);
      if (sub) {
        if (sub.end < 0) {
          tokens.push({ kind: "unclosed" });
          i = command.length;
          break;
        }
        if (split && !sub.temp) break;
        piece("mixed");
        if (sub.temp) word += tempDir(sub.body);
        else {
          tokens.push({ kind: "sub", value: sub.body, end: sub.end, output: sub.output });
          word += subWord;
          inexact = true;
        }
        i = sub.end;
        continue;
      }
      // $'...' ends at the first ' no backslash escapes.
      const next = skipContinuations(command, i + 1);
      if (ch === "$" && command[next] === "'") {
        piece("mixed");
        quoted = inexact = true;
        let text = "";
        i = next + 1;
        while (i < command.length && command[i] !== "'") {
          if (command[i] === "\\" && i + 1 < command.length) {
            text += ansiEscapes[command[i + 1]] ?? command.slice(i, i + 2);
            i += 2;
            continue;
          }
          text += command[i++];
        }
        word += literal(text);
        i++;
        continue;
      }
      if (ch === "'") {
        piece("quoted");
        quoted = true;
        const end = command.indexOf("'", i + 1);
        if (end < 0) {
          word += literal(command.slice(i + 1));
          i = command.length;
          break;
        }
        word += literal(command.slice(i + 1, end));
        i = end + 1;
        continue;
      }
      if (ch === '"') {
        quoted = true;
        i++;
        // Its subs, and whether it holds text, or a backslash or $ that is no sub.
        let subs = 0;
        let text = false;
        let other = false;
        while (i < command.length && command[i] !== '"') {
          if (command[i] === "\\" && i + 1 < command.length) {
            if (command[i + 1] === "\n") {
              i = skipContinuations(command, i);
              continue;
            }
            other = true;
            if (!'$`"\\'.includes(command[i + 1])) inexact = true;
            word += literal(command[i + 1]);
            i += 2;
            continue;
          }
          const sub = scanSub(command, i);
          // One that never closes ends the reading: rescanning from each later one would be quadratic.
          if (sub && sub.end < 0) {
            tokens.push({ kind: "unclosed" });
            i = command.length;
            break;
          }
          if (sub) {
            // Only a $( ) counts as a whole one: not a backtick or ${ cmd; }.
            if (command[i] === "$" && command[skipContinuations(command, i + 1)] === "(") subs++;
            else other = true;
            if (sub.temp) word += tempDir(sub.body);
            else {
              tokens.push({ kind: "sub", value: sub.body, end: sub.end, output: sub.output });
              if (!split) word += subWord;
              inexact = true;
            }
            i = sub.end;
            continue;
          }
          if (command[i] === "$") other = true;
          text = true;
          word += command[i];
          i++;
        }
        if (command[i] === '"') i++;
        piece(!other && (subs === 0 || (subs === 1 && !text)) ? "quoted" : "mixed");
        continue;
      }
      if (ch === "\\") {
        if (command[i + 1] === "\n") {
          i = skipContinuations(command, i);
          continue;
        }
        piece("mixed");
        escaped = true;
        if (i + 1 < command.length) word += literal(command[i + 1]);
        i += 2;
        continue;
      }
      // A ( that starts a word, and any unquoted ), is a word of its own, as bash reads
      // them: time (cd x; true)>/dev/null. An a=( stays in its word.
      if (ch === ")" && word) break;
      if (ch === "$") inexact = true;
      piece(/[\w./:@=,+%-]/.test(ch) ? "bare" : "mixed");
      word += ch;
      i++;
      if (ch === ")" || word === "(") break;
    }
    // Under set -k, bash takes a bare a=b after the command as an assignment, not a word.
    const plain = shape === "quoted" || (shape === "bare" && !/^[A-Za-z_]\w*\+?=/.test(word));
    return { word, quoted, literal: escaped || quoted, inexact, plain };
  };
  // A redirect's target: one shell word, undefined when there is none, a process
  // substitution comes next, or the word holds a substitution.
  const readTarget = (): { target: string | undefined; text: string } => {
    let target = "";
    let quoted = false;
    let known = true;
    while (i < command.length && !" \t\n;|&()<>".includes(command[i])) {
      const sub = subAt(i);
      if (sub) {
        tokens.push({ kind: "sub", value: sub.body, end: sub.end, output: sub.output });
        known = false;
        i = sub.end;
        continue;
      }
      const from = i;
      const pushed = tokens.length;
      const part = readWord();
      target += part.word;
      quoted ||= part.quoted;
      if (tokens.length !== pushed) known = false;
      if (i === from) break;
    }
    return { target: known && (target || quoted) ? target : undefined, text: target };
  };
  while (i < command.length) {
    i = blanksEnd(command, i);
    if (i >= command.length) break;
    const c = command[i];
    // A # that starts a word comments out the rest of the line; the newline still ends it.
    // readWord keeps a # inside a word (a\ #b), so here one starts a word unless a sub
    // just ended there.
    if (c === "#" && i !== glued) {
      const end = command.indexOf("\n", i);
      i = end < 0 ? command.length : end;
      continue;
    }
    const heredoc = heredocAt(command, i);
    if (heredoc) {
      const body: Token[] = [];
      const input: Token = { kind: "redirect", fd, op: "<<", target: undefined, text: "" };
      tokens.push(input, body);
      heredocs.push({ doc: heredoc, input, tokens: body });
      fd = "";
      i = heredoc.end;
      continue;
    }
    // Scan the whole heredoc body: a substitution can span lines.
    if (c === "\n" && heredocs.length) {
      tokens.push({ kind: "op", op: "\n", end: i + 1 });
      i++;
      for (const { doc, input, tokens: bodyTokens } of heredocs.splice(0)) {
        const start = i;
        const body = heredocBody(command, i, doc);
        i = body.end;
        const text = body.lines.join("\n");
        if (doc.quoted || !/[$`]/.test(text)) input.body = doc.strip ? text.replace(/^\t+/gm, "") : text;
        if (doc.quoted) continue;
        for (const line of body.lines) bodyTokens.push({ kind: "doc", value: line });
        const found = subsIn(text);
        for (const sub of found.subs)
          bodyTokens.push({ kind: "sub", value: sub.body, end: start + sub.end, output: sub.output });
        if (found.unclosed) bodyTokens.push({ kind: "unclosed" });
      }
      continue;
    }
    const operator = operatorAt(command, i);
    if (operator) {
      const { op, end } = operator;
      i = end;
      if (redirectOps.includes(op)) {
        i = blanksEnd(command, i);
        tokens.push({ kind: "redirect", fd, op, ...readTarget() });
        fd = "";
      } else tokens.push({ kind: "op", op, end });
      continue;
    }
    // A <( ) or >( ); unless split, readWord keeps any other sub in its word.
    const sub = split || "<>".includes(c) ? subAt(i) : undefined;
    if (sub) {
      tokens.push({ kind: "sub", value: sub.body, end: sub.end, output: sub.output, process: c === "<" || c === ">" });
      i = glued = skipContinuations(command, sub.end);
      continue;
    }
    const start = i;
    const { word, quoted, literal, inexact, plain } = readWord();
    if (!literal && redirectFd.test(word) && "<>".includes(command[i] ?? "\0") && !processAt(command, i)) fd = word;
    else if (word || quoted) tokens.push({ kind: "word", value: word, quoted, literal, inexact, plain, start, end: i });
  }
  return tokens.flat();
}

// One simple command, with the operators before and after it ("" at either end).
// marked keeps literalDollar where words has the $ back; quoted: each word had quotes.
// captured: whether each sub's stdout is captured by the expansion.
// inexact: a word the shell may pass otherwise than read here (readWord's inexact); plain:
// every word is one bash passes as one, as read here (readWord's plain).
// redirects: in order and in marked form, kept out of words so none hides the verb.
// docs: the command's unquoted heredoc lines.
// A case arm's command is a segment of its own, with ) before it; its pattern is dropped.
// So is a function definition's head, so its body's commands are read as written;
// pastFunction marks every segment from the first head on.
type Segment = {
  // Offset after the separator: the two readings can disagree on how many segments precede it.
  end: number;
  start: number;
  subEnds: number[];
  words: string[];
  marked: string[];
  quoted: boolean[];
  verbatim: boolean[];
  subs: string[];
  captured: boolean[];
  docs: string[];
  before: string;
  after: string;
  redirects: Redirect[];
  streams: Redirect[]; // Includes heredocs, which are never paths or writes.
  unclosed: boolean | "heredoc";
  inexact: boolean;
  plain: boolean;
  pastFunction: boolean;
};

const armEnds = new Set([";;", ";&", ";;&"]);
const functionName = /^[^\s()<>;&|'"`$]+$/;

// How many words a function definition's head takes: NAME (), NAME() or function NAME [()].
function functionHead(words: string[], verbatim: boolean[]): number {
  const bare = (k: number, word: string | RegExp) =>
    !verbatim[k] && words[k] !== undefined && (typeof word === "string" ? words[k] === word : word.test(words[k]));
  const parens = (k: number) => (bare(k, "(") && bare(k + 1, ")") ? 2 : 0);
  const glued = (k: number) => bare(k, /^[^\s()<>;&|'"`$]+\($/) && bare(k + 1, ")");
  if (bare(0, "function") && bare(1, functionName)) return 2 + parens(2);
  if (bare(0, "function") && glued(1)) return 3;
  if (glued(0)) return 2;
  return bare(0, functionName) && parens(1) ? 3 : 0;
}

function segmentsOf(command: string, tag = "", split = false, tempBodies?: string[]): Segment[] {
  const out: Segment[] = [];
  let start: number | undefined;
  let subEnds: number[] = [];
  let words: string[] = [];
  let quoted: boolean[] = [];
  // Each word had quotes or a backslash: \( and "case" are text, not syntax.
  let verbatim: boolean[] = [];
  let subs: string[] = [];
  let captured: boolean[] = [];
  let docs: string[] = [];
  let redirects: Redirect[] = [];
  let before = "";
  let unclosed: Segment["unclosed"] = false;
  let inexact = false;
  let allPlain = true;
  // The case commands open; a header being read ("selector", then "in" once it has one);
  // whether an arm's pattern is being read, up to its ).
  let cases = 0;
  let header = "";
  let pattern = false;
  // Only reserved words and ( so far: the next word starts the command.
  const atStart = () => words.every((word, k) => !verbatim[k] && (shellPrefixes.has(word) || word === "("));
  let pastFunction = false;
  const flush = (op: string, end = command.length) => {
    const head = functionHead(words, verbatim);
    pastFunction ||= head > 0;
    words = words.slice(head);
    quoted = quoted.slice(head);
    verbatim = verbatim.slice(head);
    const paths = redirects.filter(({ op }) => op !== "<<");
    if (words.length || subs.length || docs.length || paths.length || unclosed) {
      const plain = words.map((word) => word.replaceAll(literalDollar, "$"));
      out.push({
        end,
        start: start ?? end,
        subEnds,
        words: plain,
        marked: words,
        quoted,
        verbatim,
        subs,
        captured,
        docs,
        before,
        after: op,
        streams: redirects,
        redirects: paths,
        unclosed,
        inexact,
        plain: allPlain,
        pastFunction,
      });
    }
    inexact = false;
    allPlain = true;
    start = undefined;
    subEnds = [];
    words = [];
    quoted = [];
    verbatim = [];
    subs = [];
    captured = [];
    docs = [];
    redirects = [];
    before = op;
  };
  let tokens: Token[];
  try {
    tokens = tokenize(command, tag, split, tempBodies);
  } catch (error) {
    if (!(error instanceof UncertainHeredoc)) throw error;
    unclosed = "heredoc";
    flush("");
    return out;
  }
  for (const token of tokens) {
    const bare = token.kind === "word" && !token.literal ? token.value : undefined;
    if (pattern && (token.kind === "word" || token.kind === "op")) {
      if (bare === ")") {
        pattern = false;
        before = ")";
        continue;
      }
      if (bare !== "esac") continue;
      pattern = false;
    }
    // case SELECTOR in, newlines allowed, the selector any word or substitution. A header
    // the guard cannot read leaves the rest unchecked rather than read as plain words.
    if (header === "in" && token.kind === "word" && bare === "in") {
      start ??= token.start;
      words.push("in");
      quoted.push(false);
      verbatim.push(false);
      flush(")", token.end);
      header = "";
      cases++;
      pattern = true;
      continue;
    }
    if (header && token.kind === "op") {
      if (token.op === "\n") continue;
      unclosed = true;
      header = "";
    } else if (header && (token.kind === "word" || token.kind === "sub")) header = "in";
    if (bare === "esac" && !words.length && cases) cases--;
    if (bare === "case" && atStart()) header = "selector";
    if (token.kind === "op" && cases && armEnds.has(token.op)) {
      flush(token.op, token.end);
      pattern = true;
    } else if (token.kind === "op") flush(token.op, token.end);
    else if (token.kind === "redirect") redirects.push(token);
    else if (token.kind === "unclosed") unclosed = true;
    else if (token.kind === "sub") {
      subs.push(token.value);
      subEnds.push(token.end);
      captured.push(!token.output);
      // A process substitution passes a path that is missing from words.
      if (token.process) allPlain = false;
    } else if (token.kind === "doc") docs.push(token.value);
    else {
      start ??= token.start;
      words.push(token.value);
      quoted.push(token.quoted);
      verbatim.push(token.literal);
      inexact ||= token.inexact;
      allPlain &&= token.plain;
    }
  }
  if (header) unclosed = true;
  flush("");
  return out;
}

const assign = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** What commandWords read past: wrappers, the last folder one moves to, and settings for bd or hc. */
type Dropped = { names: string[]; dir?: string; splitArgv?: string[][]; bdMigrate?: boolean; hcEnv?: true };

const bdMigrateVar = /^BD_ALLOW_(?:REMOTE_)?MIGRATE(?:\+?=|$)/;
const setsHcCore = (word: string) => /^HC_(SESSION|SOCKET)\+?=/.test(word);

// Only assignments before the program count, never the text of e.g. a bd comment or hc send.
function prefixAssignment(word: string, dropped?: Dropped): boolean {
  const hcEnv = setsHcCore(word);
  if (!hcEnv && (!word.includes("=") || !bdMigrateVar.test(word))) return assign.test(word);
  if (dropped) dropped[hcEnv ? "hcEnv" : "bdMigrate"] = true;
  return true;
}

// The folder a chdir option at words[i] names, as --chdir=DIR or the next word.
function chdirValue(words: string[], i: number): string {
  return words[i].includes("=") ? words[i].slice(words[i].indexOf("=") + 1) : (words[i + 1] ?? "");
}

// env -S splits arguments, not shell commands. Keep even an empty quoted word,
// and leave $ and backticks for a shell in the child argv, never the desk's env.
function splitEnv(value: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  let quote = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (!quote && word === undefined && ch === "#") break;
    if (!quote && (/\s/.test(ch) || value.startsWith("\\_", i))) {
      if (ch === "\\") i++;
      if (word !== undefined) words.push(word);
      word = undefined;
      continue;
    }
    if (!quote && value.startsWith("\\c", i)) break;
    word ??= "";
    if (ch === quote) quote = "";
    else if (!quote && (ch === "'" || ch === '"')) quote = ch;
    else if (ch === "\\" && i + 1 < value.length && (quote !== "'" || /['\\]/.test(value[i + 1]))) {
      const next = value[++i];
      word += next === "_" ? " " : (ansiEscapes[next] ?? next);
    } else word += ch;
  }
  if (word !== undefined) words.push(word);
  return words;
}

function skipEnv(words: string[], i: number, dropped?: Dropped): number {
  i++;
  while (i < words.length) {
    const word = words[i];
    if (word === "--") return i + 1;
    if (prefixAssignment(word, dropped)) {
      i++;
      continue;
    }
    if (!word.startsWith("-")) break;
    // In env -iC DIR, -C still takes DIR as its value.
    const option = word.replace(/^-[iv]+(?=[aCuS])/, "-");
    if (dropped && option.startsWith("-C")) dropped.dir = option.slice(2) || words[i + 1] || "";
    if (dropped && /^--chdir(?:=|$)/.test(option)) dropped.dir = chdirValue(words, i);
    const split = /^(?:-S(.+)?|--split-string(?:=(.*))?)$/s.exec(option);
    if (dropped && !dropped.splitArgv && split) {
      // Keep the old shell reading too when the two differ. In both, env inserts
      // the split arguments before the tail, which can supply the command itself.
      let next = i + 1;
      const value = split[1] ?? split[2] ?? words[next++] ?? "";
      const old = segmentsOf(value)[0]?.words ?? [];
      const argv = splitEnv(value);
      const same = old.length === argv.length && old.every((word, k) => word === argv[k]);
      dropped.splitArgv = (same ? [argv] : [old, argv]).map((args) => ["env", ...args, ...words.slice(next)]);
    }
    i++;
    if (["-a", "--argv0", "-u", "--unset", "-C", "--chdir", "-S", "--split-string", "--env0-from"].includes(option))
      i++;
  }
  return i;
}

function skipSudo(words: string[], i: number, dropped?: Dropped): number {
  i++;
  while (i < words.length) {
    const word = words[i];
    if (prefixAssignment(word, dropped)) {
      i++;
      continue;
    }
    if (!word.startsWith("-") || word === "-") break;
    const name = word.split("=")[0];
    if (dropped && (name === "-D" || name === "--chdir")) dropped.dir = chdirValue(words, i);
    i++;
    if (
      !word.includes("=") &&
      ["-u", "-g", "-h", "-p", "-C", "-D", "-T", "-R", "--user", "--group", "--host", "--chdir"].includes(name)
    )
      i++;
  }
  return i;
}

const shellPrefixes = new Set(["if", "then", "else", "elif", "while", "until", "do", "{", "!", "time"]);
const shellOptionWithValue = /^([-+][^-]*[oO]|--rcfile|--init-file)$/;
const wrappers: Record<string, string[]> = {
  exec: ["-a"],
  doas: ["-a", "-C", "-u"],
  pkexec: ["--user"],
  run0: [
    "-u",
    "--user",
    "-g",
    "--group",
    "-D",
    "--chdir",
    "--unit",
    "-p",
    "--property",
    "--description",
    "--slice",
    "--nice",
    "--setenv",
    "--machine",
    "--background",
  ],
  nohup: [],
  setsid: [],
  nice: ["-n", "--adjustment"],
  flock: ["-w", "--timeout", "--wait", "-E", "--conflict-exit-code", "--start", "--length"],
  stdbuf: ["-i", "--input", "-o", "--output", "-e", "--error"],
  ionice: ["-c", "--class", "-n", "--classdata", "-p", "--pid", "-P", "--pgid", "-u", "--uid"],
  watch: ["-n", "--interval", "-q", "--equexit", "-s", "--shotsdir"],
  timeout: ["-k", "--kill-after", "-s", "--signal"],
  xargs: [
    "-a",
    "--arg-file",
    "-d",
    "--delimiter",
    "-E",
    "-I",
    "-L",
    "-n",
    "--max-args",
    "-P",
    "--max-procs",
    "--process-slot-var",
    "-s",
    "--max-chars",
  ],
};

// The command bercail heavy runs, from the words after heavy: its --name may stand anywhere
// before the --.
function heavyWords(args: string[]): string[] {
  const end = args.includes("--") ? args.indexOf("--") : args.length;
  const words: string[] = [];
  for (let i = 0; i < end; i++)
    if (args[i] === "--name") i++;
    else if (!args[i].startsWith("--name=")) words.push(args[i]);
  return [...words, ...args.slice(end + 1)];
}

// The command that bercail heavy, sandbox DIR -- or scratch run runs, from the words after
// bercail; undefined for its other commands. sandbox's scratch HOME stops no push or merge.
function bercailRuns(args: string[]): string[] | undefined {
  if (args[0] === "heavy") return heavyWords(args.slice(1));
  if (args[0] !== "sandbox" && !(args[0] === "scratch" && args[1] === "run")) return undefined;
  return args.slice(args[2] === "--" ? 3 : 2);
}

// The words that bercail heavy, sandbox and scratch run start, one inside another too; WORDS
// for any other command.
function unwrapped(words: string[]): string[] {
  const run = basename(words[0] ?? "") === "bercail" ? bercailRuns(words.slice(1)) : undefined;
  return run ? unwrapped(run) : words;
}

// gh, op and entire can skip empty words (gh "" pr merge runs pr merge).
const withoutEmpties = (words: string[]) => words.filter((word) => word !== "");

// DROPPED, when given, gets what it read past.
function commandWords(words: string[], dropped?: Dropped): string[] {
  let i = 0;
  while (i < words.length) {
    const word = words[i];
    if (prefixAssignment(word, dropped)) {
      i++;
      continue;
    }
    if (shellPrefixes.has(word)) {
      i++;
      if (word === "time" && words[i] === "-p") i++;
      continue;
    }
    const name = basename(word);
    if (Object.hasOwn(wrappers, name)) {
      dropped?.names.push(name);
      let watchExec = false;
      i++;
      while (i < words.length && words[i].startsWith("-")) {
        if (dropped && name === "run0" && /^(-D|--chdir)(=|$)/.test(words[i])) dropped.dir = chdirValue(words, i);
        const option = words[i++];
        if (option === "--") break;
        // In xargs -rn 1, only the last flag can take the next word.
        let flag = option;
        if (name === "xargs") flag = option.replace(/^-[0oprtx]+(.)$/, "-$1");
        if (name === "flock") flag = option.replace(/^-[xsenouF]+([wE])$/, "-$1");
        if (name === "watch") {
          watchExec ||= option === "--exec" || /^-[^-nqs]*x/.test(option);
          flag = option.replace(/^-[^-nqs]+([nqs])$/, "-$1");
        }
        if (wrappers[name].includes(flag)) i++;
      }
      // watch joins the command for a shell unless -x. flock only does so for FILE -c SCRIPT.
      if (name === "watch" && !watchExec) return ["sh", "-c", words.slice(i).join(" ")];
      if (name === "flock") {
        i++; // The lock file.
        if (words[i] === "-c" || words[i] === "--command") return ["sh", "-c", words[i + 1] ?? ""];
      }
      if (name === "timeout") i++; // The duration precedes the command.
      continue;
    }
    if (name === "command") {
      dropped?.names.push(name);
      i++;
      if (words[i] === "-p" || words[i] === "--") i++;
      continue;
    }
    if (name === "env") {
      dropped?.names.push(name);
      i = skipEnv(words, i, dropped);
      continue;
    }
    if (name === "sudo") {
      dropped?.names.push(name);
      i = skipSudo(words, i, dropped);
      continue;
    }
    // bercail heavy, sandbox or scratch run, or bash bin/bercail heavy: it runs the command as it is.
    // Only as a shell's file, a path: never a -c script that ends in /bercail.
    let at = i;
    if (["bash", "sh"].includes(name)) {
      at++;
      while (/^[-+]/.test(words[at] ?? "") && !/^[-+][^-]*c/.test(words[at]))
        at += shellOptionWithValue.test(words[at]) ? 2 : 1;
      if (!/^[\w./~${}-]+$/.test(words[at] ?? "")) break;
    }
    const run = basename(words[at] ?? "") === "bercail" ? bercailRuns(words.slice(at + 1)) : undefined;
    if (run) {
      dropped?.names.push(words[at + 1]);
      words = run;
      i = 0;
      continue;
    }
    break;
  }
  return words.slice(i);
}

const gitValue = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--exec-path",
  "--shallow-file",
]);

// Only a bare builtin's sole --help: no aliases, selectors, wrappers or flag values.
const gitHelpBuiltins = new Set([
  "add",
  "commit",
  "push",
  "restore",
  "clean",
  "rm",
  "mv",
  "merge",
  "rebase",
  "reset",
  "checkout",
  "switch",
  "branch",
  "tag",
  "config",
  "init",
  "worktree",
]);

const staticArg = /^[\w./-]+$/;

// entire's built-in commands (entire agent-help --json), and the Brain and Graph plugins.
const entireCommands = new Set(
  "activity agent agent-help api auth checkpoint cp checkpoints clean cluster configure disable dispatch doctor enable help labs login logout org plugin project recap repo search service-account session sessions status trail version why brain graph".split(
    " ",
  ),
);

// strict: no backslash anywhere in the command, and (the caller's check) no redirect to a file.
// entire's help needs neither.
function cliHelp(words: string[], strict: boolean, graphiteAliases: readonly string[] | undefined): boolean {
  const name = basename(words[0]);
  // entire's own commands, Brain and Graph parse flags anywhere: a last --help with no flag
  // before it, which could take it as a value, prints help. So does -h, on entire's own
  // commands run as entire itself (none of them gives -h another meaning), and on the Brain
  // and Graph commands the guard lists, setup aside. Another plugin is its own program. A
  // Brain or Graph setup or spend command reads as itself, help or not: one that ignores the
  // flag would set up or spend for real, and agent-help lists no plugin command (bercail-2zui).
  if (/^entire(-brain|-graph)?$/.test(name)) {
    const last = words.at(-1);
    const call = pluginCall([name, ...words.slice(1)]);
    if (call && ["setup", "localSetup", "spend"].includes(pluginKind.get(call.key) ?? "")) return false;
    const shortHelp = call ? pluginKind.has(call.key) && pluginCallKind(call) !== "setup" : words[0] === "entire";
    return (
      words.length > 2 &&
      (name !== "entire" || entireCommands.has(words[1])) &&
      (last === "--help" || (last === "-h" && shortHelp)) &&
      words.slice(1, -1).every((word) => !word.startsWith("-"))
    );
  }
  // gh finds its own commands before an alias or extension of the same name (gh alias set
  // refuses one, and gh skips one in its config). Under pr, a name gh lacks may be a shell alias.
  if (words[0] === "gh")
    return strict && words.length === 4 && ghHelpCommands.has(`${words[1]} ${words[2]}`) && words[3] === "--help";
  if (strict && words[0] === "bercail" && words.length === 4 && words[1] === "web" && words[2] === "restart")
    return ["--help", "-h"].includes(words[3]);
  if (!strict || words.length !== 3) return false;
  // A git builtin prints its usage for a sole -h too (gitcli(7)); Graphite documents only --help.
  if (name === "git") return ["--help", "-h"].includes(words[2]) && gitHelpBuiltins.has(words[1]);
  if (name === "bercail" && words[1] === "catch-up") return ["--help", "-h"].includes(words[2]);
  if (words[2] !== "--help") return false;
  // Both the launcher and the compiled CLI take a bare cleanup --help.
  if (name === "bercail") return words[1] === "cleanup";
  // Graphite expands aliases before parsing help, even aliases named submit or merge.
  return (
    name === "gt" &&
    ["create", "modify", "submit", "merge"].includes(words[1]) &&
    graphiteAliases !== undefined &&
    !graphiteAliases.includes(words[1])
  );
}

// gh's own commands the guard asks about or refuses.
const ghHelpCommands = new Set([
  "pr create",
  "pr merge",
  "pr checkout",
  "release create",
  "release edit",
  "release delete",
  "release upload",
  "release delete-asset",
  "repo sync",
]);

// Flags of gt submit that take no value, so none can take --dry-run as its own.
const gtDryRunFlags = new Set(["--dry-run", "--stack", "-s", "--no-stack", "--no-interactive", "--no-edit", "--draft"]);

// A push that sends nothing: git push -n or --dry-run, or gt submit --dry-run, with only
// flags that take no value, after no global option. gt submit needs the alias proof cliHelp
// does. It still runs the pre-push hook or Graphite's checks, so read-only roles may not.
function dryRun(words: string[], graphiteAliases: readonly string[] | undefined): boolean {
  const [name, sub, ...args] = words;
  if (name === "git" && sub === "push")
    return (
      args.some((arg) => arg === "-n" || arg === "--dry-run") &&
      args.every((arg) => !arg.startsWith("-") || deskPushFlags.has(arg))
    );
  return (
    name === "gt" &&
    sub === "submit" &&
    args.includes("--dry-run") &&
    args.every((arg) => gtDryRunFlags.has(arg)) &&
    graphiteAliases !== undefined &&
    !graphiteAliases.includes(sub)
  );
}

// 2>&1 and the like only point one stream at another. Any other redirect opens a file, and
// {name}>&1 sets $name, HOME and XDG_CONFIG_HOME included.
function fdOnly(redirects: Redirect[]): boolean {
  return redirects.every(
    ({ fd, op, target }) => /^\d*$/.test(fd) && ["<&", ">&"].includes(op) && /^\d+$/.test(target ?? ""),
  );
}

// Text filters a help may pipe to: each only reads its input and the files it names, so
// it cannot change Graphite's aliases while gt reads them. Require literal arguments,
// so a shell expansion cannot change what the filter receives.
const pipeFilters = new Set(["grep", "egrep", "fgrep", "head", "tail", "wc", "cat"]);
// sed only to print a line range (sed -n 1,80p): no script that writes.
function sedPrint(words: string[]): boolean {
  return words.length === 3 && words[0] === "sed" && words[1] === "-n" && /^\d+(,\d+)?p$/.test(words[2]);
}
function pipeFilter(segment: Segment | undefined): boolean {
  return (
    segment !== undefined &&
    (pipeFilters.has(segment.words[0]) || sedPrint(segment.words)) &&
    !segment.verbatim[0] &&
    !segment.subs.length &&
    !segment.unclosed &&
    segment.marked.every((word) => !/[$`]/.test(word)) &&
    segment.words.every((word, k) => segment.quoted[k] || !["(", ")", "{", "}"].includes(word))
  );
}

// The proof for help and dry runs goes when the command could change the alias file; what
// each alias runs, as read before the command, stays to expand gt with.
export function graphiteInput(): Pick<GuardInput, "graphiteAliases" | "graphiteAliasRuns"> {
  const runs = readGraphiteAliases();
  return { graphiteAliases: runs && [...runs.keys()], graphiteAliasRuns: runs };
}

function readGraphiteAliases(): ReadonlyMap<string, readonly string[]> | undefined {
  const home = process.env.HOME;
  if (!home || !isAbsolute(home)) return undefined;
  const config = process.env.XDG_CONFIG_HOME ?? join(home, ".config");
  if (!isAbsolute(config)) return undefined;
  try {
    const path = join(config, "graphite/aliases");
    if (!statSync(path).isFile()) return undefined;
    const lines = readFileSync(path, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
    return new Map(lines.map((line) => line.split(/\s+/)).map(([name, ...runs]) => [name, runs]));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? new Map() : undefined;
  }
}

type GitCall = {
  sub: string;
  uncertainSub: boolean;
  args: string[];
  dir: string | undefined;
  config: string[];
  global: string[];
};

// dir is undefined when --git-dir or --work-tree point git somewhere the guard cannot place.
function parseGit(words: string[], cwd: string | undefined): GitCall | undefined {
  if (words[0] !== "git") return undefined;
  let i = 1;
  let dir = cwd;
  const config: string[] = [];
  let sub = "";
  let uncertainSub = false;
  while (i < words.length) {
    const word = words[i];
    // Options consume their values below. A substitution before or in the
    // subcommand may print nothing: git -C $(pwd) $(true) push.
    if (!word.startsWith("-")) {
      sub = word.replaceAll(subWord, "");
      uncertainSub ||= sub !== word;
      if (sub || !word) break;
      i++;
      continue;
    }
    if (word === "--") {
      i++;
      sub = words[i] ?? "";
      break;
    }
    const eq = word.indexOf("=");
    const name = eq > 0 ? word.slice(0, eq) : word;
    const value = eq > 0 ? word.slice(eq + 1) : words[i + 1];
    if (name === "-C") {
      if (eq < 0) i++;
      if (value) dir = placeIn(dir, value);
      i++;
      continue;
    }
    if (name === "--git-dir" || name === "--work-tree") dir = undefined;
    if (name === "-c" || name === "--config-env") config.push((value ?? "").split("=")[0]);
    if (gitValue.has(name) && eq < 0) i++;
    i++;
  }
  return { sub, uncertainSub, args: words.slice(i + 1), dir, config, global: words.slice(1, i) };
}

function shortCluster(word: string): string | undefined {
  if (!/^-[^-]/.test(word)) return undefined;
  return word.slice(1);
}

function hasNoVerify(sub: string, args: string[]): boolean {
  return args.some((arg) => {
    if (arg === "--no-verify" || arg.startsWith("--no-verify=")) return true;
    if (sub !== "commit") return false;
    if (arg === "-n") return true;
    const cluster = shortCluster(arg);
    return cluster !== undefined && cluster.includes("n");
  });
}

type PushFacts = {
  force: boolean;
  mirror: boolean;
  deleteMain: boolean;
  plus: boolean;
  /** The remote it names, if any. */
  remote?: string;
  refspecs: string[];
  deleted: string[];
  tags: boolean;
  /** --all, --branches, or a glob refspec: main may be among what it pushes. */
  every: boolean;
};

// A desk's restack, as Shep publishes it (bercail-i5dx): exactly
// --force-with-lease=refs/heads/<branch>:<old hash> <remote> <new hash>:refs/heads/<branch>.
const leaseFlag = /^--force-with-lease=(refs\/heads\/[\w./-]+):([0-9a-f]{40}|[0-9a-f]{64})$/;
const leaseSpec = /^([0-9a-f]{40}|[0-9a-f]{64}):(refs\/heads\/[\w./-]+)$/;
type Restack = { remote: string; spec: string; lease: { ref: string; old: string } };

function restackOf(args: string[]): Restack | undefined {
  const [flag = "", remote = "", spec = "", ...more] = args;
  const lease = leaseFlag.exec(flag);
  if (!lease || more.length || !remoteName.test(remote) || leaseSpec.exec(spec)?.[2] !== lease[1]) return undefined;
  return { remote, spec, lease: { ref: lease[1], old: lease[2] } };
}

// A delete of landed CI refs (bercail-zhus): exactly --force-with-lease=<ref>:<commit>
// for each ref, then <remote> and :<ref> for each, in the same order, every ref under
// refs/heads/bercail-land/, where only land's CI pushes go; or of one leftover branch, never
// main or master, the same way (bercail-7xzt). pinLandDeletes checks each.
const landRef = /^refs\/heads\/bercail-land\/[\w./-]+$/;
type LandDeletes = { remote: string; deletes: { ref: string; old: string }[] };

function landDeletesOf(args: string[]): LandDeletes | undefined {
  const deletes: { ref: string; old: string }[] = [];
  let i = 0;
  for (; args[i]?.startsWith("--force-with-lease="); i++) {
    const lease = leaseFlag.exec(args[i]);
    if (!lease || isMainRef(lease[1])) return undefined;
    deletes.push({ ref: lease[1], old: lease[2] });
  }
  if (deletes.length > 1 && !deletes.every((d) => landRef.test(d.ref))) return undefined;
  const [remote = "", ...specs] = args.slice(i);
  if (!deletes.length || !remoteName.test(remote) || specs.length !== deletes.length) return undefined;
  if (specs.some((spec, n) => spec !== `:${deletes[n].ref}`)) return undefined;
  if (new Set(deletes.map((d) => d.ref)).size !== deletes.length) return undefined;
  return { remote, deletes };
}

function pushFacts(args: string[]): PushFacts {
  let forceFlag = false;
  let mirrorFlag = false;
  let deleting = false;
  let plus = false;
  let tags = false;
  let every = false;
  const deleted: string[] = [];
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith("-")) {
      if (arg === "--force" || arg === "-f" || arg.startsWith("--force")) forceFlag = true;
      if (arg === "--mirror") mirrorFlag = true;
      if (arg === "--tags" || arg === "--follow-tags") tags = true;
      if (arg === "--all" || arg === "--branches") every = true;
      if (arg === "--delete" || arg === "-d") deleting = true;
      if (arg.startsWith("--delete=")) deleted.push(arg.slice("--delete=".length));
      const cluster = shortCluster(arg);
      if (cluster?.includes("f")) forceFlag = true;
      if (cluster?.includes("d")) deleting = true;
      if (arg === "-o" || arg === "--push-option" || arg === "--repo" || arg === "--receive-pack" || arg === "--exec")
        i++;
      continue;
    }
    positionals.push(arg);
  }
  const first = positionals[0];
  const firstIsRef =
    first !== undefined &&
    (first.includes(":") || first.startsWith("+") || first.startsWith("refs/") || first === "HEAD" || isMainRef(first));
  const listed = first === undefined ? [] : firstIsRef ? positionals : positionals.slice(1);
  // With --delete, git deletes every ref listed, wherever the flag stands.
  const refspecs = deleting ? [] : listed;
  if (deleting) deleted.push(...listed);
  for (const spec of refspecs) {
    if (spec.startsWith("+")) plus = true;
    if (spec.includes("*")) every = true;
    // :<ref> pushes nothing to <ref>: a delete.
    const bare = spec.replace(/^\+/, "");
    if (bare.startsWith(":")) deleted.push(bare.slice(1));
  }
  const remote = first === undefined || firstIsRef ? undefined : first;
  return {
    force: forceFlag,
    mirror: mirrorFlag,
    deleteMain: deleted.some(isMainRef),
    plus,
    remote,
    refspecs,
    deleted,
    tags,
    every,
  };
}

// Count the literal text before a script or flag. A split changes the word count,
// and a runner can quote the words again, but neither changes that text.
const wordLength = (word: string) => word.replaceAll(subWord, "").replaceAll(" ", "").length;
const wordOffset = (words: string[], index: number) =>
  words.slice(0, index).reduce((n, word) => n + wordLength(word), 0);

// Without -s the first operand names a file. With -c, stdin is data either way.
function readsStdin(words: string[]): boolean {
  if (!["bash", "sh", "dash"].includes(basename(words[0] ?? ""))) return false;
  let stdin = false;
  let i = 1;
  while (i < words.length && /^[-+]/.test(words[i])) {
    const option = words[i++];
    if (option === "--" || option === "-") break;
    if (["--help", "--version", "--command"].includes(option)) return false;
    if (/^[-+][^-]/.test(option)) {
      if (option.includes("c") || /^-[^-]*n/.test(option)) return false;
      if (option.includes("s")) stdin = option.startsWith("-");
    }
    if (shellOptionWithValue.test(option)) i++;
  }
  return stdin || i === words.length;
}

// Only a direct, literal producer whose stdout still goes into this pipe.
function pipeScript(producer: Segment | undefined): string | undefined {
  if (!producer?.plain || producer.subs.length || producer.unclosed || producer.after !== "|") return;
  if (!redirectedFd(producer.streams, "1", "pipe", () => undefined)) return;
  const [cmd, ...args] = producer.words;
  if (args[0]?.startsWith("-")) return;
  if (cmd === "echo" && !args.some((word) => word.includes("\\"))) return args.join(" ");
  if (cmd !== "printf") return;
  const [format, ...values] = args;
  if (format === "%s") return values.join("");
  const text = format?.replaceAll("\\n", "\n");
  if (text === "%s\n") return values.join("\n");
  if (text && !/[%\\]/.test(text)) return text;
}

function shellScripts(
  words: string[],
  noteData?: (offset: number) => void,
): { script: string; offset: number; policyOnly?: boolean; unknownDir?: boolean }[] {
  const cmd = words[0];
  // An action word can be a pattern (-name -exec). Check every possible start rather
  // than miss the next action, even if that means checking text passed to echo.
  if (cmd === "find") {
    const scripts = [];
    for (let i = 1; i < words.length; i++) {
      const action = words[i];
      if (!/^-(exec|ok)(dir)?$/.test(action)) continue;
      let end = i + 1;
      while (end < words.length && words[end] !== ";") {
        if (words[end] === "+" && words[end - 1] === "{}" && action.startsWith("-exec")) break;
        end++;
      }
      scripts.push({
        script: argvText(words.slice(i + 1, end)),
        offset: wordOffset(words, i + 1),
        unknownDir: action.endsWith("dir"),
      });
    }
    return scripts;
  }
  // Login su changes to the target home. A lone dash selects login only as the first operand, even after --.
  if (cmd === "su") {
    let login = false;
    let first: string | undefined;
    let command: { script: string; offset: number } | undefined;
    for (let i = 1; i < words.length; i++) {
      const word = words[i];
      if (word === "--") {
        first ??= words[i + 1];
        break;
      }
      if (word === "-" || !word.startsWith("-")) first ??= word;
      login ||= word === "--login" || /^-[fmpPT]*l/.test(word);
      const prefix = /^(--(?:session-)?command=|-[flmpPT]*c)/.exec(word)?.[0];
      if (prefix && (prefix.endsWith("=") || prefix.length < word.length))
        command = { script: word.slice(prefix.length), offset: wordOffset(words, i) + prefix.length };
      else if (prefix || word === "--command" || word === "--session-command") {
        i++;
        command = { script: words[i] ?? "", offset: wordOffset(words, i) };
      } else if (
        ["-s", "--shell", "-g", "--group", "-G", "--supp-group", "-w", "--whitelist-environment"].includes(word)
      )
        i++;
    }
    return command ? [{ ...command, unknownDir: login || first === "-" }] : [];
  }
  // script's log file can precede the shell command.
  if (cmd === "script")
    for (let i = 1; i < words.length && words[i] !== "--"; i++) {
      const word = words[i];
      if (word.startsWith("--command=")) return [{ script: word.slice(10), offset: wordOffset(words, i) + 10 }];
      if (word === "--command" || shortCluster(word)?.includes("c"))
        return words.slice(i + 1, i + 2).map((script) => ({ script, offset: wordOffset(words, i + 1) }));
    }
  // eval joins its words with spaces and runs that, after an optional --.
  if (cmd === "eval") {
    const start = words[1] === "--" ? 2 : 1;
    const script = words.slice(start).join(" ");
    return script ? [{ script, offset: wordOffset(words, start) }] : [];
  }
  if (cmd !== "bash" && cmd !== "sh" && cmd !== "dash") return [];
  // Which word is -c's script turns on options bash and dash read apart (-o's value, bash's
  // -noprofile, +c), so once an option holds a c, each word that is no option is checked.
  const args = words.slice(1);
  const command = (word: string) => word === "--command" || (/^[-+][^-]/.test(word) && word.includes("c"));
  if (!args.some(command)) return [];
  // Keep checking every candidate. When we can place the -c operand, option values
  // before it and positional data after it are not additional scripts to approve.
  let operand = 0;
  let hasCommand = false;
  while (operand < args.length && /^[-+]/.test(args[operand])) {
    const option = args[operand++];
    if (option === "--" || option === "-") break;
    hasCommand ||= command(option);
    if (shellOptionWithValue.test(option)) operand++;
  }
  const end = args.findIndex((word) => word === "--" || word === "-");
  const after = end < 0 ? [] : args.slice(end + 1);
  const candidates = new Set([...args.filter((word) => !/^[-+]/.test(word)), ...after]);
  const offsets = new Map<string, number>();
  let offset = wordLength(cmd);
  args.forEach((word, i) => {
    // Check identical text once, but remember every position where it was only data.
    if (hasCommand && i !== operand && word) noteData?.(offset);
    if (i === operand || !offsets.has(word)) offsets.set(word, offset);
    offset += wordLength(word);
  });
  return [...candidates].map((script) => ({
    script,
    offset: offsets.get(script)!,
    policyOnly: hasCommand && script !== args[operand],
  }));
}

// raw from the program words starts with, empty words included, when commandWords dropped
// only those and a prefix (an assignment, a wrapper); whole when it dropped no prefix.
function emptiesKept(raw: string[], words: string[]): { words: string[]; whole: boolean } | undefined {
  for (let k = 0; k < raw.length; k++) {
    const rest = raw.slice(k);
    const kept = rest.filter((word) => word !== "");
    const read = words.filter((word) => word !== "");
    if (
      rest[0] !== "" &&
      kept.length === read.length &&
      kept.every((word, j) => word === read[j] || (j === 0 && basename(word) === words[0]))
    )
      return { words: [words[0], ...rest.slice(1)], whole: k === 0 };
  }
  return undefined;
}

// An empty word names no command: gh "" pr merge runs pr merge.
function plainWords(words: string[]): string[] {
  return words.filter((word) => word !== "" && !word.startsWith("-"));
}

// Strip repo selectors for command recognition, but never lend them cwd's trust.
function forgeCall(words: string[], cwd: string | undefined) {
  const indices: number[] = [];
  const selectors = ["-R", "--repo", "--hostname", "--host", "-C", "--cwd", "--directory"];
  const out: string[] = [];
  let dir = cwd;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (selectors.includes(word.split("=")[0])) {
      dir = undefined;
      if (!word.includes("=")) i++;
    } else if (/^-R.+/.test(word)) {
      dir = undefined;
    } else {
      indices.push(i);
      out.push(word);
    }
  }
  return { words: out, dir, indices };
}

function isForgeMerge(words: string[]): boolean {
  const plain = plainWords(words);
  if (words[0] === "gt") return plain[1] === "merge";
  if (words[0] !== "gh") return false;
  if (plain[1] !== "api") return (plain[1] === "pr" || plain[1] === "stack") && plain[2] === "merge";
  const { writes, endpoint, fields } = ghApiRequest(words);
  return (
    writes &&
    (/\/pulls\/\d+\/merge(?:-async)?\/?$/.test(endpoint) ||
      (/(?:^|\/)graphql\/?$/.test(endpoint) && fields.some(ghMergeQuery)))
  );
}

// Graphite's own other names for create, modify, submit and merge: its short forms, and the
// noun-verb names gt 1.8.7 still runs with a rename notice, or its docs list.
const gtNames = new Map([
  ["c", "create"],
  ["m", "modify"],
  ["s", "submit"],
  ["mg", "merge"],
  ["branch create", "create"],
  ["downstack merge", "merge"],
  ["commit create", "modify"],
  ["commit amend", "modify"],
  ["branch edit", "modify"],
  ["branch submit", "submit"],
  ["stack submit", "submit"],
  ["upstack submit", "submit"],
  ["downstack submit", "submit"],
]);
// Graphite's default alias, which holds until its alias file names ss.
const gtDefaultAliases = new Map([["ss", ["submit", "--stack"]]]);

// Where gt's command may be past from: the first word that is no option and, as long as each
// one found may be the value of an option before it (--cwd /work s), the next one too.
function gtCommandAt(words: string[], from = 0): number[] {
  const at: number[] = [];
  for (let k = from + 1; k < words.length; k++) {
    if (!words[k] || words[k].startsWith("-")) continue;
    at.push(k);
    if (!/^-[^=]*$/.test(words[k - 1])) break;
  }
  return at;
}

// gt's words each way it may run them: as written, then with an alias replaced by what it
// runs, each also with its command, by Graphite's full name for it, put first.
function gtRuns(words: string[], aliases: ReadonlyMap<string, readonly string[]> | undefined): string[][] {
  const expanded = gtCommandAt(words).flatMap((at) =>
    [aliases?.get(words[at]), gtDefaultAliases.get(words[at])].flatMap((alias) =>
      alias ? [[...words.slice(0, at), ...alias, ...words.slice(at + 1)]] : [],
    ),
  );
  return [words, ...expanded].flatMap((run) => {
    const names = gtCommandAt(run).flatMap((at) => [
      gtNames.get(run[at]) ?? run[at],
      ...gtCommandAt(run, at).flatMap((next) => gtNames.get(`${run[at]} ${run[next]}`) ?? []),
    ]);
    return [run, ...[...new Set(names)].map((name) => ["gt", name, ...run.slice(1)])];
  });
}

function forgePublish(words: string[]): "commit" | "push" | undefined {
  const plain = plainWords(words);
  if (words[0] === "gt") {
    if (["create", "modify"].includes(plain[1])) return "commit";
    if (plain[1] === "submit") return "push";
  }
  if (["gh", "origin"].includes(words[0])) {
    if (plain[1] === "pr" && plain[2] === "create") return "push";
    if (plain[1] === "stack" && plain[2] === (words[0] === "gh" ? "submit" : "push")) return "push";
  }
  return undefined;
}

// What an entire command does: a read, a publish like gh pr create, a trail
// write like gh pr edit, or one that is the person's (bercail-znd's classes,
// starting from `entire agent-help`).
// trail: a trail write on entire.com that pushes no git ref (create --no-branch, update).
// repo: a repository created, or access to one granted, which only the person's Allow runs.
// autoMergeDefault: a create or link whose change could take the repository's auto-merge default.
type EntireKind =
  | "read"
  | "push"
  | "write"
  | "trail"
  | "ask"
  | "merge"
  | "approve"
  | "person"
  | "destroy"
  | "repo"
  | "autoMergeDefault"
  | BrainKind;
// Brain and Graph (bercail-shr): a local index rebuild, a repository memory, a
// model call on the person's tokens, setup, sync or background work, and a local
// setup change that spends and uploads nothing, which the person may allow (bercail-a18pj).
type BrainKind = "refresh" | "remember" | "spend" | "setup" | "localSetup";

// entire's flags that take a value, so the value is not read as a subcommand.
const entireValueFlags = new Set(
  [
    "--context --project --repo --branch --base --body --intent --title --type --status --priority --assignee",
    "--add-assignee --remove-assignee --branch-action --idempotency-key --trail --severity --cursor",
    "--limit -n --freshness --message -m --session --commit --checkpoint -c --line --from --cluster",
    "--agent --model --head",
  ]
    .join(" ")
    .split(" "),
);

function entirePath(words: string[]): string[] {
  const path: string[] = [];
  for (let i = 1; i < words.length && words[i] !== "--"; i++) {
    if (!words[i].startsWith("-")) path.push(words[i]);
    else if (entireValueFlags.has(words[i])) i++;
  }
  return path;
}

// The same words as cobra reads them when each flag bercail does not know takes a
// value: it eats the next word, so `entire --verbose status trail merge` runs
// trail merge. undefined when that reading is no different. agent-help's own flags
// (--json, --help) take no value, nor does entire 0.14.1's --no-auto-merge.
function entireValueReading(words: string[]): string[] | undefined {
  const out = [words[0]];
  let eaten = false;
  let named = false;
  for (let i = 1; i < words.length; i++) {
    const word = words[i];
    out.push(word);
    if (word === "--" || (word === "agent-help" && !named)) return eaten ? [...out, ...words.slice(i + 1)] : undefined;
    if (!word.startsWith("-")) named = true;
    if (entireValueFlags.has(word)) {
      if (i + 1 < words.length) out.push(words[++i]);
    } else if (word !== "--no-auto-merge" && /^(--[^=]+|-[^-=])$/.test(word) && i + 1 < words.length) {
      i++;
      eaten = true;
    }
  }
  return eaten ? out : undefined;
}

// entire trail merge [<trail>] that both readings agree on: before merge, only
// flags with a value bercail knows, and no --force.
function plainTrailMerge(words: string[]): boolean {
  const lead: string[] = [];
  let i = 1;
  for (; i < words.length && lead.length < 2; i++) {
    if (!words[i].startsWith("-")) lead.push(words[i]);
    else if (entireValueFlags.has(words[i])) i++;
    else if (!/^-[^=]+=/.test(words[i])) return false;
  }
  const end = words.indexOf("--");
  const flags = end < 0 ? words : words.slice(0, end);
  return lead.join(" ") === "trail merge" && !flags.some((word) => word === "--force" || word.startsWith("--force="));
}

// No --help or --dry-run shortcut: a string flag takes the next word as its
// value, so `trail approve 3 -m --help` is a real approval.
const entireAliases: Record<string, string> = { cp: "checkpoint", checkpoints: "checkpoint", sessions: "session" };

// The leaves of entire's commands that only read, where their siblings change something
// (entire agent-help, 0.13.5). A leaf's next words are its arguments.
const entireReadLeaves = [
  "auth status",
  "auth contexts",
  "agent list",
  "cluster list",
  "org list",
  "org get",
  "org grant list",
  "org invite list",
  "org team list",
  "org team member list",
  "project list",
  "project invite list",
  "project get",
  "project grant list",
  "project agent list",
  "project agent run list",
  "project agent run show",
  "service-account list",
  "service-account get",
  "service-account bindings",
  "service-account grants",
  "service-account providers",
  "service-account secret list",
  "repo view",
  "repo list",
  "repo mirror list",
  "repo grant list",
  "repo invite list",
  "repo protection list",
  "repo visibility get",
  "trail comment list",
  "trail comment show",
  "trail attachment list",
].map((leaf) => leaf.split(" "));

// The words, compared one by one: `entire "org get"` is no org get.
function readLeaf(path: string[]): boolean {
  return entireReadLeaves.some((leaf) => leaf.every((word, i) => path[i] === word));
}

// Brain's and Graph's flags that take a value. A set of their own, so Brain's
// --path does not change how a trail command parses.
const pluginValueFlags = new Set(
  [
    "--path --kind --locus --k --source --query --dir --output -o --test --setup --report --graph-binary",
    "--agent-command --profile-json --entire-binary --branch --agent --model --limit -n --number --session",
    "--scope --format --profile --cache-dir --after --before --concept --sessions --max-bytes --effort",
  ]
    .join(" ")
    .split(" "),
);

// Subcommands by dotted path. A group's next word is its subcommand; a leaf's
// next words are its arguments. A group alone prints its help. A flag before a
// subcommand leaves it unknown: cobra takes an unknown flag's next word as its
// value, so `entire-brain --workspace status setup` runs setup.
const pluginGroups = new Set(
  "brain graph brain.inspect brain.entities brain.memories brain.memories.storage brain.patterns brain.patterns.skills brain.webhook brain.docs brain.config brain.workspace brain.workspace.patterns brain.memory brain.refresh".split(
    " ",
  ),
);
const pluginKinds: [EntireKind, string, string][] = [
  [
    "read",
    "brain",
    ". version agent-guide capabilities overview brief query search vsearch get multi-get recall status stats doctor verify path show review help inspect inspect.blame inspect.boundaries inspect.changes inspect.code inspect.context inspect.dead-code inspect.graph-schema inspect.impact inspect.query-graph inspect.regressions inspect.search-graph inspect.snippet inspect.tests inspect.trace-path entities entities.history entities.show memories memories.list memories.status memories.tree memories.global memories.vitality memories.map memories.storage memories.storage.status patterns patterns.status webhook webhook.status webhook.events docs docs.extract docs.formats config config.show config.path workspace workspace.list workspace.query workspace.search workspace.get workspace.vsearch workspace.inspect workspace.review memory memory.status memory.jobs",
  ],
  [
    "refresh",
    "brain",
    "refresh refresh.delta refresh.history refresh.index refresh.seed refresh.sessions entities.backfill patterns.refresh repair memory.rebuild memory.repair memory.reconcile memory.retry",
  ],
  [
    "spend",
    "brain",
    "distill patterns.verify patterns.skills.form memories.outline memory.abstract memory.configure workspace.patterns.verify",
  ],
  ["remember", "brain", "remember memories.retract"],
  ["localSetup", "brain", "workspace.add workspace.remove disconnect"],
  [
    "setup",
    "brain",
    "setup add connect memories.sync memories.import memories.gc memories.reclassify memories.storage.migrate memory.push-work memory.notify watch workspace.watch workspace.create workspace.refresh stop start reset config.init init daemon-reregister init-agents publish bundle webhook.test viz dash",
  ],
  [
    "read",
    "graph",
    ". query neighbors impact def explain symbols edges snapshot snapshot-query commit diff checkpoint health doctor version capabilities context store agent-guide stats verify help",
  ],
  ["refresh", "graph", "index"],
  ["setup", "graph", "setup"],
];
const pluginKind = new Map(
  pluginKinds.flatMap(([kind, name, paths]) =>
    paths.split(" ").map((path) => [path === "." ? name : `${name}.${path}`, kind] as const),
  ),
);

type PluginCall = { key: string; flags: Map<string, { value: string; index: number }> };

// entire brain …, entire graph …, or the plugin binary itself (entire-brain …):
// the subcommand's dotted path and the flags it was given.
function pluginCall(words: string[]): PluginCall | undefined {
  let args: string[] | undefined;
  let key = /^entire-(brain|graph)$/.exec(words[0])?.[1];
  if (key) args = words.slice(1);
  else if (words[0] === "entire") {
    for (let i = 1; i < words.length && words[i] !== "--" && args === undefined; i++) {
      if (!words[i].startsWith("-")) {
        if (words[i] !== "brain" && words[i] !== "graph") return undefined;
        key = words[i];
        args = words.slice(i + 1);
      } else if (entireValueFlags.has(words[i])) i++;
    }
  }
  if (key === undefined || args === undefined) return undefined;
  const flags: PluginCall["flags"] = new Map();
  let leaf = false;
  for (let i = 0; i < args.length && args[i] !== "--"; i++) {
    const word = args[i];
    const eq = word.indexOf("=");
    const group = !leaf && pluginGroups.has(key);
    if (!word.startsWith("-")) {
      if (group && flags.size > 0) return { key: `${key}.?`, flags };
      if (group) key += `.${word}`;
      else leaf = true;
    } else {
      const index = words.length - args.length + i;
      if (eq > 0) flags.set(word.slice(0, eq), { index, value: word.slice(eq + 1) });
      else flags.set(word, { index, value: pluginValueFlags.has(word) ? (args[++i] ?? "") : "" });
    }
  }
  return { key, flags };
}

function pluginCallKind({ key, flags }: PluginCall): EntireKind {
  const flag = (name: string) => flags.has(name);
  if (["--agent-command", "--graph-binary", "--profile-json", "--entire-binary"].some(flag)) return "setup";
  if (key === "brain.remember") return flag("--global") ? "setup" : flags.get("--path")?.value ? "remember" : "spend";
  if (key === "brain.memories.retract" && flag("--global")) return "setup";
  if (key === "brain.repo-identity" && flag("--keep")) return "setup";
  if (key === "brain.recall" && flag("--expand")) return "spend";
  if (key.startsWith("brain.refresh") && flag("--agent") && flags.get("--agent")?.value !== "none") return "spend";
  if (key === "graph.index" && flag("--report")) return "ask";
  // --uninstall-daemon alone: another flag could take it as its value, and setup would run.
  if (key === "brain.setup" && flags.size === 1 && flags.get("--uninstall-daemon")?.value === "") return "localSetup";
  return pluginKind.get(key) ?? "ask";
}

// hidden: a substitution's output, which is not in words, is among its arguments. written:
// the words as given, which the value reading may have cut a flag from. exact: bash passes
// these words as read (no empty word dropped, no word it may read otherwise). plain: bash
// passes them one for one, empty ones included, though a whole quoted $( ) may hold any text.
function entireKind(
  words: string[],
  hidden = false,
  written = words,
  exact = !hidden,
  plain = false,
): EntireKind | undefined {
  const plugin = pluginCall(words);
  if (plugin) {
    const kind = pluginCallKind(plugin);
    // A variable, glob or substitution may expand to more flags, such as --uninstall-daemon=false.
    // disconnect takes no other word: a flag such as --help, or a path, would make its question wrong.
    const asked =
      exact && plain && (plugin.key !== "brain.disconnect" || words.join(" ") === "entire brain disconnect");
    return kind === "localSetup" && !asked ? "setup" : kind;
  }
  if (words[0] !== "entire") return undefined;
  const path = entirePath(words);
  const [cmd, sub, third] = [entireAliases[path[0]] ?? path[0], path[1], path[2]];
  const flag = (...names: string[]) => words.some((w) => names.some((n) => w === n || w.startsWith(`${n}=`)));
  const among = (word: string | undefined, list: string) => word === undefined || list.split(" ").includes(word);
  if (cmd === "agent-help" || cmd === undefined) {
    // The name a substitution gives may be a plugin's, wherever it sits.
    if (hidden) return "ask";
    const name = agentHelpName(words);
    return name === undefined || entireCommands.has(name) ? "read" : "ask";
  }
  if (among(cmd, "status why blame search activity labs recap version help")) return "read";
  // A trail's leaves wait for its approve and merge checks, below.
  if (cmd !== "trail" && readLeaf([cmd, ...path.slice(1)])) return "read";
  if (cmd === "plugin") return among(sub, "list info search doctor") ? "read" : "person";
  if (cmd === "repo" && (sub === "create" || (sub === "grant" && third === "add"))) return "repo";
  if (among(cmd, "enable disable configure clean login logout auth cluster org project service-account agent repo"))
    return "person";
  // A dismissed finding can clear a merge gate, so it counts as an approval.
  if (cmd === "api" && words.some((word) => /merge|approv|dismiss/i.test(word))) return "approve";
  if (cmd === "checkpoint") {
    if (among(sub, "list search tokens") || (sub === "explain" && !flag("--generate"))) return "read";
    return sub === "push" ? "push" : sub === "delete" ? "destroy" : "ask";
  }
  if (cmd === "session") {
    if (among(sub, "list info current tokens intents")) return "read";
    const force = flag("--force") || words.some((w) => shortCluster(w)?.split("=")[0].includes("f"));
    return among(sub, "attach resume") && force ? "destroy" : "ask";
  }
  if (cmd === "trail") {
    // Anywhere in the path: a value flag bercail does not know must not hide them.
    if (path.includes("approve")) return "approve";
    if (path.includes("merge")) return "merge";
    // entire 0.14.1: with auto-merge on, Entire merges the change once its blocking gates pass.
    // Switching it off is always fine.
    if (sub === "auto-merge") return autoMergeOff(words, exact) ? "write" : "approve";
    if (among(sub, "create link") && written.some((w) => /^--auto-merge(=(?!(false|0|f|F|FALSE|False)$)|$)/.test(w)))
      return "approve";
    // --no-branch=false still links a branch.
    // Each reading of a flag bercail does not know is decided on its own.
    const on = (name: string) => plain && entireBool(words, name);
    const branchless = sub === "create" && on("--no-branch");
    // A repository can switch auto-merge on for each new change by default: a change a
    // create or link makes declines it, or it could merge with no ask (bercail-i1ij).
    if ((sub === "create" || sub === "link") && !branchless && !on("--no-auto-merge")) return "autoMergeDefault";
    if (path.includes("finding") && path.includes("dismiss")) return "approve";
    if (readLeaf(path)) return "read";
    if (among(sub, "approvals list sessions show stack timeline watch help")) return "read";
    if (branchless) return "trail";
    if (among(sub, "create link ci-pr update-branch")) return "push";
    if (sub === "finding") return among(third, "list show") ? "read" : "write";
    if (sub === "update") return "trail";
    if (among(sub, "ready retarget comment rerun-review unlink attachment")) return "write";
  }
  return "ask";
}

// A boolean flag of entire's as cobra reads the words: its last --name or --name=<bool>
// before --, outside a value bercail knows a flag takes. A word the guard cannot read (a
// substitution's or variable's, a mktemp -d folder) may be that flag switched off, unless it
// is such a value.
function entireBool(words: string[], name: string): boolean {
  let on = false;
  for (let i = 1; i < words.length && words[i] !== "--"; i++) {
    const word = words[i];
    if (!/^--[\w-]+=/.test(word) && (/[$`]/.test(word) || word.includes(tempPrefix))) return false;
    if (word === name) on = true;
    else if (word.startsWith(`${name}=`)) on = /^(1|t|T|TRUE|true|True)$/.test(word.slice(name.length + 1));
    else if (entireValueFlags.has(word)) i++;
  }
  return on;
}

// entire trail auto-merge [<trail>] --off in literal words and only the flags it takes. Any
// other shape may switch it on: a flag bercail does not know may take --off as its value.
const autoMergeFlags = new Set(["--branch", "--repo", "--project", "--context"]);
function autoMergeOff(words: string[], exact: boolean): boolean {
  // A variable, glob or $(mktemp -d) (tempPrefix) may expand to more words, such as
  // --off=false, and a # after a line continuation the guard drops starts a comment.
  if (!exact || words.some((word) => /[$`*?[\]{}~#\\\s]/.test(word) || word.includes(tempPrefix))) return false;
  let off = false;
  let args = 0;
  for (let i = 1; i < words.length; i++) {
    const word = words[i];
    if (word === "--off" || word === "--off=true") off = true;
    else if (autoMergeFlags.has(word)) i++;
    else if (word.startsWith("-") ? !autoMergeFlags.has(word.split("=")[0]) || !word.includes("=") : ++args > 3)
      return false;
  }
  return off;
}

// entire repo create and repo grant add in the one shape whose words name all they do
// (bercail-1uzz): the name, project and visibility, or the repo, user and role, each
// written out, so none is a default the card does not show, and no wizard opens. From
// entire 0.13.5, team:<name> grants a whole team: that stays the person's. The repo is
// et/<project>/<repo> from 0.13.7, and /et/<project>/<repo> before; both take either.
const repoWord = /^\w[\w.-]*$/;
const repoForms: [verb: string[], args: RegExp[], flags: Record<string, RegExp>][] = [
  [["create"], [repoWord], { "--project": repoWord, "--visibility": /^(public|private)$/ }],
  [
    ["grant", "add"],
    [/^\/?et\/\w[\w.-]*\/\w[\w.-]*$/, /^(?!team:)[a-z]+:\w[\w.-]*$/],
    { "--role": /^(reader|writer|admin)$/ },
  ],
];

// The name entire agent-help is given. For a name it lacks it runs an entire-<name> plugin
// from PATH, even one written after -- (bercail-z6ru).
function agentHelpName(words: string[]): string | undefined {
  const [cmd, name] = entirePath(words);
  if (cmd !== "agent-help") return undefined;
  const end = words.indexOf("--");
  return name ?? (end < 0 ? undefined : words[end + 1]);
}

// entire repo's help, or agent-help's: it runs, with a warning that says how a create gets
// to the person (bercail-1uzz asks for one).
function repoHelp(words: string[], help: boolean): boolean {
  const [first, second] = entirePath(words);
  return (help && first === "repo") || (first === "agent-help" && second === "repo");
}

// The person's question, naming each word that decides what it does; undefined in any other shape.
function repoCard(words: string[]): string | undefined {
  if (words[0] !== "entire" || words[1] !== "repo") return undefined;
  const form = repoForms.find(([verb]) => verb.every((word, i) => words[2 + i] === word));
  if (!form) return undefined;
  const [verb, args, flags] = form;
  const given: string[] = [];
  const set = new Map<string, string>();
  let json = false;
  for (let i = 2 + verb.length; i < words.length; i++) {
    const word = words[i];
    if (word === "--json" && !json) json = true;
    else if (!word.startsWith("-")) given.push(word);
    else {
      const name = word.split("=")[0];
      const value = word.includes("=") ? word.slice(name.length + 1) : words[++i];
      if (!(name in flags) || set.has(name) || value === undefined) return undefined;
      set.set(name, value);
    }
  }
  const fits =
    given.length === args.length &&
    args.every((shape, i) => shape.test(given[i])) &&
    Object.entries(flags).every(([name, shape]) => shape.test(set.get(name) ?? ""));
  if (!fits) return undefined;
  const question =
    verb[0] === "create"
      ? `Create the ${set.get("--visibility")} Entire repository ${given[0]} in the project ${set.get("--project")}?`
      : `Give ${given[1]} ${set.get("--role")} access to the Entire repository ${given[0]}? An account outside its org with no grant on the repo or its project is invited instead, with no access until it accepts.`;
  return `${question} Allow it only if you picked it.`;
}

// Shep merges a trail when the person asks (bercail-wd0). It asks rather than
// following a policy: a project trail can merge a change in another repo, so no
// checkout's policy covers it. --force skips the trail's gates: the person's.
function decideTrailMerge(words: string[], input: GuardInput): GuardDecision {
  if (input.role !== "shep" || !input.hasUI) return block(entireMerge);
  if (!plainTrailMerge(words)) return block(shepMerge);
  return { action: "ask", reason: "Merge this Entire trail into its base? Say yes only if you asked Shep to." };
}

// reading: the words as this kind was read from them, for agent-help's list. literal:
// entire itself, in the folder the guard reads, with the words bash passes as written.
// written: the segment's words as written, when nothing substitutes into them.
function decideEntire(
  kind: EntireKind,
  words: string[],
  dir: string | undefined,
  input: GuardInput,
  reading = words,
  literal = false,
  written?: string[],
): GuardDecision {
  if (kind === "read") return allow;
  if (kind === "approve") return block(entireMerge);
  if (kind === "merge") return decideTrailMerge(words, input);
  if (kind === "repo") {
    // The words as written: no wrapper, path to entire, or selector forgeCall drops.
    const question = written && repoCard(written);
    if (!question) return block(repoShape);
    return noChange(input.role) ?? askOr(input, question, repoHeadless, "publish");
  }
  if (kind === "person") return block(entirePerson);
  if (kind === "destroy") return block(entireDestroy);
  if (kind === "setup") return block(brainSetup);
  if (kind === "localSetup") {
    const question = brainLocalAsk[pluginCall(reading)?.key ?? ""];
    return noChange(input.role) ?? askOr(input, question, brainLocalHeadless, "setup");
  }
  if (kind === "spend") return askOr(input, brainSpendAsk, brainSpend, "spend");
  // Memories go through Shep.
  if (kind === "remember") return input.role === "shep" ? allow : block(brainRemember);
  if (readOnlyRole(input.role)) return block(readOnly);
  if (kind === "autoMergeDefault") return block(autoMergeDefault);
  if (kind === "push") {
    const verb = entirePath(reading).slice(0, 2).join(" ");
    // A plain link is decided as a push of the branch it names (bercail-23ek); else as a bare
    // push, of the current one. Only in plain words, in a checkout the guard can place
    // (forgeCall drops a --repo and the folder with it), and where the repo's policy decides:
    // autopilot's rule is its own pull request's branch.
    const own = verb === "trail link" && literal && dir !== undefined && input.role !== "autopilot";
    const branch = own ? linkedBranch(reading) : undefined;
    const decision = decidePush(branch ? ["origin", branch] : [], dir, input, `entire ${verb}`);
    return branch && input.role === "shep" && decision.action === "allow" ? worse(decision, warn(shepTrail)) : decision;
  }
  if (kind === "trail") return decideTrailWrite(entirePath(reading)[1] === "create", dir, input);
  if (kind === "write" || kind === "refresh") return allow;
  if (!input.hasUI) return entireListedRead(reading, input);
  // For a name it lacks, entire may run entire-<name> from PATH, --help or not (bercail-en6a).
  // agent-help's own --help is its help, whatever name it has (bercail-z6ru).
  const helpName = agentHelpName(reading);
  const name = helpName ?? entirePath(reading)[0];
  if (reading[0] === "entire" && /^[a-z][a-z0-9-]*$/.test(name ?? "") && !entireCommands.has(name))
    return ask(
      `Allow this entire command? bercail does not know ${name} as one of entire's commands, and for a name it lacks entire may run an entire-${name} plugin from PATH${helpName ? "" : ", even with --help"}. entire --help lists entire's commands.`,
      "unknown",
    );
  return ask("Allow this entire command? bercail does not know it to be read-only.", "unknown");
}

// Shep's trail writes run with a warning: the person is fine with the team seeing
// trails (bercail-vzm1). A desk's create follows the push policy, with its own
// question; an update is like gh pr edit.
function decideTrailWrite(create: boolean, dir: string | undefined, input: GuardInput): GuardDecision {
  if (!create) return input.role === "shep" ? warn(shepTrail) : allow;
  const refused = noChange(input.role);
  if (refused) return refused;
  if (input.role === "shep") return warn(shepTrail);
  const policy = policyFor(dir, input);
  if (!isPolicy(policy)) return policy;
  if (policy.push !== "ask") return approve(because(policy, "push", policy.push));
  return askOr(input, trailAsk, trailHeadless, "publish");
}

// A headless run has no one to ask, so an entire command bercail does not know
// runs only when entire agent-help, read in the wrapper, lists it as read-only.
// Brain and Graph are plugins agent-help does not list.
function entireListedRead(words: string[], input: GuardInput): GuardDecision {
  if (words[0] !== "entire" || pluginCall(words) || agentHelpName(words)) return block(entireUnknown);
  const [first, sub] = entirePath(words);
  const cmd = entireAliases[first] ?? first;
  const top = input.entireHelp?.[""];
  if (!top) return { action: "need-entire-help", command: "" };
  if (top.includes(cmd)) return warn(entireListed);
  // For a name it lacks, entire agent-help <name> runs an entire-<name> plugin.
  if (sub === undefined || !entireCommands.has(cmd)) return block(entireUnknown);
  const subs = input.entireHelp?.[cmd];
  if (!subs) return { action: "need-entire-help", command: cmd };
  return subs.includes(sub) ? warn(entireListed) : block(entireUnknown);
}

function isGhRelease(words: string[]): boolean {
  if (words[0] !== "gh") return false;
  const plain = plainWords(words);
  return plain[1] === "release" && ["create", "edit", "delete", "upload", "delete-asset"].includes(plain[2]);
}

// Only the inline query field can name the operation. Ignore mentions in strings and comments.
function ghMergeQuery(word: string): boolean {
  if (!word.startsWith("query=")) return false;
  const query = word.slice(6).replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|#[^\r\n]*/g, " ");
  return (
    /(?:^|})[\s,]*mutation\b/.test(query) &&
    /\b(?:mergePullRequest|enqueuePullRequest|enablePullRequestAutoMerge)[\s,]*\(/.test(query)
  );
}

// With fields and no method, gh api posts. An explicit GET still only reads.
function ghApiRequest(words: string[]) {
  let method: string | undefined;
  let endpoint = "";
  const fields: string[] = [];
  for (let i = words.indexOf("api") + 1; i < words.length; i++) {
    // gh accepts -i (include headers) bundled with the next flag, e.g. -iXPUT.
    const word = words[i].replace(/^-i+(?=[XfFHqtp])/, "-");
    const field = /^(?:-[fF]=?|--(?:raw-)?field=)([\s\S]+)$/.exec(word);
    if (word === "-X" || word === "--method") method = words[++i];
    else if (word.startsWith("--method=")) method = word.slice(9);
    else if (/^-X.+/.test(word)) method = word.slice(2).replace(/^=/, "");
    else if (["-f", "-F", "--field", "--raw-field"].includes(word)) fields.push(words[++i] ?? "");
    else if (field) fields.push(field[1]);
    else if (
      ["--input", "-H", "--header", "-q", "--jq", "-t", "--template", "-p", "--preview", "--cache"].includes(word)
    )
      i++;
    else if (!word.startsWith("-")) endpoint = word.split(/[?#]/, 1)[0];
  }
  const writes = method
    ? !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())
    : fields.length > 0 || words.some((word) => /^--input(?:=|$)/.test(word));
  return { writes, endpoint, fields };
}

function isGhApiRelease(words: string[]): boolean {
  return (
    words[0] === "gh" &&
    plainWords(words)[1] === "api" &&
    ghApiRequest(words).writes &&
    words.some((word) => /(^|\/)(releases|git\/refs\/tags|git\/tags)(\/|$|\?)/.test(word))
  );
}

// bercail shep question answer or push-approval, or the question helper's op run directly.
function questionOp(words: string[], op: string): boolean {
  const plain = plainWords(words);
  return plain.some((word, i) => (word === "question" || word.endsWith("question-cli.ts")) && plain[i + 1] === op);
}

// Programs that type or click as the person, and the kernel's input device. Through
// hyprctl: its key dispatchers, or a dispatch exec or --batch that runs one.
const inputFakers = new Set(["wtype", "ydotool", "dotool", "dotoolc", "xdotool", "evemu-play", "evemu-event"]);
const hyprInput = /\b(sendshortcut|sendkeystate|pass|wtype|ydotool|dotoolc?|xdotool)\b/;

function fakesInput(words: string[], raw: string[]): boolean {
  if (inputFakers.has(words[0]) || raw.some((word) => word.includes("/dev/uinput"))) return true;
  return words[0] === "hyprctl" && hyprInput.test(words.slice(1).join(" "));
}

// basecamp's flags that may come before its command or action: the ones that
// take a value, and the switches. Cobra reads any other flag there as taking
// the next word, so the guard could not tell which word is the command.
const basecampValue = new Set([
  "-a",
  "--account",
  "-p",
  "--project",
  "--in",
  "--jq",
  "-P",
  "--profile",
  "--cache-dir",
  "--todolist",
]);
const basecampSwitch = new Set(["-j", "--json", "-m", "--md", "-q", "--quiet", "-v", "--verbose", "--version"]);
// Commands that only read, and the resource commands whose list and show actions read.
const basecampReads = new Set(["search", "show", "url", "me", "version", "commands", "help", "timeline"]);
const basecampResources = new Set(
  (
    "projects todos subtasks todolists todosets hillcharts gauges todolistgroups messages chat pings cards files " +
    "schedule uploads vaults docs assignments calendars bookmarks people templates webhooks lineup messageboards " +
    "messagetypes forwards subscriptions attachments embeds comments boost notifications recordings filings " +
    "accounts profile tools doors drafts notes"
  ).split(" "),
);
const basecampListing = new Set(["todos", "projects", "todolists"]);
const basecampLogin = new Set(["login", "logout", "setup", "quick-start"]);

// fizzy's flags that may come before its command or action, as basecamp's.
const fizzyValue = new Set(["--profile", "--token", "--api-url", "--jq", "--limit"]);
const fizzySwitch = new Set(
  "--json --quiet --agent --styled --markdown --ids-only --count --verbose --help --version".split(" "),
);
// Commands that only read, the actions that read on any resource, and board's other reads.
const fizzyReads = new Set(["search", "doctor", "version", "commands", "cmds", "help", "completion"]);
const fizzyReadActions = new Set(["list", "ls", "show", "view", "help"]);
const fizzyBoardReads = new Set(["closed", "postponed", "stream", "accesses"]);
// mcp serves writes to an agent when started with --writes.
const fizzyLogin = new Set(["setup", "signup", "token", "mcp"]);

// The CLIs that write to the person's accounts with their login: the flags each
// may take before its command, and who may run which call.
const accountClis = new Map([
  ["basecamp", { value: basecampValue, switches: basecampSwitch, flags: basecampFlags, decide: decideBasecampCall }],
  ["fizzy", { value: fizzyValue, switches: fizzySwitch, flags: fizzyFlags, decide: decideFizzyCall }],
]);

// The command and action, past the CLI's known flags before them. Another flag
// first: undefined, or with valued set, read as taking the next word or not.
function cliCall(words: string[], value: Set<string>, switches: Set<string>, valued?: boolean): string[] | undefined {
  const out: string[] = [];
  for (let i = 1; i < words.length && out.length < 2; i++) {
    const word = words[i];
    const flag = word.split("=")[0];
    if (!word) continue;
    if (!word.startsWith("-")) out.push(word);
    else if (value.has(flag)) i += word.includes("=") ? 0 : 1;
    else if (switches.has(word)) continue;
    else if (valued === undefined) return undefined;
    else if (valued && !word.includes("=")) i++;
  }
  return out;
}

// With a flag it does not know before the command, the guard cannot tell which
// word is the command, so it decides both readings: it warns when both are
// allowed, and refuses as the worse one does.
function decideAccountCli(words: string[], role: string): GuardDecision {
  const cli = accountClis.get(words[0]);
  if (!cli) return allow;
  const call = cliCall(words, cli.value, cli.switches);
  if (call) return cli.decide(call, role);
  for (const valued of [false, true]) {
    const got = cli.decide(cliCall(words, cli.value, cli.switches, valued) ?? [], role);
    if (got.action === "block") return block(`${got.reason} ${cli.flags}`);
  }
  return warn(cli.flags);
}

// Its login and token are the person's in every role. Shep may write; any other
// role may only read, and what bercail does not know as a read is a write.
function decideBasecampCall(call: string[], role: string): GuardDecision {
  const [command, action] = call;
  // profile create logs a new profile in; profile delete revokes its credential.
  const login =
    basecampLogin.has(command) ||
    (command === "auth" && action !== "status") ||
    (command === "profile" && (action === "create" || action === "delete"));
  if (login) return block(basecampAuth);
  if (role === "shep") return allow;
  const reads =
    command === undefined ||
    basecampReads.has(command) ||
    (basecampResources.has(command) && (action === "list" || action === "show")) ||
    (action === undefined && basecampListing.has(command)) ||
    (command === "auth" && action === "status") ||
    (command === "config" && action === "show");
  return reads ? allow : block(basecampWrite);
}

// As basecamp's: its login, tokens, trusted config folders and MCP server are
// the person's; Shep may write; any other role may only read.
function decideFizzyCall(call: string[], role: string): GuardDecision {
  const [command, action] = call;
  const login =
    fizzyLogin.has(command) ||
    (command === "auth" && !["status", "list", "ls"].includes(action)) ||
    (command === "config" && (action === "trust" || action === "untrust"));
  if (login) return block(fizzyAuth);
  if (role === "shep") return allow;
  const reads =
    command === undefined ||
    fizzyReads.has(command) ||
    fizzyReadActions.has(action) ||
    command === "auth" ||
    (command === "board" && fizzyBoardReads.has(action)) ||
    (command === "config" && action === "explain");
  return reads ? allow : block(fizzyWrite);
}

// The words after bercail todo, or undefined when the command is not one.
function todoArgs(words: string[], cwd?: string): string[] | undefined {
  const plain = plainWords(words);
  // A runner's script is checked as its own command. Don't match a script path in printed text.
  const at = plain.findIndex(
    (word, i) => plain[i + 1] === "todo" && (i === 0 ? bercailEntry(word) : bercailEntry(word) === "launcher"),
  );
  if (at < 0) return undefined;
  const args = plain.slice(at + 2);
  // lib/todo.sh passes target -- SECONDS OP. Keep the public spelling too.
  if (
    args[0] === "target" &&
    bercailEntry(plain[at], cwd) === "compiled" &&
    !["add", "rm", "list", "show"].includes(args[1])
  )
    args.splice(1, 1);
  return args;
}

// lib/common.sh runs the native CLI, the portable bundle or the checkout's src/main.ts.
function bercailEntry(word = "", cwd?: string): "launcher" | "compiled" | undefined {
  const name = basename(word);
  if (name === "bercail") {
    // A bare name uses PATH, even from libexec. ./bercail uses the current directory.
    const path = word.includes("/") ? (placeIn(cwd, word) ?? normalize(word)) : word;
    return basename(dirname(path)) === "libexec" ? "compiled" : "launcher";
  }
  if (name === "bercail.mjs") return "compiled";
  if (name === "main.ts" && [".", "src"].includes(basename(dirname(normalize(word))))) return "compiled";
}

// bin/bercail supplies five positional arguments before the person's words. Even
// an empty CDPATH or terminal counts: --check in a caller field is not a check.
function cleanupRunCheck(words: string[]): boolean {
  return (
    words.length === 11 &&
    !!bercailEntry(words[0]) &&
    words[1] === "cleanup" &&
    words[2] === "run" &&
    words[3] === "--" &&
    words[9] === "--check" &&
    !words[10].startsWith("-")
  );
}

// Only a check or a routine read on one worktree runs without the person's yes.
function decideCleanup(words: string[], input: GuardInput, unread: boolean): GuardDecision {
  const plain = plainWords(words);
  const entry = bercailEntry(plain[0], input.cwd);
  if (!entry || plain[1] !== "cleanup") return allow;
  if (words.length === 4 && words[1] === "cleanup" && words[2] === "--check" && !words[3].startsWith("-")) return allow;
  if (entry === "compiled" && words[1] === "cleanup") {
    if (words.length === 3 && words[2] === "--help") return allow;
    const onePath = (words.length === 5 && words[3] === "--") || (words.length === 4 && !words[3].startsWith("-"));
    if (onePath && ["check", "space", "branches"].includes(words[2])) return allow;
    if (!unread && cleanupRunCheck(words)) return allow;
  }
  if (readOnlyRole(input.role)) return block(readOnly);
  if (!input.hasUI) return block(cleanupHeadless);
  if (input.role === "shep-bg") return block(backgroundOnly);
  return ask(words[1] === "cleanup" && words[2] === "--gone" ? cleanupGoneAsk : cleanupAsk, "delete");
}

// herdr-app do space.close, in any shape.
function closesSpace(words: string[]): boolean {
  const plain = plainWords(words);
  return basename(plain[0] ?? "") === "herdr-app" && plain[1] === "do" && plain[2] === "space.close";
}

// Closing a Herdr space ends every terminal in it, so the person says yes first.
function decideSpaceClose(words: string[], input: GuardInput): GuardDecision {
  if (!closesSpace(words)) return allow;
  if (readOnlyRole(input.role)) return block(readOnly);
  if (!input.hasUI) return block(spaceCloseHeadless);
  if (input.role === "shep-bg") return block(backgroundOnly);
  return ask(spaceCloseAsk, "delete");
}

// bercail tool update replaces a program every session runs, so the person says yes first.
function decideToolUpdate(words: string[], input: GuardInput): GuardDecision {
  const plain = plainWords(words);
  if (!bercailEntry(plain[0]) || plain[1] !== "tool" || plain[2] !== "update") return allow;
  if (readOnlyRole(input.role)) return block(readOnly);
  if (!input.hasUI) return block(toolUpdateHeadless);
  if (input.role === "shep-bg") return block(backgroundOnly);
  return ask(toolUpdateAsk, "setup");
}

// bd 1.4's global, migrate and dolt pull flags that take a value, even --dry-run or --help.
// --format is a hidden alias for --json that takes the format as its value.
const bdValue = new Set(
  (
    "--actor --database --db --directory --dolt-auto-commit --format --mem-profile --idle-timeout --output --source-db " +
    "--from --id --ids-file --include --label --priority --status --to --type --remote --strategy"
  ).split(" "),
);

// Cobra takes the last boolean before --. Only the parent command honors --inspect,
// and even there --update-repo-id takes precedence. Schema has no dry run.
function bdMigration(words: string[], exact: boolean): "migrate" | "pull" | undefined {
  const path: string[] = [];
  const flags = new Map<string, boolean>();
  for (let i = 1; i < words.length && words[i] !== "--"; i++) {
    const word = words[i];
    if (bdValue.has(word) || /^-[qvh]*C$/.test(word)) i++;
    else if (word.startsWith("-")) {
      const [key, value] = word.split("=");
      const enabled = value === undefined || /^(1|t|T|TRUE|true|True)$/.test(value);
      if (/^-[qvh]*h[qv]+$/.test(key)) flags.set("--help", true);
      else flags.set(/^-[qvh]*h$/.test(key) ? "--help" : key, enabled);
    } else if (word) path.push(word);
  }
  const [verb, sub] = path;
  const pull = verb === "dolt" && sub === "pull";
  if (!pull && verb !== "migrate") return undefined;
  if (!exact || words.some((word) => /[$`*?[\]{}]/.test(word))) return pull ? "pull" : "migrate";
  if (flags.get("--help")) return undefined;
  if (pull) return "pull";
  if (sub === "legacy-sqlite" || (!sub && flags.get("--inspect") && !flags.get("--update-repo-id"))) return undefined;
  return !flags.get("--dry-run") || sub === "schema" ? "migrate" : undefined;
}

// bercail job merge and supersede run entire trail merge and update for a trail
// job, so each gets the answer that entire command gets.
function decideJob(words: string[], input: GuardInput): GuardDecision {
  const plain = plainWords(words);
  if (!bercailEntry(plain[0]) || plain[1] !== "job") return allow;
  if (plain[2] === "merge") return decideEntire("merge", ["entire", "trail", "merge"], undefined, input);
  if (plain[2] === "supersede") return decideEntire("trail", ["entire", "trail", "update"], undefined, input);
  return allow;
}

// bercail desk answer: a desk's guard prompt, answered from outside the desk (lib/desk.sh).
// bercail as the program run (past env, sudo, xargs and other wrappers, or by sh or bash),
// then its area and verb: the first two words after it that are not options.
function answersDesk(words: string[]): boolean {
  const run = commandWords(words);
  const isAnswer = (at: number) => {
    const [area, verb] = plainWords(run.slice(at + 1));
    return basename(run[at] ?? "") === "bercail" && area === "desk" && verb === "answer";
  };
  if (!["sh", "bash", "dash", "zsh", "ksh"].includes(basename(run[0] ?? ""))) return isAnswer(0);
  // A shell's script is its first operand. Its options may take values, even ending a
  // cluster (-xo errexit): with any option, bercail desk answer anywhere counts.
  if (!/^[-+]/.test(run[1] ?? "")) return isAnswer(1);
  return run.some((_, at) => isAnswer(at));
}

// The one grammar lib/desk.sh accepts too, in this order:
// bercail desk answer DESK yes|no --prompt ID [--reason TEXT] [--dry-run]. undefined for any other.
const promptId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function deskAnswerArgs(words: string[]): { answer: string; reason: boolean; dry: boolean } | undefined {
  const [bin, area, verb, address, answer, flag, id, ...rest] = words;
  if (basename(bin ?? "") !== "bercail" || area !== "desk" || verb !== "answer") return undefined;
  if (!/^[\w.][\w.-]*$/.test(address ?? "") || !/^(yes|no)$/.test(answer ?? "")) return undefined;
  if (flag !== "--prompt" || !promptId.test(id ?? "")) return undefined;
  const reason = rest[0] === "--reason" && rest.length > 1;
  const dry = rest[reason ? 2 : 0] === "--dry-run";
  return rest.length === (reason ? 2 : 0) + (dry ? 1 : 0) ? { answer, reason, dry } : undefined;
}

// The one shape of a desk answer's Yes that goes to a card: the prompt's id and nothing else.
function deskYes(words: string[]): boolean {
  const args = deskAnswerArgs(words);
  return args?.answer === "yes" && !args.reason && !args.dry;
}

// Shep's desk answer, only as one argv in that grammar: a --dry-run runs, a No with its
// reason runs with a warning, a Yes goes to a card; any other shape is refused, as is
// every other role.
function decideDeskAnswer(command: string, input: GuardInput, depth: number): GuardDecision {
  if (input.role !== "shep") return block(deskAnswerRefused);
  const op = depth === 0 ? guardOperation(command, input.cwd, input.home) : undefined;
  const args = typeof op === "object" && op.kind === "command" ? deskAnswerArgs(op.argv) : undefined;
  if (args?.dry) return allow;
  if (args?.answer === "no" && args.reason) return warn(deskAnswerNo);
  if (typeof op === "object" && op.kind === "command" && deskYes(op.argv)) return ask(deskAnswerAsk);
  return block(deskAnswerShape);
}

// bercail land: Shep's commit and CI wait for a desk's branch.
function isLand(words: string[]): boolean {
  const plain = plainWords(words);
  return plain.some((word, i) => bercailEntry(word) && plain[i + 1] === "land");
}

// bercail land sweep: a delete of every landed CI ref on origin, but for its --dry-run, which only reads.
function sweepsLand(words: string[]): boolean {
  const plain = plainWords(words);
  return plain.some((word, i) => bercailEntry(word) && plain[i + 1] === "land" && plain[i + 2] === "sweep");
}

// bercail land run, or the ledger's land steps: only the person's pick starts them.
function runsLandWorker(words: string[]): boolean {
  const plain = plainWords(words);
  return (
    plain.some((word, i) => bercailEntry(word) && plain[i + 1] === "land" && plain[i + 2] === "run") ||
    ["land-create", "land-claim", "land-step", "land-result", "land-tell"].some((op) => questionOp(words, op))
  );
}

// hc run and hc exec start the argv after their launch flags, with or without --: in
// --cwd, or on another machine (--on), whose folder the guard cannot place. hc run takes
// one word as a shell line. Each --env goes before it as env's, so the guard reads a
// GIT_DIR or GIT_CONFIG_* there.
function hcChild(words: string[]): Started | undefined {
  const verb = words[1] === "--json" ? 2 : 1;
  if (!["run", "exec"].includes(words[verb])) return undefined;
  const env: string[] = [];
  const parents: string[] = [];
  let dir: string | null | undefined;
  let on: string | undefined;
  let i = verb + 1;
  while (words[i]?.startsWith("-")) {
    const option = words[i++];
    if (option === "--") break;
    if (option === "--help" || option === "-h") return undefined;
    const eq = option.indexOf("=");
    const key = eq === -1 ? option : option.slice(0, eq);
    if (!["--name", "--cwd", "--on", "--label", "--parent", "--timeout", "--env"].includes(key)) continue;
    const value = eq === -1 ? (words[i++] ?? "") : option.slice(eq + 1);
    if (key === "--env" && /^\w+=/.test(value)) env.push(value);
    if (key === "--parent" && words[verb] === "run") parents.push(value);
    if (key === "--on") [dir, on] = [null, value];
    if (key === "--cwd" && dir !== null) dir = value;
  }
  const argv = words.slice(i);
  const child = words[verb] === "run" && argv.length === 1 ? ["sh", "-c", argv[0]] : argv;
  return {
    words: env.length && child.length ? ["env", ...env, ...child] : child,
    ...(dir === undefined ? {} : { dir }),
    ...(on === undefined ? {} : { on }),
    ...(parents.length ? { hcParents: parents } : {}),
  };
}

// hc's verbs that stop or type into a terminal, with their options that take a value.
const hcInputVerbs = new Map([
  ["kill", []],
  ["send", ["--if", "--timeout"]],
  ["keys", []],
  ["interrupt", ["--timeout"]],
]);

// The terminal an hc command targets: "" when it names none, undefined
// for any other command. A --help before -- only prints help.
function hcInputTarget(words: string[]): string | undefined {
  const verb = words[1] === "--json" ? 2 : 1;
  const values = basename(words[0] ?? "") === "hc" ? hcInputVerbs.get(words[verb]) : undefined;
  const options = words.includes("--") ? words.slice(0, words.indexOf("--")) : words;
  if (!values || options.includes("--help") || options.includes("-h")) return undefined;
  for (let i = verb + 1; i < words.length; i++) {
    if (words[i] === "--") return words[i + 1] ?? "";
    if (values.includes(words[i])) i++;
    else if (!words[i].startsWith("-")) return words[i];
  }
  return "";
}

// hc attach that may type (no --observe), a bare hc, which picks a terminal and attaches,
// and hc connect, hc's whole API: each can type into a terminal the guard cannot read.
function hcTypesUnread(words: string[]): boolean {
  if (basename(words[0] ?? "") !== "hc") return false;
  const options = words.includes("--") ? words.slice(0, words.indexOf("--")) : words;
  if (["--help", "-h", "--version", "-V", "--licenses", "--skill"].some((flag) => options.includes(flag))) return false;
  const verb = words.slice(1).find((word) => !word.startsWith("-"));
  return verb === undefined || verb === "connect" || (verb === "attach" && !options.includes("--observe"));
}

// Every agent types only into a terminal hc names plainly and that runs no picker: keys
// there answer Decisions cards as the person (docs/shep.md#the-terminal-picker). Past that,
// Shep types into any terminal; another agent only into its own. Work reaches another desk
// through Shep's dispatch, as data, never typed in. One named on another machine is that
// machine's, which hc addresses as machine/t7 from here.
function decideHcInput(words: string[], input: GuardInput, subs: boolean): GuardDecision {
  if (hcTypesUnread(words)) return block(hcAttach);
  const named = hcInputTarget(words);
  if (named === undefined) return allow;
  const target = named && input.machine ? `${input.machine}/${named}` : named;
  if (basename(target) === "bercail-web") return block(webHolderOnly);
  if (input.hcEnv || subs || !/^\w[\w./-]*$/.test(target)) return block(hcInputUnread);
  if (!input.terminals || !Object.hasOwn(input.terminals, target)) return { action: "need-terminal", target };
  const kind = input.terminals[target];
  if (kind === "web") return block(webHolderOnly);
  if (words[words[1] === "--json" ? 2 : 1] === "kill")
    return kind === "picker"
      ? block(`The guard cannot rule out a protected terminal at ${target}. Check hc get ${target}.`)
      : allow;
  if (kind === "picker") return block(hcInputPicker(target));
  return kind === "own" || input.role === "shep" ? allow : block(hcInputRefused(target));
}

// The CLI, its compiled entry points (lib/common.sh), or the script run directly.
function startsWebHolder(words: string[]): boolean {
  if (basename(words[0]) === "web-holder.ts") return true;
  const plain = plainWords(words);
  return plain.some((word, i) => bercailEntry(basename(word)) && plain[i + 1] === "web" && plain[i + 2] === "restart");
}

// Only the guard launches the worker, and only bercail land sweep runs its land-sweep.
// Runners and hc check their entry script as its own command.
function runsGuardAsk(words: string[]): boolean {
  if (basename(words[0] ?? "") === "guard-ask.ts") return true;
  const plain = plainWords(words);
  return plain.some(
    (word, i) => bercailEntry(word) && plain[i + 1] === "guard" && ["ask", "land-sweep"].includes(plain[i + 2]),
  );
}

// bercail shep pick, or the question helper's pick: the person's picker on a terminal.
function runsPicker(words: string[]): boolean {
  const plain = plainWords(words);
  return (
    questionOp(words, "pick") ||
    plain.some((word, i) => bercailEntry(word) && plain[i + 1] === "shep" && plain[i + 2] === "pick")
  );
}

// Whether an hc terminal's argv runs the picker: as its own words, or in a shell line it
// runs (hc run takes one word as one). An argv that is not a list of words may be one.
function argvRunsPicker(argv: unknown): boolean {
  if (!Array.isArray(argv) || !argv.every((word) => typeof word === "string")) return true;
  if (runsPicker(argv)) return true;
  return shellScripts(commandWords(argv)).some(({ script }) =>
    segmentsOf(script).some((segment) => argvRunsPicker(segment.words)),
  );
}

// bercail routine ask: the person's request to Shep, which only the Routines panel sends.
function isRoutineAsk(words: string[]): boolean {
  const plain = plainWords(words);
  return plain.some(
    (word, i) =>
      plain[i + 1] === "routine" &&
      plain[i + 2] === "ask" &&
      (i === 0 ? bercailEntry(word) : bercailEntry(word) === "launcher"),
  );
}

// bercail config set or unset, or routine enable or disable: a write to the person's
// config.toml. Its area and verb anywhere after it: a command that only looks odd asks too.
function editsConfig(words: string[]): boolean {
  const plain = plainWords(words);
  const rest = plain.slice(plain.findIndex((word) => basename(word) === "bercail") + 1 || plain.length);
  const has = (...any: string[]) => rest.some((word) => any.includes(word));
  return (has("config") && has("set", "unset")) || (has("routine") && has("enable", "disable"));
}

// Its --dry-run, which writes nothing, only in a command the guard reads word for word
// as one argv (guardOperation): no comment, redirect or expansion bash could take it from.
function dryConfigRun(command: string, input: GuardInput): boolean {
  const op = guardOperation(command, input.cwd, input.home);
  return typeof op !== "string" && op.kind === "command" && op.argv.includes("--dry-run");
}

// bercail policy trust, or trust-pinned, which only a guard card's worker runs.
function isPolicyTrust(words: string[]): boolean {
  const plain = plainWords(words);
  return plain.some((word, i) => word === "policy" && ["trust", "trust-pinned"].includes(plain[i + 1]));
}

// The files a shell command writes: its redirect targets, and what a file writer
// changes. Reads (cat, jq, sed -n, the source of a cp) are not writes, and
// neither is 2>&1. A seatbelt, not a sandbox.
const fileWrites = new Set([">", ">>", ">|", "&>", "&>>", "<>"]);
// The target of >& or <& that names an fd, not a file: 2>&1, >&-, 3>&1- (a move).
const fdTarget = /^(\d+-?|-)$/;
const everyOperand = new Set(["tee", "mv", "rm", "unlink", "shred", "truncate", "chmod", "touch"]);
const toDestination = new Set(["cp", "ln", "install"]);
const inPlace: Record<string, RegExp> = { sed: /^-[bnrsuzE]*i|^--in-place/, perl: /^-[^-MIei]*i/ };
// Flags whose next word is a value, not a file: a script, a size, a date, a mode. A
// short one only when it ends a cluster of flags that take none, as getopt reads it;
// in -r/tmp/x the value is glued on, and the next word is a file.
const valueFlag: Record<string, RegExp> = {
  sed: /^(-[nrsuzEb]*[ef]|--expression|--file)$/,
  perl: /^-[pnaswtTWXc]*[eE]$/,
  touch: /^(-[acfhm]*[dtr]|--date|--reference)$/,
  truncate: /^(-[co]*[sr]|--size|--reference)$/,
  install: /^(-[bcCdDpsv]*[mogS]|--mode|--owner|--group|--suffix)$/,
  chmod: /^--reference$/,
};
// A script given by flag, its value glued on (-es/a/b/) or not. Matching too much
// only keeps the script a target.
const scriptFlag: Record<string, RegExp> = { sed: /^(-[^-]*[ef]|--expression|--file)/, perl: /^-[^-]*[eE]/ };
const chmodMode = /^[0-7]{1,4}$|^[ugoa]*[-+=][-+=rwxXstugoa,]*$/;

// A substitution can leave the name visible even when the whole target is unknown.
function redirectTargets(redirects: Redirect[], partial = false): string[] {
  return redirects.flatMap(({ op, target, text }) => {
    const path = target ?? (partial ? text : undefined);
    return path !== undefined && (fileWrites.has(op) || (op === ">&" && !fdTarget.test(path))) ? [path] : [];
  });
}

function writeTargets(words: string[]): string[] {
  const targets: string[] = [];
  const [name, ...args] = words;
  // One pass, so a flag's value (touch -r -r FILE) is never read as a flag or as --.
  const valued = valueFlag[name];
  const copies = toDestination.has(name) || name === "mv";
  const plain: string[] = [];
  let dest: string | undefined;
  let makesDirs = false;
  let ended = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (ended || !arg.startsWith("-")) plain.push(arg);
    else if (arg === "--") ended = true;
    else if (valued?.test(arg)) i++;
    else if (copies) {
      // -t takes the rest of its cluster or the next word, even in cp -vt DIR.
      const target = /^(?:-[^-Stmog]*t|--target-directory(?:=|$))(.*)$/s.exec(arg);
      if (target) dest = target[1] || args[++i];
      else if (name === "install" && (arg === "--directory" || /^-[bcCDpsv]*d/.test(arg))) makesDirs = true;
    }
  }
  // With no flag to give it, the first operand is sed's or perl's script, or chmod's mode.
  const given = args.some((arg) => scriptFlag[name]?.test(arg) || /^--reference(=|$)/.test(arg));
  if (((name === "sed" || name === "perl") && !given) || (name === "chmod" && !given && chmodMode.test(plain[0] ?? "")))
    plain.shift();
  if (everyOperand.has(name) || makesDirs || (inPlace[name] && args.some((arg) => inPlace[name].test(arg))))
    targets.push(...plain);
  if (name === "dd") targets.push(...args.filter((arg) => arg.startsWith("of=")).map((arg) => arg.slice(3)));
  if (copies && !makesDirs) {
    if (!dest && plain.length > 1) dest = plain.pop();
    if (dest) {
      targets.push(dest);
      // A directory destination keeps the source's name: cp src/.env .beads/.
      if (plain.some((src) => basename(src) === ".env")) targets.push(`${dest}/.env`);
    }
    // ln with one operand makes the link in the current dir, under the target's name.
    else if (name === "ln" && plain.length === 1) targets.push(basename(plain[0]));
  }
  return targets.filter((target) => target !== "");
}

// The real path, through symlinks, even when the file or its parents do not exist yet.
function canonical(path: string, links = 0): string {
  if (links > 40) throw new Error("symlink loop");
  try {
    return realpathSync.native(path);
  } catch {
    let link: string | undefined;
    try {
      link = readlinkSync(path);
    } catch {
      /* A missing leaf may still have a symlink parent. */
    }
    if (link) return canonical(link.startsWith("/") ? link : `${dirname(path)}/${link}`, links + 1);
    const parent = dirname(path);
    return parent === path ? resolve(path) : join(canonical(parent, links), basename(path));
  }
}

// Expands what the guard knows of ~ and the state and config dirs. That can only
// make a write protected, never let one through.
function expandDirs(path: string, home: string | undefined): string {
  const known = (name: string) => (name === "HOME" ? (home ?? process.env.HOME) : process.env[name]);
  return path
    .replace(/^~(?=\/|$)/, home ?? process.env.HOME ?? "~")
    .replace(
      /\$(?:\{(HOME|XDG_STATE_HOME|XDG_CONFIG_HOME|XDG_RUNTIME_DIR)\}|(HOME|XDG_STATE_HOME|XDG_CONFIG_HOME|XDG_RUNTIME_DIR)\b)/g,
      (all, braced, bare) => known(braced ?? bare) || all,
    );
}

// A write lands on a protected file, or in a protected folder, from any dir the
// shell may be in. A path the guard cannot place (an unknown $VAR, or a relative
// path once the cwd is lost) is checked by name: a protected file's last two
// parts, or its file name.
function protectedTarget(
  target: string,
  input: GuardInput,
  files: string[],
  dirs: string[],
  literal: boolean,
): boolean {
  if (!files.length && !dirs.length) return false;
  const path = literal ? target : expandDirs(target, input.home);
  const placed = literal || (!/[$`]/.test(path) && !path.startsWith("~"));
  const cwds = input.cwds ?? [input.cwd];
  const fulls = !placed ? [] : path.startsWith("/") ? [path] : cwds.map((cwd) => cwd && `${cwd}/${path}`);
  if (!placed || fulls.includes(undefined)) {
    const named = (file: string) => {
      const tail = file.split("/").slice(-2).join("/");
      return basename(path) === basename(file) || `/${path}/`.includes(`/${tail}/`);
    };
    if (files.some(named)) return true;
  }
  try {
    const roots = [...files, ...dirs].map((root) => canonical(root));
    return fulls.some((full) => {
      if (!full) return false;
      const real = canonical(full);
      return roots.some((root) => real === root || real.startsWith(`${root}/`) || root.startsWith(`${real}/`));
    });
  } catch {
    // A symlink loop: the guard cannot tell where the write lands.
    return true;
  }
}

// What could make the unparsed rest of a command one the guard refuses or asks
// about: git and the forges, entire, a push, the person's commands, op,
// basecamp, fizzy, typing for the person, root, production, and the names of the files it protects.
const refusalTriggers = new RegExp(
  [
    String.raw`\b(git|gh|gt|origin|entire(-brain|-graph)?|push|op|basecamp|fizzy|wtype|ydotool|dotoolc?|xdotool|evemu-\w+|hyprctl|uinput|sudo(edit)?|doas|pkexec|run0|wrangler)\b|--remote\b|(?:^|[\s;&|(/])(?:cf|cloudflare)(?:@\S*)?(?=[\s;&|)]|$)`,
    String.raw`question\s+(answer|pick)|shep\s+pick|policy\s+trust|bercail\s+(todo|config\s+(set|unset)|routine\s+(enable|disable))`,
    String.raw`web\s+restart|web-holder\.ts|key-stopped|\b(hc|bd)\b`,
    String.raw`config\.toml|policy-trust\.json|questions\.(json|lock)|todo\.json|(handoffs|retired)\.jsonl|desk-prompts/|bercail/shep|\.(beads|env)\b`,
  ].join("|"),
);

// Quotes and backslashes go first: 'answer' and g\it are still the words.
function refusable(text: string): boolean {
  return refusalTriggers.test(text.replace(/['"\\]/g, ""));
}

// A write target the guard places from the cwd: not absolute, ~ or a $VAR.
function relativeTarget(target: string): boolean {
  return !/^[/~]/.test(target) && !/[$`]/.test(target);
}

const proofFixture =
  "Judges and builders must not use your bercail state. Make a scratch fixture under $TMPDIR instead, or run the proof in bercail sandbox.";

const proofRole = (role: string) => role === "judge" || role === "builder";

// The outer shell expands these even when it starts a sandbox. A shell inside
// the box has its own HOME, so check only the paths we can still place.
function proofPath(path: string, input: GuardInput): string {
  if (input.boxed) return path;
  return expandDirs(path, input.home)
    .replace(/^\$\{XDG_STATE_HOME:-([^}]*)\}/, (_, fallback) => process.env.XDG_STATE_HOME || fallback)
    .replace(/^\$(?:TMPDIR\b|\{TMPDIR\})/, (name) => input.tmpdir ?? name);
}

// Check operands, not command text: a fixture may itself end in .local/state/bercail.
function usesPersonalState(paths: string[], input: GuardInput, source: "tool" | "shell" | "cp"): boolean {
  if (!proofRole(input.role)) return false;
  const literal = source === "tool";
  const home = input.home ?? process.env.HOME;
  const state = stateDir();
  const standard = home && join(home, ".local/state/bercail");
  // scratch run makes this role's leased folder the root for its own probes.
  const own = process.env.BERCAIL_PROOF_DIR;
  const inside = (path: string) => {
    const under = (root: string) => path === root || path.startsWith(`${root}/`);
    const includesState = (root: string) => under(root) || (source === "cp" && path === dirname(root));
    return includesState(state) || (standard && includesState(standard)) || (own && under(dirname(own)) && !under(own));
  };
  return paths.some((word) => {
    const path = literal ? word : proofPath(word.replace(/^[\w-]+=/, ""), input);
    return (input.cwds ?? [input.cwd]).some((cwd) => {
      if (!cwd && !isAbsolute(path)) return false;
      const full = isAbsolute(path) ? path : `${cwd}/${path}`;
      if (inside(resolve(full))) return true;
      try {
        return inside(realpathSync.native(full));
      } catch {
        return false; // No existing file to read through a link.
      }
    });
  });
}

// The guard's own files and Shep's state. A literal path is a file tool's: Pi
// expands no $VAR in it, and toolPaths has already expanded its ~.
function writesGuardFiles(targets: string[], input: GuardInput, literal = false): boolean {
  const files = input.protectedFiles ?? [];
  const dirs = input.protectedDirs ?? [];
  return targets.some((target) => protectedTarget(target, input, files, dirs, literal));
}

// Any checkout's .beads/.env, by name or through a link. Unlike a protected
// folder, .beads itself and its other files are not migration settings.
function writesBeadsEnv(targets: string[], input: GuardInput, literal = false): boolean {
  return targets.some((target) => {
    const path = literal ? target : expandDirs(target, input.home);
    const unknown = !literal && (/[$`]/.test(path) || path.startsWith("~"));
    return (input.cwds ?? [input.cwd]).some((cwd) => {
      const full = isAbsolute(path) ? path : cwd && `${cwd}/${path}`;
      if (!full || unknown)
        return (
          basename(path) === ".env" ||
          (unknown && /[$`]/.test(basename(path)) && basename(dirname(full ?? path)) === ".beads")
        );
      try {
        // The directory can be an alias even when .env itself links out of it.
        return (
          resolve(full).endsWith("/.beads/.env") ||
          (basename(full) === ".env" && basename(canonical(dirname(full))) === ".beads") ||
          canonical(full).endsWith("/.beads/.env")
        );
      } catch {
        return true; // A link loop leaves the target unknown.
      }
    });
  });
}

function writesTodoFiles(targets: string[], input: GuardInput, literal = false): boolean {
  return targets.some((target) => protectedTarget(target, input, input.todoFiles ?? [], [], literal));
}

// An absolute path under /tmp, as written, and not in the agent's own TMPDIR,
// which may be there.
function inTmp(path: string, tmpdir: string): boolean {
  if (!isAbsolute(path)) return false;
  const full = resolve(path);
  const own = resolve(tmpdir);
  return (full === "/tmp" || full.startsWith("/tmp/")) && full !== own && !full.startsWith(`${own}/`);
}

// Where a command makes something, as its operands name it: mkdir's folders,
// mktemp's template or -p dir, git clone's and git worktree add's folder, tar
// -x's -C dir, rsync's and scp's destination, unzip's -d dir. A heuristic:
// another writer's flags (sort -o) are not read.
// git clone's and git worktree add's flags that take the next word as a value.
const cloneValue = new Set([
  "--depth",
  "-b",
  "--branch",
  "-o",
  "--origin",
  "-c",
  "--config",
  "--reference",
  "--reference-if-able",
  "--separate-git-dir",
  "--template",
  "-j",
  "--jobs",
  "--filter",
  "-u",
  "--upload-pack",
  "--shallow-since",
  "--shallow-exclude",
  "--bundle-uri",
  "--server-option",
]);
const worktreeValue = new Set(["-b", "-B", "--reason"]);

// A command's operands: past its flags, the values VALUED flags take, and --.
function operandsOf(args: string[], valued: Set<string>): string[] {
  const out: string[] = [];
  let ended = false;
  for (let i = 0; i < args.length; i++) {
    if (ended || !args[i].startsWith("-")) out.push(args[i]);
    else if (args[i] === "--") ended = true;
    else if (valued.has(args[i])) i++;
  }
  return out;
}

function madeAt(words: string[]): string[] {
  const [name, ...args] = words;
  const plain = (from = 0) => args.slice(from).filter((arg) => !arg.startsWith("-"));
  const valueOf = (flag: RegExp) =>
    args.flatMap((arg, i) => (flag.test(arg) ? [arg.replace(flag, "") || args[i + 1] || ""] : []));
  if (name === "mkdir") return plain();
  if (name === "mktemp") return [...plain(), ...valueOf(/^(-p|--tmpdir=?)/)];
  if (name === "unzip") return valueOf(/^-d/);
  if (name === "rsync" || name === "scp") return plain().length > 1 ? [plain().at(-1)!] : [];
  if (name === "tar" && args.some((arg) => /^-[^-]*x|^--(extract|get)$/.test(arg)))
    return valueOf(/^(-C|--directory=?)/);
  const git = parseGit(words, undefined);
  if (git?.sub === "clone") return operandsOf(git.args, cloneValue).slice(1, 2);
  if (git?.sub === "worktree" && git.args[0] === "add") return operandsOf(git.args.slice(1), worktreeValue).slice(0, 1);
  return [];
}

// A shell write under /tmp while the agent has its own TMPDIR. A removal's
// operands are not writes; its redirects are.
function writesInTmp(words: string[], redirected: string[], targets: string[], tmpdir: string | undefined): boolean {
  if (!tmpdir) return false;
  const paths = ["rm", "unlink", "shred"].includes(words[0]) ? redirected : [...targets, ...madeAt(words)];
  return paths.some((path) => inTmp(path, tmpdir));
}

// A read-only role's shell write goes where its write tool may, or into a mktemp -d
// dir, from each dir the shell may be in. The terminal devices are not files. A
// target the guard cannot place (a $VAR it does not know, or a relative path once
// the cwd is lost) passes, but not on another machine (hc exec --on), where none is.
function readOnlyTarget(target: string, input: GuardInput): boolean {
  if (/^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/.test(target)) return true;
  if (input.machine !== undefined) return false;
  const path = expandDirs(target, input.home);
  if (/[$`]/.test(path) || path.startsWith("~")) return true;
  if (input.cwdsCapped && !isAbsolute(path)) return false;
  const cwds = isAbsolute(path) ? [input.cwd] : (input.cwds ?? [input.cwd]);
  // A dir the guard lost passes only for itself: each known one is still checked.
  return cwds.every(
    (cwd) =>
      (cwd === undefined && !isAbsolute(path)) ||
      tempRoot(resolve(cwd ?? "/", path)) ||
      readOnlyWrite(path, input, cwd, true),
  );
}

// git commands that leave HEAD on its branch. Anything else, an alias included,
// may move it.
const keepsBranch = new Set([
  "status",
  "diff",
  "log",
  "show",
  "add",
  "commit",
  "push",
  "fetch",
  "pull",
  "merge",
  "cherry-pick",
  "revert",
  "stash",
  "tag",
  "config",
  "remote",
  "rev-parse",
  "ls-files",
  "ls-remote",
  "blame",
  "grep",
  "describe",
  "shortlog",
  "restore",
  "rm",
  "mv",
  "notes",
  "format-patch",
  "apply",
  "am",
  "clean",
  "gc",
  "fsck",
  "for-each-ref",
  "show-ref",
  "cat-file",
  "rev-list",
  "reflog",
  "help",
  "version",
  "var",
  "count-objects",
  "",
]);

function movesBranch(git: GitCall): boolean {
  // A visible status after a substitution is no proof that Git ran status.
  if (git.uncertainSub) return true;
  if (git.sub === "branch") return git.args.some((arg) => ["-m", "-M", "--move"].includes(arg));
  return !keepsBranch.has(git.sub);
}

// GIT_* variables that point git at another repo or index, and at other config.
const gitPlace = /^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|NAMESPACE)(=|$)/;
const gitConfigVar = /^GIT_CONFIG\w*(=|$)/;

// Config keys set through GIT_CONFIG_KEY_<n> or GIT_CONFIG_PARAMETERS.
function envConfigKeys(word: string): string[] {
  const key = /^GIT_CONFIG_KEY_\d+=(.*)$/s.exec(word);
  if (key) return [key[1]];
  const params = /^GIT_CONFIG_PARAMETERS=(.*)$/s.exec(word);
  if (!params) return [];
  return params[1]
    .split(/\s+/)
    .map((part) => part.replace(/['"]/g, "").split("=")[0])
    .filter(Boolean);
}

// git tag with a name creates or deletes a tag; -l, -v, and no name only read.
const tagListValue = new Set([
  "--contains",
  "--no-contains",
  "--points-at",
  "--merged",
  "--no-merged",
  "--sort",
  "--format",
  "--color",
  "--column",
]);

function tagWrites(args: string[]): boolean {
  let names = 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const name = arg.split("=")[0];
    if (["--delete", "--annotate", "--sign", "--local-user", "--force", "--message", "--file", "--edit"].includes(name))
      return true;
    if (arg === "--list" || arg === "--verify") return false;
    const cluster = shortCluster(arg);
    if (cluster !== undefined) {
      if (/^n\d*$/.test(cluster)) continue;
      // After -m, -F or -u the rest is a value, not flags (git tag -mrelease).
      if (/^[^mFu]*[lv]/.test(cluster)) return false;
      if (/[adsufmFe]/.test(cluster)) return true;
      continue;
    }
    if (arg.startsWith("--")) {
      if (tagListValue.has(arg)) i++;
      continue;
    }
    names++;
  }
  return names > 0;
}

// The risky key a git config command writes, if any. Reads are fine.
function configWrite(args: string[]): string | undefined {
  const reads = ["--get", "--get-all", "--get-regexp", "--get-urlmatch", "--list", "-l", "get", "list"];
  if (args.some((arg) => reads.includes(arg))) return undefined;
  return args.find((arg) => !arg.startsWith("-") && riskyConfig.test(arg));
}

function gitWrite(sub: string, args: string[]): boolean {
  const writes = "add commit push restore clean rm mv merge rebase cherry-pick revert am pull switch".split(" ");
  if (writes.includes(sub)) return true;
  if (sub === "reset" && args.some((arg) => arg === "--hard" || arg.startsWith("--hard"))) return true;
  if (
    sub === "checkout" &&
    (args.includes("--") || args.includes(".") || args.some((arg) => arg === "-f" || arg === "--force"))
  )
    return true;
  return false;
}

// A git step that changes HEAD, the index or refs: two at once race on index.lock, or one
// moves HEAD under the other (bercail-bwm3).
// Help, a dry run and apply's reports read only, as the first word after the subcommand,
// where no option before it can take it as its value (commit --message --dry-run), and no
// --no-* or --apply after it may undo it (apply --check --no-check).
function changesRepo({ sub, args }: GitCall): boolean {
  const undone = args.some((arg) => arg === "--apply" || arg.startsWith("--no-"));
  const first = undone ? "" : (args[0] ?? "");
  if (["--help", "-h", "--dry-run"].includes(first)) return false;
  if (["add", "stage", "rm", "mv"].includes(sub) && shortCluster(first)?.includes("n")) return false;
  const opts = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
  const flags = opts.map((arg) => shortCluster(arg) ?? "");
  const steps = "add stage rm mv commit reset rebase merge pull cherry-pick revert am checkout switch";
  if (`${steps} update-ref update-index read-tree`.split(" ").includes(sub)) return true;
  if (sub === "tag") return tagWrites(args);
  if (sub === "branch") return branchWrites(args);
  // These report on the patch instead of applying it, unless --apply is given too.
  const reports = ["--check", "--stat", "--numstat", "--summary"];
  if (sub === "apply" && reports.includes(first)) return false;
  // -p and -C take a value in the same word: -C3 is no --3way.
  if (sub === "apply")
    return opts.some(
      (arg, k) =>
        ["--index", "--cached", "--3way", "--intent-to-add"].includes(arg) || /[3N]/.test(flags[k].split(/[pC]/)[0]),
    );
  if (sub === "restore") return opts.some((arg, k) => arg === "--staged" || flags[k].split("s")[0].includes("S"));
  if (sub === "stash") return !["list", "show", "create"].includes(args[0]);
  return false;
}

// A git branch that makes, moves, copies or deletes a ref; a listing does not.
function branchWrites(args: string[]): boolean {
  if (args.some((arg) => /^--(delete|move|copy|force)$/.test(arg) || /[dDmMcCf]/.test(shortCluster(arg) ?? "")))
    return true;
  const list = /^--(list|all|remotes|show-current|contains|no-contains|merged|no-merged|points-at)(=|$)/;
  const listing = args.some((arg) => list.test(arg) || /[lar]/.test(shortCluster(arg) ?? ""));
  return !listing && args.some((arg) => !arg.startsWith("-"));
}

const gitBeside = (step: string, earlier: string) =>
  `${step} changes HEAD, the index or refs, and so does ${earlier} in an earlier call of this message. Pi runs a message's tool calls at once, so the two would race on .git/index.lock or move HEAD under each other. Send it again, alone, once that call has returned, or chain the steps with && in one call.`;

function publish(kind: "push" | "release", input: GuardInput, what = "this push"): GuardDecision {
  if (kind === "release")
    return askOr(
      input,
      "Allow this tag or release? This repo's policy leaves releases to the person.",
      headlessRelease,
      "publish",
    );
  return askOr(input, `Allow ${what}? No keeps it local for the person.`, headless, "publish");
}

// What a push sends, for its question: each ref and where it goes, so a command
// that also commits asks about its push alone (bercail-vzm1). via: the forge
// command that pushes, when it is not git push.
function pushWhat(facts: PushFacts, dests: string[], branch: string, via?: string): string {
  if (via) return `this push by ${via}`;
  const current = branch ? `the current branch (${branch})` : "the current branch";
  const named = (ref: string) => (ref === "HEAD" ? current : ref);
  const sent = facts.refspecs
    .filter((spec) => !spec.startsWith(":") && !spec.includes("*"))
    .map((spec) => {
      const [src, dst] = spec.split(":");
      return dst === undefined || dst === src || (src === "HEAD" && dst === branch)
        ? named(src)
        : `${named(src)} as ${dst}`;
    });
  const deletes = facts.deleted.map((ref) => `a delete of ${ref}`);
  const bare = facts.refspecs.length === 0 && facts.deleted.length === 0 && dests.includes("");
  const items = [
    ...sent,
    ...deletes,
    ...(bare ? [current] : []),
    ...(dests.includes("*") ? ["every branch"] : []),
    ...(facts.tags ? ["tags"] : []),
  ];
  return `this push${facts.remote ? ` to ${facts.remote}` : ""}: ${items.join(", ")}`;
}

// The policy for a git dir: need-policy until the wrapper has looked it up. A dir
// the guard cannot place gets the default, which loosens nothing.
function policyFor(dir: string | undefined, input: GuardInput): Policy | GuardDecision {
  if (dir === undefined || tempRoot(dir)) return defaultPolicy;
  return input.policies?.[dir] ?? { action: "need-policy", dir };
}

function isPolicy(value: Policy | GuardDecision): value is Policy {
  return !("action" in value);
}

function because(policy: Policy, key: string, value: string): string {
  return `${policy.repo}: ${key} = ${value} (${policy.from[key] ?? "repo"})`;
}

// "" in dests is the current branch.
function branchOf(dir: string | undefined, input: GuardInput): string | GuardDecision {
  if (dir === undefined || tempRoot(dir) || input.branchMoved) return "";
  return input.branches?.[dir] ?? { action: "need-branch", dir };
}

function decideRelease(dir: string | undefined, input: GuardInput): GuardDecision {
  const refused = noChange(input.role);
  if (refused) return refused;
  const policy = policyFor(dir, input);
  if (!isPolicy(policy)) return policy;
  if (policy.agentMayRelease) return approve(because(policy, "agent_may_release", "true"));
  if (input.role === "autopilot") return block(autopilotRelease);
  return publish("release", input);
}

// Shep's push that a Decisions answer may approve (bercail-gmd4): the whole command is
// one plain git push of objects named by hash, which no ref can shadow (^{commit}), to
// full refs, so what the guard checks is what git sends, and it runs to the card's URL, so
// no call beside it can move either (the handler checks those calls, notBeside).
// Anything else, or a push today's rules do not ask about, is decided as before.
const hashRefspec = /^([0-9a-f]{40}|[0-9a-f]{64})\^\{(commit|tag)\}:refs\/(heads|tags)\/[\w./-]+$/;
const plainWord = /^[\w./:@=-]+$/;
const remoteName = /^[A-Za-z0-9][\w.-]*$/;
const answerablePush =
  "it is not written the one way an answer can approve, git -C <absolute folder> push <remote> '<full hash>^{commit}:<full ref>' (a tag object: ^{tag}), with no flags and no special characters in the folder or ref";

function approvable(git: GitCall, input: GuardInput): PushRequest | undefined {
  if (input.role !== "shep" || !input.sole || git.dir === undefined || git.config.length) return undefined;
  // At most one -C, to an absolute path without .., so the folder the helper checks is the one git uses.
  const [flag, folder = "", ...more] = git.global;
  if (
    more.length ||
    (flag !== undefined && (flag !== "-C" || !/^\/[\w./@-]*$/.test(folder) || /\/\.\.(\/|$)/.test(folder)))
  )
    return undefined;
  // No flags: the remote, then each <hash>^{commit}:<full ref>.
  const [remote, ...refspecs] = git.args;
  if (!remote || !remoteName.test(remote) || !refspecs.length || !refspecs.every((spec) => hashRefspec.test(spec)))
    return undefined;
  return { dir: git.dir, remote, refspecs };
}

function decidePush(
  args: string[],
  dir: string | undefined,
  input: GuardInput,
  via?: string,
  plain?: PushRequest,
): GuardDecision {
  const decision = pushPolicy(args, dir, input, via);
  return plain && decision.action === "ask" ? { ...decision, push: plain } : decision;
}

function pushPolicy(args: string[], dir: string | undefined, input: GuardInput, via?: string): GuardDecision {
  // Shep's restack push, as the whole command, asks under every policy, so it goes to a
  // guard card that pins it (pinLease). Inside another command it is any other force push.
  const restack = input.role === "shep" && input.sole ? restackOf(args) : undefined;
  if (restack)
    return isMainRef(restack.lease.ref) ? block(leaseToMain) : askOr(input, leaseAsk(restack), force, "publish");
  // A delete of landed CI refs, or of one leftover branch, asks the same way, and goes to a
  // card that pins each (pinLandDeletes); only as the one call of its message (bercail-lgrx).
  const landed = input.role === "shep" && input.sole ? landDeletesOf(args) : undefined;
  if (landed) return input.beside ? block(landDeleteBeside) : askOr(input, landDeleteAsk(landed), force, "publish");
  const facts = pushFacts(args);
  if (facts.force) {
    if (input.role === "shep" && input.pipeOrRedirect) {
      const push = restackOf(args);
      if (push ? !isMainRef(push.lease.ref) : landDeletesOf(args))
        return block("Force-push is blocked by a pipe or redirect. Run git push on its own.");
    }
    return forceFor(input);
  }
  if (facts.plus) return block(plusRef);
  if (facts.mirror) return block(mirror);
  if (facts.deleteMain) return block(deleteMain);
  if (hasNoVerify("push", args)) return block(noVerify);
  const refused = noChange(input.role);
  if (refused) return refused;
  // Nothing leaves the machine: no policy, branch or release rule applies (bercail-zjjy). Only
  // as the whole command and the only tool call, so nothing re-points the remote after the read.
  const scratch = input.scratchPush;
  if (
    scratch &&
    input.sole &&
    input.alone &&
    dir === scratch.dir &&
    facts.remote === scratch.remote &&
    scratchPushArgs(args, facts)
  )
    return warn(scratchPushed(scratch.url));

  let decision: GuardDecision = allow;
  const release = facts.tags || facts.refspecs.some(specIsTag) || facts.deleted.some(isTagRef);
  if (release) decision = worse(decision, decideRelease(dir, input));
  const dests = [
    ...facts.refspecs.filter((spec) => !specIsTag(spec)).map((spec) => (refDest(spec) === "HEAD" ? "" : refDest(spec))),
    ...facts.deleted.filter((ref) => !isTagRef(ref)),
  ];
  // A bare push sends the current branch; a push of tags alone sends no branch.
  if (facts.refspecs.length === 0 && facts.deleted.length === 0 && !args.includes("--tags") && !facts.every)
    dests.push("");
  if (facts.every) dests.push("*");
  if (dests.length === 0 || decision.action === "block") return decision;
  const hitsMain = (dest: string) => dest.includes("*") || (dest !== "" && isMainRef(dest));

  if (input.role === "autopilot") {
    if (dests.some(hitsMain)) return block(toMain);
    if (dests.includes("")) {
      const branch = branchOf(dir, input);
      if (typeof branch !== "string") return branch;
      if (branch === "") return worse(decision, askOr(input, unknownBranchAsk, unknownBranch, "publish"));
      if (isMainRef(branch)) return block(toMain);
    }
    return worse(decision, approve("autopilot pushes its pull request branch"));
  }

  // Only a push that is the whole command and the only tool call of its message: nothing
  // beside it may change the repo or config deskBranchAt read before it ran.
  if (input.role === "" && input.deskBranch && input.sole && input.alone) {
    const own = ownDeskPush(args, facts, dir, input.deskBranch, input);
    if (typeof own !== "boolean") return own;
    if (own) return worse(decision, approve(deskPush(input.deskBranch.branch)));
  }

  const policy = policyFor(dir, input);
  if (!isPolicy(policy)) return policy;
  if (facts.every && policy.entire) return block(pushAllEntire);
  if (policy.push === "main") return worse(decision, approve(because(policy, "push", "main")));
  if (policy.push === "branch") {
    let toMainRef = dests.some(hitsMain);
    if (!toMainRef && dests.includes("")) {
      const branch = branchOf(dir, input);
      if (typeof branch !== "string") return branch;
      toMainRef = branch === "" || isMainRef(branch);
    }
    if (!toMainRef) return worse(decision, approve(because(policy, "push", "branch")));
  }
  const branch = dir === undefined || input.branchMoved ? "" : (input.branches?.[dir] ?? "");
  return worse(decision, publish("push", input, pushWhat(facts, dests, branch, via)));
}

const deskPush = (branch: string) => `a desk pushes its own branch (${branch}), which its handoff record names`;

// Flags that change neither what a push sends nor where: any other (--repo, --prune,
// --receive-pack, ...) asks as before.
const deskPushFlags = new Set([
  "-u",
  "--set-upstream",
  "-q",
  "--quiet",
  "-v",
  "--verbose",
  "-n",
  "--dry-run",
  "--porcelain",
  "--progress",
  "--no-progress",
]);

// --tags selects the tags itself; --follow-tags adds to the refs named, never to a default
// push. Neither gets the scratch exception with a delete or the matching refspec (:).
function scratchPushArgs(args: string[], facts: PushFacts): boolean {
  if (facts.tags && (facts.deleted.length || (args.includes("--follow-tags") && !facts.refspecs.length))) return false;
  return args.every(
    (arg) => !arg.startsWith("-") || deskPushFlags.has(arg) || arg === "--tags" || arg === "--follow-tags",
  );
}

// No global option, or one -C to an absolute folder with no . or .. part: git runs in the
// folder the guard names, whatever links it holds.
function plainGlobal(global: string[]): boolean {
  const [flag, folder = "", ...more] = global;
  if (flag === undefined) return true;
  return flag === "-C" && !more.length && isAbsolute(folder) && !/(^|\/)\.\.?(\/|$)/.test(folder);
}

// A candidate for ownDeskPush, before any git or remote read. With -C, only
// the literal git -C <desk worktree> push origin <branch> qualifies.
function deskPushCandidate(command: string, cwd: string): GitCall | undefined {
  const words = command.trim().split(/ +/);
  const git = parseGit(words, undefined);
  if (git?.sub !== "push") return undefined;
  const facts = pushFacts(git.args);
  if (
    facts.remote !== "origin" ||
    !facts.refspecs.length ||
    git.args.some((arg) => arg.startsWith("-") && !deskPushFlags.has(arg))
  )
    return undefined;
  if (!git.global.length) return git;
  const [flag, folder, ...more] = git.global;
  if (flag !== "-C" || !folder || more.length || git.args.length !== 2) return undefined;
  if (command !== command.trim() || !words.every((word) => plainWord.test(word))) return undefined;
  try {
    // Git follows links before .., unlike resolve() or join().
    const at = isAbsolute(folder) ? folder : `${cwd}/${folder}`;
    if (realpathSync.native(at) === cwd) return git;
  } catch {
    return undefined;
  }
}

// A desk's push of only its own branch to origin, from its worktree, with refspecs named:
// a bare push follows push.default, which may send more. Each refspec sends the branch (or
// HEAD on it) to the branch, a :dst in full; where git config maps a refspec with no :dst
// (own.mapped), each names it. Deletes, tags and --all ask as before.
function ownDeskPush(
  args: string[],
  facts: PushFacts,
  dir: string | undefined,
  own: { path: string; branch: string; mapped: boolean },
  input: GuardInput,
): boolean | GuardDecision {
  if (dir !== own.path || facts.remote !== "origin" || !facts.refspecs.length) return false;
  if (args.some((arg) => arg.startsWith("-") && !deskPushFlags.has(arg))) return false;
  if (facts.deleted.length || facts.tags || facts.every) return false;
  const names = [own.branch, `refs/heads/${own.branch}`];
  let head = false;
  for (const spec of facts.refspecs) {
    const [src, dst] = spec.includes(":")
      ? [spec.slice(0, spec.indexOf(":")), spec.slice(spec.indexOf(":") + 1)]
      : [spec];
    // git resolves a short :dst against the remote's refs, a tag of that name included.
    if (dst === undefined ? own.mapped : dst !== names[1]) return false;
    if (src === "HEAD") head = true;
    else if (!names.includes(src)) return false;
  }
  if (!head) return true;
  const branch = branchOf(dir, input);
  return typeof branch === "string" ? branch === own.branch : branch;
}

// A commit is local and reversible, so it runs in every repo with a warning; only
// a push publishes. Read-only roles and background Shep never commit.
function decideCommit(input: GuardInput): GuardDecision {
  if (readOnlyRole(input.role)) return input.boxed ? allow : block(readOnly);
  if (input.role === "shep-bg") return block(shepBgCommit);
  if (input.role === "autopilot") return approve("autopilot commits to its pull request branch");
  return warn(input.role === "shep" ? shepCommit : deskCommit);
}

// unread: the segment has a substitution, which the split reading leaves out, or a word bash
// may pass otherwise than the guard reads it.
function decideGit(git: GitCall, input: GuardInput, unread: boolean): GuardDecision {
  const { sub, args } = git;
  if (hasNoVerify(sub, args) && ["commit", "push", "merge", "rebase"].includes(sub)) return block(noVerify);
  const risky = git.config.find((key) => riskyConfig.test(key)) ?? (sub === "config" ? configWrite(args) : undefined);
  if (risky) return configBlock(risky);
  if (sub === "push") {
    // The live guard already removed the one -C a desk's own push may use.
    // A scratch push may name its folder with -C: scratchAt read the remote from there.
    const here = {
      ...input,
      deskBranch: git.global.length === 0 ? input.deskBranch : undefined,
      scratchPush: plainGlobal(git.global) ? input.scratchPush : undefined,
    };
    const decision = decidePush(args, git.dir, here, undefined, approvable(git, input));
    // A $( ), backtick or $NAME may name main, add --force, or become more words (bercail-9bfs);
    // a $(mktemp -d) is in the words as a tempPrefix path. A refusal keeps its own reason.
    const hidden = unread || input.wrapperArgs || args.some((arg) => /[$`]/.test(arg) || arg.includes(tempPrefix));
    if (!hidden || decision.action === "block") return decision;
    if (input.wrapperArgs && input.role === "autopilot") return block(unreadPush);
    return worse(decision, askOr(input, unreadPushAsk, unreadPush, "publish"));
  }
  if (sub === "tag" && tagWrites(args)) {
    const tag = input.scratchTag;
    if (
      tag &&
      input.sole &&
      input.alone &&
      plainGlobal(git.global) &&
      git.dir === tag.dir &&
      args.join(" ") === tag.args
    )
      return noChange(input.role) ?? warn(scratchTagged(tag.common));
    return decideRelease(git.dir, input);
  }
  if (sub === "commit") return decideCommit(input);
  if (gitWrite(sub, args) && !input.boxed) {
    const refused = noChange(input.role);
    if (refused) return refused;
  }
  return allow;
}

function lookup(decision: GuardDecision): boolean {
  return ["need-branch", "need-policy", "need-entire-help", "need-terminal"].includes(decision.action);
}

// A refusal wins, then a lookup, then an ask. Warnings add up, once each, and so does
// what two asks may do.
function worse(current: GuardDecision, next: GuardDecision): GuardDecision {
  if (next.action === "block" || current.action === "block") return next.action === "block" ? next : current;
  if (lookup(next)) return next;
  if (lookup(current)) return current;
  const warned = (d: GuardDecision) => ("warnings" in d && d.warnings) || [];
  const warnings = [...new Set([...warned(current), ...warned(next)])];
  const extra = warnings.length ? { warnings } : {};
  const reach = (d: GuardDecision) => (d.action === "ask" && d.may) || [];
  const may = [...new Set([...reach(current), ...reach(next)])];
  if (next.action === "ask") return { ...next, ...extra, ...(may.length ? { may } : {}) };
  if (current.action === "ask") return { ...current, ...extra, ...(may.length ? { may } : {}) };
  const approved = [
    ...(current.action === "allow" ? (current.approved ?? []) : []),
    ...(next.action === "allow" ? (next.approved ?? []) : []),
  ];
  return { action: "allow", ...(approved.length ? { approved } : {}), ...extra };
}

// Where a cd or pushd leaves the shell, or undefined when the guard cannot tell.
function cdTarget(
  words: string[],
  cwd: string | undefined,
  home: string | undefined,
  physical = false,
): string | undefined {
  const args = words.slice(1).filter((word) => !/^-[LPe@]+$/.test(word));
  if (args[0] === "--") args.shift();
  let target = args[0] ?? home;
  if (target === undefined || target === "-" || /[$`*?]/.test(target)) return undefined;
  if (target === "~" || target.startsWith("~/")) {
    if (home === undefined) return undefined;
    target = home + target.slice(1);
  }
  if (target.startsWith("~")) return undefined;
  return placeIn(cwd, target, physical);
}

// NAME=value set once, outside a pipe or a skipped branch, and only to a
// mktemp -d dir: what $NAME and \${NAME} mean until a subshell closes.
type TempVars = Map<string, { value: string; chained: boolean }>;

const declares = new Set(["export", "declare", "typeset", "readonly"]);

// Words that start code which may run in another order, more than once, or not at
// all: past one, the guard no longer knows what a variable holds.
const compound = new Set([
  "if",
  "then",
  "else",
  "elif",
  "fi",
  "while",
  "until",
  "do",
  "done",
  "for",
  "select",
  "case",
  "esac",
  "function",
  "{",
  "}",
  "!",
]);

// Every other spelling of the name may set it: read d, for d, printf -v d, and a
// value glued to a flag, printf -vd. A flag of its own such as mktemp -d, or a path
// part such as $d/r, cannot.
function assignedOnce(command: string, name: string): boolean {
  const spelled = `(?:(?<![\\w$./-])(?<!\\$\\{)|(?<=(?:^|[^\\w$-])-[A-Za-z]+))${name}(?!\\w)`;
  return (command.match(new RegExp(spelled, "g")) ?? []).length === 1;
}

function recordTemps(command: string, segment: Segment, words: string[], vars: TempVars): void {
  const plain = ["", ";", "\n", "&&"].includes(segment.before) && ["", ";", "\n", "&&"].includes(segment.after);
  const head = declares.has(words[0]) ? 1 : 0;
  const rest = words.slice(head);
  const pure =
    !segment.redirects.length && rest.every((word) => assign.test(word) || (head === 1 && word.startsWith("-")));
  for (const word of rest.filter((w) => assign.test(w))) {
    const name = word.slice(0, word.indexOf("="));
    const value = word.slice(name.length + 1);
    if (plain && pure && tempRoot(value) && !/[$`]/.test(value) && assignedOnce(command, name))
      vars.set(name, { value, chained: segment.before === "&&" });
    else vars.delete(name);
  }
}

function expandTemps(word: string, vars: TempVars): string {
  return word.replace(
    /\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g,
    (ref, braced?: string, bare?: string) => vars.get(braced ?? bare ?? "")?.value ?? ref,
  );
}

// op's global flags that take a value.
const opValue = new Set(["--account", "--config", "--encoding", "--format", "--session"]);

// Global flags may precede the group or its verb.
function pastOpFlags(words: string[]): string[] {
  let i = 1;
  while (i < words.length && (!words[i] || words[i].startsWith("-"))) i += opValue.has(words[i]) ? 2 : 1;
  return words.slice(i);
}

// op's words from its subcommand on, past the global flags; undefined when it is not op,
// or asks for help, which prints no secret. A --help after op run's -- is its command's.
function opArgs(words: string[]): string[] | undefined {
  const cmd = commandWords(words);
  if (cmd.length === 0 || basename(cmd[0]) !== "op") return undefined;
  const own = cmd.includes("--") ? cmd.slice(0, cmd.indexOf("--")) : cmd;
  if (own.some((word) => word === "--help" || word === "-h")) return undefined;
  return pastOpFlags(cmd);
}

// op read, op inject, and op item get with --fields, --otp or --reveal print a secret.
function readsSecret(words: string[]): boolean {
  const args = opArgs(words);
  if (!args) return false;
  if (args[0] === "read" || args[0] === "inject") return true;
  return args[0] === "item" && args.includes("get") && args.some((word) => /^--(fields|otp|reveal)(=|$)/.test(word));
}

// op that lists or reveals the vault wherever its output goes: item or vault list,
// item get --reveal or as JSON (concealed fields not shown masked there), op run
// --no-masking, and service accounts. RAW has the assignments before op.
function revealsVault(words: string[], raw: string[]): boolean {
  const args = opArgs(words);
  if (!args) return false;
  const group = args[0];
  const [verb] = pastOpFlags(args);
  const item = group === "item" || group === "items";
  if ((item || group === "vault" || group === "vaults") && (verb === "list" || verb === "ls")) return true;
  if (group === "service-account" || group === "sa") return true;
  const all = commandWords(words);
  const own = all.includes("--") ? all.slice(0, all.indexOf("--")) : all;
  if (group === "run") return own.includes("--no-masking");
  const json =
    raw.some((word) => /^OP_FORMAT=json$/i.test(word)) ||
    own.some((word, i) => /^--format=json$/i.test(word) || (word === "--format" && /^json$/i.test(own[i + 1] ?? "")));
  return item && verb === "get" && (json || own.some((word) => /^--reveal(=|$)/.test(word)));
}

// Where op read or op inject sends the secret when it shows it: no -o, or an -o
// the guard cannot place outside the worktree, and stdout not sent to /dev/null.
function showsSecret(words: string[], redirects: Redirect[], input: GuardInput): boolean {
  const args = opArgs(words);
  if (!args || !(args[0] === "read" || args[0] === "inject") || input.captured || !input.deskSecret) return false;
  const at = args.findIndex((word) => /^(-o|--out-file)(=|$)/.test(word));
  if (at < 0) return redirectedFd(redirects, "1", undefined, ({ target }) => target) !== "/dev/null";
  let out = args[at].includes("=") ? args[at].slice(args[at].indexOf("=") + 1) : (args[at + 1] ?? "");
  if (out.startsWith("~/") && input.home) out = join(input.home, out.slice(2));
  const path = placeIn(input.cwd, out);
  if (path === undefined) return true;
  if (tempRoot(path)) return false;
  const root = input.deskSecret.root;
  return [root, "/dev", "/proc"].some((dir) => path === dir || path.startsWith(`${dir}/`));
}

// Follow one stream through the ordered redirects. A file's name matters for stdout,
// but only literal input matters for a shell script. An fd is its number: 01 is 1.
function redirectedFd(
  redirects: Redirect[],
  stream: string,
  initial: string | undefined,
  open: (redirect: Redirect) => string | undefined,
): string | undefined {
  const number = (fd: string) => (/^\d+$/.test(fd) ? String(Number(fd)) : fd);
  const fds = new Map([[stream, initial]]);
  for (const redirect of redirects) {
    const { fd, op, target } = redirect;
    const from = number(fd || (op.startsWith("<") ? "0" : "1"));
    if (op === "&>" || op === "&>>") {
      fds.set("1", open(redirect));
      fds.set("2", open(redirect));
    } else if (op === ">&" || op === "<&") {
      if (target === undefined) return undefined;
      // N>&M copies M; N>&M- moves it, closing M; >&- closes N; >&file and 1>&file send both.
      const dup = /^(\d+)(-?)$/.exec(target);
      if (dup) {
        fds.set(from, fds.get(number(dup[1])));
        if (dup[2]) fds.delete(number(dup[1]));
      } else if (target === "-") fds.delete(from);
      else if (op === ">&" && from === "1") {
        fds.set("1", open(redirect));
        fds.set("2", open(redirect));
      } else return undefined;
    } else fds.set(from, open(redirect));
  }
  return fds.get(stream);
}

// The segment prints the environment, or the token's variable by name: a bare env,
// printenv, set, export or declare. $OP_SERVICE_ACCOUNT_TOKEN itself is decideBash's.
function printsEnv(words: string[], raw: string[]): boolean {
  if (words.length === 0) return raw.some((word) => basename(word) === "env");
  const cmd = basename(words[0]);
  const names = words.slice(1).filter((word) => !word.startsWith("-") && !word.startsWith("+"));
  if (cmd === "set") return words.length === 1;
  if (!["printenv", "export", "declare", "typeset"].includes(cmd)) return false;
  return names.length === 0 || names.some((name) => name.split("=")[0] === "OP_SERVICE_ACCOUNT_TOKEN");
}

// The ways a command can spell PATH under HOME.
function spellings(path: string, home: string | undefined): string[] {
  if (!home || !path.startsWith(`${home}/`)) return [path];
  const rest = path.slice(home.length);
  return [path, `~${rest}`, `$HOME${rest}`, `\${HOME}${rest}`];
}

// The secret's folder, when it is one of its own: not HOME, not above it.
function secretDir(file: string, home: string | undefined): string | undefined {
  const dir = dirname(file);
  return dir === "/" || (home && (home === dir || home.startsWith(`${dir}/`))) ? undefined : dir;
}

// The command names the secret file, its folder, or the shim's variable, or decrypts
// a systemd credential.
function namesSecret(command: string, file: string, home: string | undefined): boolean {
  const dir = secretDir(file, home);
  const names = [...spellings(file, home), `/${basename(file)}`, "BERCAIL_OP_SERVICE_ACCOUNT"];
  if (dir) names.push(...spellings(dir, home));
  return names.some((name) => command.includes(name)) || /systemd-creds\b[^\n;|&]*\bdecrypt\b/.test(command);
}

// A tool's PATH is the secret file or in its folder. For grep, which reads what is
// under PATH, so is a folder above it below HOME (~/.config, ~/.config/bercail).
function inSecret(tool: string, path: string, file: string, home: string | undefined): boolean {
  const dir = secretDir(file, home);
  if (path === file || (dir !== undefined && (path === dir || path.startsWith(`${dir}/`)))) return true;
  return tool === "grep" && !!home && path.startsWith(`${home}/`) && file.startsWith(`${path}/`);
}

// The words without a ( subshell's parens, which tokenize makes words of their own:
// (git commit) runs git commit.
function unparen(words: string[], quoted: boolean[]): string[] {
  return words.filter((word, i) => !(["(", ")"].includes(word) && !quoted[i]));
}

// The segment runs op that prints a secret, itself, in a sh -c script, in a command a
// runner or hc starts, or in a >( ), whose output is the segment's.
function segmentReadsSecret(segment: Segment, split = false): boolean {
  const all = unparen(segment.words, segment.quoted);
  return [all, withoutEmpties(all)].some((words) => wordsReadSecret(commandWords(words), segment, split));
}

function wordsReadSecret(words: string[], segment: Segment, split: boolean): boolean {
  const scripts = shellScripts(words.map((word, i) => (i === 0 ? basename(word) : word)));
  const started = runWords(words)?.words;
  const outputs = segment.subs.filter((_, k) => !segment.captured[k]);
  const bodies = [...scripts.map(({ script }) => script), started && argvText(started), ...outputs];
  return (
    readsSecret(words) ||
    bodies.some(
      (body) =>
        body !== undefined && segmentsOf(body, "secret", split).some((inner) => segmentReadsSecret(inner, split)),
    )
  );
}

// 2>&1 in $(op read ...): op's error text becomes the value, and passes a check.
function joinsErrors(segment: Segment): boolean {
  return segment.redirects.some(({ fd, op, target }) => fd === "2" && op === ">&" && target === "1");
}

// The names a plain assignment sets, export and local included; undefined when it runs a command.
// A redirect can fail before the assignment runs.
function assignedNames(segment: Segment): { names: string[]; exported: boolean } | undefined {
  if (segment.redirects.length) return undefined;
  let words = segment.words;
  while (shellPrefixes.has(words[0])) words = words.slice(1);
  const head = declares.has(words[0]) || words[0] === "local";
  const flags = head ? words.slice(1).filter((word) => word.startsWith("-")) : [];
  const rest = head ? words.slice(1).filter((word) => !word.startsWith("-")) : words;
  if (rest.length === 0 || !rest.every((word) => assign.test(word))) return undefined;
  const exported = words[0] === "export" || flags.some((flag) => /^-\w*x/.test(flag));
  return { names: rest.map((word) => word.slice(0, word.indexOf("="))), exported };
}

// The segment at j runs exit, or opens a { } or then body that does. return is no
// check: at a script's top level it fails and the shell goes on. Neither is an exit
// in a pipe or behind &, which ends only a subshell.
function exits(segments: Segment[], j: number): boolean {
  let found = false;
  for (let k = j; k < segments.length; k++) {
    const segment = segments[k];
    if (["|", "&"].includes(segment.after) || segment.before === "|") return false;
    let words = segment.words;
    const opens = ["then", "{"].includes(words[0]);
    while (["then", "{"].includes(words[0])) words = words.slice(1);
    if (words[0] === "exit") found = true;
    if (k === j && !opens) return found;
    if (words.some((word) => ["}", "fi", "else", "elif", "if", "while", "until", "for", "case"].includes(word)))
      return found;
  }
  return false;
}

// [ -n "$X" ], [[ -z $X ]] or test -n "$X", maybe after if, where a skipped test
// cannot hide: its flag and name. [ and test need "$X" quoted, since an empty X
// leaves [ -n ], which is true.
function testOf(segment: Segment): { flag: string; name: string; inIf: boolean } | undefined {
  if (segment.redirects.length || !["", ";", "\n", "&&"].includes(segment.before)) return undefined;
  const at = segment.marked[0] === "if" ? 1 : 0;
  const words = segment.marked.slice(at);
  const brackets = words.length === 4 && words[0] === "[[" && words[3] === "]]";
  const single =
    (words.length === 4 && words[0] === "[" && words[3] === "]") || (words.length === 3 && words[0] === "test");
  const name = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})$/.exec(words[2] ?? "");
  if (!name || !["-n", "-z"].includes(words[1])) return undefined;
  if (!brackets && !(single && segment.quoted[at + 2])) return undefined;
  return { flag: words[1], name: name[1] ?? name[2], inIf: at === 1 };
}

// [ -n "$X" ] || exit, [ -z "$X" ] && exit, test -n "$X" || { ...; exit; },
// if [ -z "$X" ]; then ...; exit; fi: the name it stops the shell on when empty.
// After &&, only the || form: when what came before fails, its exit still runs.
function checkedName(segments: Segment[], i: number): string | undefined {
  const segment = segments[i];
  const test = testOf(segment);
  if (!test) return undefined;
  const orExit = !test.inIf && test.flag === "-n" && segment.after === "||";
  const stops =
    orExit ||
    (segment.before !== "&&" &&
      (test.inIf
        ? test.flag === "-z" && segments[i + 1]?.words[0] === "then"
        : test.flag === "-z" && segment.after === "&&"));
  return stops && exits(segments, i + 1) ? test.name : undefined;
}

function refersTo(text: string, name: string): boolean {
  return new RegExp(String.raw`\$\{?${name}(?!\w)`).test(text);
}

// Shep's mistake secret-pipe-no-pipefail, twice: op failed or its prompt was dismissed,
// and what it fed still ran, typing or sending an empty password. True when, in this command,
// op's secret goes into a pipe or straight into a command, or a variable that holds
// it is used, or exported, before a check stops the shell when it is empty.
function feedsEmptySecret(command: string, split = false): boolean {
  const segments = segmentsOf(command, "secret", split);
  // Names that hold op's secret and are not checked yet; true when exported.
  const unchecked = new Map<string, boolean>();
  // Names a [ -n "$X" ] && earlier in this && chain vouches for.
  const guarded = new Set<string>();
  let read = false;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment.before !== "&&") guarded.clear();
    read ||= segmentReadsSecret(segment, split);
    if (segmentReadsSecret(segment, split) && segment.after === "|") return true;
    // { op read; } | curl: the group's output, op's included, goes into the pipe.
    const closes = segment.words.some((word) => ["}", "done", "fi", "esac"].includes(word) || word.endsWith(")"));
    if (read && closes && segment.after === "|") return true;
    for (const name of unchecked.keys()) if (segment.docs.some((line) => refersTo(line, name))) return true;
    const checked = checkedName(segments, i);
    if (checked) {
      unchecked.delete(checked);
      continue;
    }
    const test = testOf(segment);
    if (test && !test.inIf && test.flag === "-n" && segment.after === "&&") {
      guarded.add(test.name);
      continue;
    }
    // ${X:?} stops the shell on an empty X, unless a pipe, a & or a ( runs it in a subshell.
    const ownShell =
      ["", ";", "\n", "&&"].includes(segment.before) &&
      !["|", "&"].includes(segment.after) &&
      !segment.words[0]?.startsWith("(");
    if (ownShell)
      for (const name of unchecked.keys())
        if (segment.marked.some((word) => word.includes(`\${${name}:?`))) unchecked.delete(name);
    for (const [name, exported] of unchecked) {
      if (guarded.has(name)) continue;
      const named = declares.has(segment.words[0]) && segment.words.includes(name);
      const targets = segment.redirects.map(({ text }) => text);
      const used = [...segment.marked, ...targets, ...segment.subs].some((text) => refersTo(text, name));
      if (exported || named || used) return true;
    }
    // A >( )'s output is shown, not held: an assignment from one holds a /dev/fd path.
    const readers = segment.subs
      .filter((_, k) => segment.captured[k])
      .flatMap((sub) => segmentsOf(sub, "secret", split).filter((inner) => segmentReadsSecret(inner, split)));
    if (readers.some(joinsErrors)) return true;
    if (readers.length === 0) continue;
    const assigned = assignedNames(segment);
    if (!assigned) return true;
    for (const name of assigned.names) unchecked.set(name, assigned.exported);
  }
  return false;
}

// The programs that run a command as root, on the person's password or key.
const asRoot = new Set(["sudo", "sudoedit", "doas", "pkexec", "run0"]);

// The command runs as root: one of asRoot leads WORDS, or is a wrapper commandWords read past.
const runsAsRoot = (words: string[], dropped: Dropped) =>
  [...dropped.names, basename(words[0] ?? "")].some((name) => asRoot.has(name));

// sudo --version, env A=1 pkexec --help: they print and run nothing as root.
function rootHelp(raw: string[]): boolean {
  const [program, flag, ...rest] = raw.slice(raw.findIndex((word) => word !== "env" && !assign.test(word)));
  return asRoot.has(basename(program ?? "")) && ["--version", "--help"].includes(flag) && rest.length === 0;
}

// bercail root: the person answers it in the polkit dialog, so a desk is not asked twice
// and Shep may run it. Its command is judged as its own (runWords). HIDDEN: bash may pass
// other words than these.
function decideRoot(words: string[], input: GuardInput, hidden: boolean): GuardDecision {
  if (basename(words[0]) !== "bercail" || words[1] !== "root" || words.slice(2).join() === "--help") return allow;
  const refused = noChange(input.role) ?? (input.hasUI ? undefined : block(rootHeadless));
  if (refused) return refused;
  const [issue, id, why, text, end, ...command] = words.slice(2);
  const shaped = issue === "--issue" && why === "--why" && end === "--" && command.length > 0;
  // A word with a space came quoted, so bash expands no glob in it.
  const expands = (word: string) => /[$`]/.test(word) || (!/\s/.test(word) && /[*?[\]{}~]/.test(word));
  return !shaped || hidden || [id, text, ...command].some(expands) ? block(rootShape) : allow;
}

// Runners that start the program or script named after their own flags, and the flags
// that take a value. npm starts it from a subcommand, pnpm, yarn and bun from one or by its
// name alone, and op run after its --.
const runners: Record<string, string[]> = {
  npx: ["-p", "--package", "-w", "--workspace", "--prefix", "--script-shell"],
  bunx: ["-p", "--package", "--cwd"],
  vpx: [],
  node: ["-r", "--require", "--import", "--loader"],
  tsx: ["-r", "--require", "--import", "--tsconfig"],
  npm: ["-w", "--workspace", "--prefix", "--package", "--script-shell"],
  mise: ["-C", "--cd", "-E", "--env", "-j", "--jobs"],
  "systemd-run": (
    "-H --host -M --machine -C --capsule -u --unit --description --slice --service-type -p --property --uid --gid --nice " +
    "--working-directory --root-directory -E --setenv --on-active --on-boot --on-startup --on-unit-active " +
    "--on-unit-inactive --on-calendar --timer-property --path-property --socket-property"
  ).split(" "),
  pnpm: ["-F", "--filter", "--filter-prod", "-C", "--dir"],
  yarn: ["--cwd", "-p", "--package"],
  bun: ["--cwd", "-c", "--config"],
};
const runnerSubs: Record<string, string[]> = {
  npm: ["exec", "x"],
  mise: ["exec", "x"],
  pnpm: ["exec", "dlx"],
  yarn: ["run", "exec", "dlx"],
  bun: ["x", "run", "exec"],
};
// pnpm NAME and yarn NAME run a package.json script or a program, unless NAME is a command of
// their own. These are the ones the guard would read as the program of the same name.
const runnerOwn: Record<string, string[]> = {
  pnpm: ["env", "install", "ln", "rm", "unlink"],
  yarn: ["install", "unlink"],
};
// Options after which the runner does not run a file: a shell's -c script, python's -c
// code or -m module, node's -e code or --check.
const notRun: Record<string, RegExp> = {
  bash: /^-[a-z]*c/,
  sh: /^-[a-z]*c/,
  python: /^-[a-zA-Z]*[cm]/,
  python3: /^-[a-zA-Z]*[cm]/,
  node: /^(-[ecp]|--eval|--print|--check)$/,
  tsx: /^(-[ep]|--eval|--print)$/,
};
const shellValue = ["-o", "+o", "-O", "+O", "-W", "-X"];
// Runner options that move the folder it starts the command in. A workspace, a filter or
// a prefix picks one the guard cannot place.
const runnerDirs: Record<string, string[]> = {
  "-C": ["pnpm", "mise"],
  "--cd": ["mise"],
  "--working-directory": ["systemd-run"],
  "--dir": ["pnpm"],
  "--cwd": ["bun", "yarn"],
};
const runnerLost: Record<string, string> = {
  "-F": "pnpm",
  "--filter": "pnpm",
  "--filter-prod": "pnpm",
  "-w": "npm",
  "--workspace": "npm",
  "--prefix": "npm",
};

/** What op run or a runner starts: its words as written, the folder it moves to (null: one
 *  the guard cannot place), and whether its first word is a file (an interpreter's). */
type Started = { words: string[]; dir?: string | null; file?: true; on?: string; hcParents?: string[] };

// The command that WORDS (commandWords' own) starts through op run, hc run or exec, or one
// of the runners above, past their flags; undefined when it starts none. The caller checks
// that command as its own, so a runner it starts in turn is read there.
function runWords(words: string[]): Started | undefined {
  const name = basename(words[0] ?? "");
  if (name === "hc") return hcChild(words);
  if (name === "bercail" && words[1] === "root" && words.includes("--"))
    return { words: words.slice(words.indexOf("--") + 1) };
  if (name === "op") {
    const args = opArgs(words);
    return args?.[0] === "run" && args.includes("--") ? { words: args.slice(args.indexOf("--") + 1) } : undefined;
  }
  if (!Object.hasOwn(runners, name) && !Object.hasOwn(notRun, name)) return undefined;
  const valued = Object.hasOwn(runners, name) ? runners[name] : shellValue;
  let i = 1;
  let dir: string | null | undefined;
  let scope = false;
  let otherRoot = false;
  let property = false;
  let call: string | undefined;
  const flags = (tools = false) => {
    while (i < words.length && (tools || /^[-+]/.test(words[i]))) {
      const option = words[i++];
      if (option === "--") break;
      if (tools && !option.startsWith("-")) continue;
      if (Object.hasOwn(notRun, name) && notRun[name].test(option)) return false;
      if (name === "systemd-run") {
        scope ||= option === "--scope";
        if (option === "--same-dir" || option === "-d") dir = ".";
        otherRoot ||= /^(-[HMC]|--(host|machine|capsule|root-directory)(=|$))/.test(option);
        if (/^(-p|--property(=|$))/.test(option)) {
          property = true;
          const value = option.startsWith("-p") ? option.slice(2) || words[i] : chdirValue(words, i - 1);
          otherRoot ||= /^(RootDirectory|RootImage)=/.test(value ?? "");
        }
      }
      const key = option.split("=")[0];
      if (runnerDirs[key]?.includes(name)) dir = option.includes("=") ? chdirValue(words, i - 1) : words[i];
      if (runnerLost[key] === name) dir = null;
      if ((name === "npm" || name === "npx") && (key === "-c" || key === "--call"))
        call = option.includes("=") ? option.slice(key.length + 1) : words[i++];
      if (valued.includes(option)) i++;
    }
    return true;
  };
  if (!flags()) return undefined;
  if (Object.hasOwn(runnerSubs, name)) {
    // yarn workspace NAME starts yarn again, in a folder the guard cannot place.
    if (name === "yarn" && words[i] === "workspace") return { words: ["yarn", ...words.slice(i + 2)], dir: null };
    if (runnerSubs[name].includes(words[i])) i++;
    else if (name === "npm" || name === "mise" || runnerOwn[name]?.includes(words[i])) return undefined;
    // mise exec [tools…] -- COMMAND: tool versions are not the program.
    if (!flags(name === "mise")) return undefined;
  }
  // A scope inherits the caller's directory. Services default to / or the user's home,
  // and a service property can change the root or working directory.
  if (name === "systemd-run") {
    // An absolute path in the child would otherwise restore trust in the local checkout at that path.
    if (otherRoot) return { words: words.slice(i), dir: null, on: "another systemd root" };
    if (property && !scope) dir = null;
    else if (!scope && dir !== "." && (!dir || !isAbsolute(dir))) dir = null;
  }
  return {
    words: call === undefined ? words.slice(i) : ["sh", "-c", call],
    ...(dir === undefined ? {} : { dir }),
    ...(Object.hasOwn(notRun, name) ? { file: true as const } : {}),
  };
}

const scriptFile = /\.(?:[cm]?[jt]sx?|sh|bash|py)$/;
const wranglerValue = new Set(["-c", "--config", "-e", "--env", "--cwd", "--env-file", "--profile"]);

// Wrangler 4.175.0, by command group: its --help, and the commands that hides. Only reads and local leaves: even a list
// of secrets and a local delete (by that name, not rm) still ask.
const wranglerReads = new Map([
  ["", ["build", "complete", "dev", "docs", "help", "setup", "tail", "types", "whoami"]],
  ["agent-memory namespace", ["get", "list"]],
  ["ai finetune", ["list"]],
  ["ai models", ["list", "schema"]],
  ["ai-search", ["get", "list", "search", "stats"]],
  ["ai-search jobs", ["get", "list", "logs"]],
  ["ai-search namespace", ["get", "list"]],
  ["artifacts namespaces", ["get", "list"]],
  ["artifacts repos", ["get", "list"]],
  ["auth", ["activate", "deactivate", "keyring", "list"]],
  ["basin catalog", ["get"]],
  ["basin pipelines", ["get", "list"]],
  ["basin pipelines sinks", ["get", "list"]],
  ["basin pipelines streams", ["get", "list"]],
  ["browser", ["list", "view"]],
  ["cert", ["list"]],
  ["check", ["startup"]],
  ["cloudchamber", ["build", "list"]],
  ["cloudchamber images", ["list"]],
  ["cloudchamber registries", ["list"]],
  ["cloudchamber ssh", ["list"]],
  ["containers", ["build", "info", "instances", "list"]],
  ["containers images", ["list"]],
  ["containers registries", ["list"]],
  ["d1", ["execute", "export", "info", "insights", "list"]],
  ["d1 migrations", ["apply", "create", "list"]],
  ["d1 time-travel", ["info"]],
  ["deployments", ["list", "status"]],
  ["dispatch-namespace", ["get", "list"]],
  ["email routing", ["list", "settings"]],
  ["email routing addresses", ["get", "list"]],
  ["email routing dns", ["get"]],
  ["email routing rules", ["get", "list"]],
  ["email sending", ["list", "settings"]],
  ["email sending dns", ["get"]],
  ["flagship apps", ["get", "list", "ls"]],
  ["flagship flags", ["changelog", "eval", "evaluate", "get", "history", "inspect", "list", "ls", "pull"]],
  ["flagship flags rules", ["list"]],
  ["hello-world", ["get", "set"]],
  ["hyperdrive", ["get", "list"]],
  ["k2 streams", ["get", "list"]],
  ["kv bulk", ["get", "put"]],
  ["kv key", ["get", "list", "put"]],
  ["kv namespace", ["list"]],
  ["metrics", ["disable", "enable", "status"]],
  ["mtls-certificate", ["list"]],
  ["pages", ["dev"]],
  ["pages deployment", ["list", "tail"]],
  ["pages download", ["config"]],
  ["pages functions", ["build", "build-env", "optimize-routes"]],
  ["pages project", ["list", "validate"]],
  // The old name of basin pipelines.
  ["pipelines", ["get", "list"]],
  ["pipelines sinks", ["get", "list"]],
  ["pipelines streams", ["get", "list"]],
  ["queues", ["info", "list"]],
  ["queues consumer", ["list"]],
  ["queues consumer http", ["list"]],
  ["queues consumer worker", ["list"]],
  ["queues subscription", ["get", "list"]],
  ["r2 bucket", ["info", "list"]],
  ["r2 bucket catalog", ["get"]],
  ["r2 bucket cors", ["list"]],
  ["r2 bucket dev-url", ["get"]],
  ["r2 bucket domain", ["get", "list"]],
  ["r2 bucket lifecycle", ["list"]],
  ["r2 bucket local-uploads", ["get"]],
  ["r2 bucket lock", ["list"]],
  ["r2 bucket notification", ["get", "list"]],
  ["r2 bucket sippy", ["get"]],
  ["r2 bulk", ["put"]],
  ["r2 object", ["get", "put"]],
  ["secrets-store store", ["list"]],
  ["telemetry", ["disable", "enable", "status"]],
  ["tunnel", ["info", "list"]],
  // Unlike list, get prints the widget secret.
  ["turnstile widget", ["list"]],
  ["vectorize", ["get", "get-vectors", "info", "list", "list-metadata-index", "list-vectors", "query"]],
  ["versions", ["list", "view"]],
  ["vpc service", ["get", "list"]],
  ["workflows", ["describe", "list"]],
  ["workflows instances", ["describe", "list"]],
]);

// Writes that act on the account unless --local sends them to the local store or dev session.
const wranglerLocal = new Map([
  ["flagship flags", ["create", "disable", "enable", "rm", "rollout", "set", "split", "update"]],
  ["flagship flags rules", ["reorder", "update"]],
  ["workflows", ["trigger"]],
  ["workflows instances", ["pause", "restart", "resume", "send-event", "terminate"]],
]);

// Ask by default: preview needs no verb, and a write can take a resource named list.
// Skip only known global options on the way to a leaf. ADDED: a wrapper such as xargs can
// give it more words, a mode flag for a command that is local by default included.
function wranglerWrites(args: string[], hidden?: boolean, added?: boolean): boolean {
  if (!hidden && wranglerDryRun(args)) return false;
  const expands = (word: string) => /[$`]/.test(word) || (!/\s/.test(word) && /[*?[\]{}]/.test(word));
  const end = args.indexOf("--");
  const opts = end === -1 ? args : args.slice(0, end);
  const keys = new Set<string>();
  for (const [i, word] of args.entries()) {
    if (!word.startsWith("--")) continue;
    const key = optionKey(word).split(".")[0];
    if (key === "temporary" || key === "eventcode") return true;
    if (key === "remote" && (!["--remote=false", "--no-remote"].includes(word) || keys.has(key))) return true;
    if (key === "local" && keys.has(key)) return true;
    if (key === "tunnel" || key === "push") {
      if (word === `--no-${key}` || word === `--${key}=false` || (word === `--${key}` && args[i + 1] === "false"))
        continue;
    }
    keys.add(key);
  }
  const short = (letter: string) =>
    opts.some((word, i) => {
      if (word === `-${letter}=false` || (word === `-${letter}` && opts[i + 1] === "false")) return false;
      return /^-[^-]/.test(word) && word.split("=")[0].includes(letter);
    });
  const local = opts.includes("--local=true") || cfFlag(opts, "local");
  const noRemote = opts.includes("--remote=false") || opts.includes("--no-remote");
  const help = opts.some((word, i) => ["--help", "-h"].includes(word) && !/^(true|false)$/.test(opts[i + 1] ?? ""));
  let group = "";
  for (let i = 0; i < opts.length; i++) {
    const word = opts[i];
    const flag = word.split("=")[0];
    if (wranglerValue.has(flag)) {
      if (!word.includes("=") && (opts[++i] ?? "-").startsWith("-")) return true;
      if (expands(opts[i])) return true;
      // yargs can take the following command words as more files.
      if (flag === "--env-file" && !opts[i + 1]?.startsWith("-")) return true;
      continue;
    }
    if (["--help", "-h", "--version", "-v", "--install-skills=false", "--no-install-skills"].includes(word)) continue;
    if (!/^\w[\w-]*$/.test(word)) return true;
    if (wranglerReads.get(group)?.includes(word)) {
      // Startup inserts --args before deploy's --dry-run. A forwarded -- ends option parsing there.
      if (group === "check" && word === "startup") return !!added || keys.has("args") || args.some(expands);
      if (!group && word === "dev") return !!added || short("r") || keys.has("r") || keys.has("tunnel");
      if ((group === "containers" || group === "cloudchamber") && word === "build")
        return !!added || short("p") || keys.has("p") || keys.has("push");
      if (group === "d1" && ["execute", "export"].includes(word)) return !!added;
      if (group === "d1 migrations" && word !== "create") return !!added;
      // KV and R2 default to local, but --no-local and --local=false select the account.
      if (["kv key", "kv bulk", "r2 object", "r2 bulk"].includes(group))
        return !!added || (keys.has("local") && !local);
      return false;
    }
    // Never trust a runner that might take --local for itself, or one after the option
    // terminator. Workflows reads --local alone, not --remote=false.
    if (!help && wranglerLocal.get(group)?.includes(word))
      return !!hidden || !(local || (group.startsWith("flagship") && noRemote));
    group = group ? `${group} ${word}` : word;
  }
  if (added || !group) return !!added;
  // A group alone, or with help after it, prints its usage.
  const usage = group.replace(/ help$/, "");
  if ([...wranglerReads.keys()].some((name) => name === usage || name.startsWith(`${usage} `))) return false;
  // Only bare words and global options got here, so nothing else can undo the help.
  return !help || /\b(delete|deploy|publish|rollback|secret)\b/.test(group);
}

// A path the shell passes as written, or one under the desk's $TMPDIR.
const wranglerPath = /^(?:\$TMPDIR\/|\$\{TMPDIR\}\/)?(?!-)[\w./-]+$/;

// ARGS are deploy --dry-run with at most --config (-c) and --outdir, each given a path
// the guard can read. Wrangler then skips its Worker upload; it still runs the config's
// build command, as a local build would. Any other word asks, a shell expansion included: $X
// could be false or --no-dry-run.
function wranglerDryRun(args: string[]): boolean {
  let deploy = false;
  let dry = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    const eq = word.startsWith("--") ? word.indexOf("=") : -1;
    const flag = eq === -1 ? word : word.slice(0, eq);
    if (word === "deploy" && !deploy) deploy = true;
    else if (word === "--dry-run") dry = true;
    else if (["-c", "--config", "--outdir"].includes(flag)) {
      const path = eq === -1 ? args[++i] : word.slice(eq + 1);
      if (path === undefined || !wranglerPath.test(path)) return false;
    } else return false;
  }
  return deploy && dry;
}

// cf's options that take a value, which may come before its command.
const cfValue = new Set(["-z", "--zone", "--profile", "-m", "--mode", "--persist-to"]);
// cf commands that work on the project or on cf itself, not on the account.
const cfLocal = [
  "build",
  "migrate",
  "init",
  "complete",
  "schema",
  "tools",
  "cli",
  "docs search",
  "workers types",
  "workers check",
];
// Reads, each a leaf of cf's command tree (dist/_meta/) whose handler only reads and
// returns no credential, so the words after one are its arguments, whatever they spell. Not
// d1 migrations list: it creates the migrations table first. Token list and get return
// metadata, not the value. In contrast, tunnels token get returns the credential itself.
// workers scripts list is not on it: cf has no such command (Unknown command: list).
const cfReads = [
  "auth whoami",
  "auth list",
  "auth scopes",
  "accounts list",
  "accounts get",
  "accounts subscriptions get",
  "accounts tokens list",
  "accounts tokens get",
  "user tokens list",
  "user tokens get",
  // Includes plaintext application settings, not the secrets passed at instance startup.
  "containers applications list",
  "containers images list",
  "tunnels list",
  "tunnels get",
  "tunnels config get",
  "tunnels connections list",
  "zones list",
  "zones get",
  "dns records list",
  "dns records get",
  "workers list",
  "workers get",
  "workers deployments list",
  "workers versions list",
  "workers versions get",
  "workers scripts search",
  "zero-trust access service-tokens list",
  "zero-trust access service-tokens get",
  "builds list",
  "d1 list",
  "d1 get",
  "kv namespaces list",
  "r2 buckets list",
];
// Options that reach the account from any command: --remote, and the hidden
// --temporary-account and --event-code, which create one. Matched by the part before a dot:
// yargs reads --temporary-account.x as an object, which cf takes as true.
const cfAccount = new Set(["remote", "temporaryaccount", "eventcode"]);
// What cf dev may get besides, which it passes on to its server: the address, port and mode.
const cfDevValue = new Set(["--port", "--ip", "--host", "-m", "--mode"]);

// An option's key as yargs reads it: --no-dry-run=x and --dryRun are dryrun.
const optionKey = (word: string) => word.slice(2).split("=")[0].replace(/^no-/, "").replace(/-/g, "").toLowerCase();

function listedCfCommand(path: string[]): boolean {
  const starts = (command: string) => command.split(" ").every((word, i) => path[i] === word);
  return cfLocal.some(starts) || cfReads.some(starts);
}

// Bare npx passes its words through. Trust other runners only for listed cf commands,
// never a write made local by a flag: npm exec can take even a trailing option for itself.
function runnerPassesArgs(words: string[], inner: string[]): boolean {
  const prefix = words.length - inner.length;
  if (basename(words[0]) === "npx") return prefix === 1;
  if (inner[0] !== "cf" || !listedCfCommand(inner.slice(1))) return false;
  if (["bunx", "pnpm", "yarn"].includes(words[0]) && prefix === 1) return true;
  if (words[1] !== "exec") return false;
  if (words[0] === "pnpm") return prefix === 2;
  if (words[0] !== "npm") return false;
  return prefix === 2 ? !inner.some((w) => w.startsWith("-")) : prefix === 3 && words[2] === "--";
}

// cf that may act on Cloudflare. Unlike wrangler, cf's resource commands reach the account
// unless told otherwise (d1 migrations apply included), so it asks by default. It runs
// unasked for a local command above, a read on the list, cf dev with only the words above,
// and --help, --dry-run or --local as yargs will read them. A command the shell may give
// other words asks (hiddenArgs), as does a "$X", glob or brace: one could become an option.
function cfWrites(args: string[], hidden?: boolean): boolean {
  if (hidden) return true;
  if (args.some((word) => word.startsWith("--") && cfAccount.has(optionKey(word).split(".")[0]))) return true;
  if (args.some((word) => /[$`]/.test(word) || (!/\s/.test(word) && /[*?[\]{}]/.test(word)))) return true;
  const end = args.indexOf("--");
  const opts = end === -1 ? args : args.slice(0, end);
  const path: string[] = [];
  for (let i = 0; i < opts.length; i++) {
    if (!opts[i].startsWith("-")) path.push(opts[i]);
    else if (path.length) break;
    else if (cfValue.has(opts[i])) i++;
  }
  if (listedCfCommand(path)) return false;
  if (path[0] === "dev") return !cfDevArgs(args);
  if (path.length === 0 || cfFlag(opts, "help", "h")) return false;
  return !cfFlag(opts, "dry-run") && !cfFlag(opts, "local");
}

// One literal for-loop with one command. Every value supplies ordinary words, never
// an option, even when the shell splits $cmd. Don't infer a variable past another command.
function cfDiscoveryLoop(segments: Segment[]): Segment | undefined {
  if (segments.length !== 3 && segments.length !== 4) return;
  const [head, start] = segments;
  const body = segments[segments.length - 2];
  const end = segments[segments.length - 1];
  if (segments.some((s) => s.subs.length || s.docs.length || s.pastFunction || s.unclosed || !fdOnly(s.redirects)))
    return;
  if (!head.plain || head.words[0] !== "for" || head.words[2] !== "in" || head.words.length < 4) return;
  const name = head.words[1];
  const values = head.words.slice(3);
  if (!/^[a-z][a-z0-9_]*$/.test(name) || !values.every((v) => /^\w[\w-]*(?: +\w[\w-]*)*$/.test(v))) return;
  if (start.words[0] !== "do" || (start !== body && start.words.length !== 1)) return;
  if (end.words.length !== 1 || end.words[0] !== "done") return;
  const words = body.marked.slice(start === body ? 1 : 0);
  if (words[0] === "npx") words.shift();
  if (words.shift() !== "cf") return;
  const variable = (word: string) => word === `$${name}` || word === `\${${name}}`;
  const search = words.length === 3 && words[0] === "cli" && words[1] === "search" && variable(words[2]);
  if (
    !search &&
    (words.at(-1) !== "--help" || !words.slice(0, -1).every((w) => variable(w) || /^[a-z][\w-]*$/.test(w)))
  )
    return;
  // Even a literal expansion can leave extra words for dev's server. Check every
  // iteration as a direct invocation, splitting an unquoted variable on spaces.
  for (const value of values) {
    const args = words.flatMap((w) => (variable(w) ? (body.inexact ? value.split(/ +/) : [value]) : [w]));
    if (cfWrites(args)) return;
  }
  return body;
}

const cfTelemetry = (word: string) => /^(CF_SEND_TELEMETRY|WRANGLER_SEND_METRICS)=(true|false|0|1)$/.test(word);

// Ignore telemetry settings only for direct or bare npx cf help and dev. cfWrites
// still checks the arguments, including whether dev can reach the account.
function cfHelpOrDev(segment: Segment, words: string[]): boolean {
  const at = words[0] === "npx" ? 1 : 0;
  if (words[at] !== "cf") return false;
  if (!segment.words.slice(0, -words.length).every(cfTelemetry)) return false;
  const args = words.slice(at + 1);
  return args[0] === "dev" || (args.at(-1) === "--help" && args.slice(0, -1).every((w) => /^\w[\w-]*$/.test(w)));
}

// Check the source words too: unparen can drop an escaped parenthesis, and under
// set -k Bash can take an assignment out of argv.
function wrappedCfDev(segment: Segment, raw: string[], words: string[]): boolean {
  const at = words[0] === "npx" ? 1 : 0;
  if (words[at] !== "cf" || words[at + 1] !== "dev") return false;
  if (segment.pastFunction || segment.verbatim.some(Boolean)) return false;
  if (words.some((word) => !plainWord.test(word) || assign.test(word))) return false;
  const prefix = raw.length - words.length;
  if (prefix === 1) return raw[0] === "setsid" || raw[0] === "nohup";
  return prefix === 2 && raw[0] === "timeout" && /^\d+(?:\.\d+)?[smhd]?$/.test(raw[1]);
}

// ARGS are dev, -- and the options cfDevValue names, each with a value that is not an
// option its server could read instead, such as -r.
function cfDevArgs(args: string[]): boolean {
  if (args.length === 2 && args[0] === "dev" && args[1] === "--help") return true;
  let dev = false;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i].split("=")[0];
    if (args[i] === "dev" && !dev) dev = true;
    else if (cfDevValue.has(flag)) {
      const value = flag === args[i] ? args[++i] : args[i].slice(flag.length + 1);
      if ((value ?? "-").startsWith("-")) return false;
    } else if (args[i] !== "--") return false;
  }
  return dev;
}

// OPTS turn cf's boolean NAME on: --NAME is there with no true or false after it, and no
// other word sets it (yargs reads --NAME=x, --no-NAME, its camelCase, and SHORT, its alias,
// alone, in a group such as -qh or with a value such as -h=false).
function cfFlag(opts: string[], name: string, short?: string): boolean {
  const exact = `--${name}`;
  const key = optionKey(exact);
  const sets = (word: string) =>
    word.startsWith("--")
      ? optionKey(word) === key
      : short !== undefined && word.startsWith("-") && word.split("=")[0].includes(short);
  return (
    opts.includes(exact) &&
    opts.every((word, i) =>
      word === exact ? !/^(true|false|yes|no|on|off|0|1)$/i.test(opts[i + 1] ?? "") : !sets(word),
    )
  );
}

// WORDS changes production or reads its secrets: wrangler or cf acting on Cloudflare, a script
// run with --remote, or a script its own repo lists in production_scripts. A script is a
// file named like one, or one named by its path; a program found on PATH is not.
function decideProduction(words: string[], input: GuardInput): GuardDecision {
  const [program, ...args] = words;
  const asks = (what: string) =>
    noChange(input.role) ?? askOr(input, productionAsk(what), productionHeadless, "publish");
  // npx wrangler@4 runs wrangler.
  if (
    basename(program).replace(/@[^@]*$/, "") === "wrangler" &&
    wranglerWrites(args, input.hiddenArgs, input.wrapperArgs)
  )
    return asks("a wrangler command that may act on Cloudflare");
  // cf installs itself as cloudflare too.
  if (["cf", "cloudflare"].includes(basename(program).replace(/@[^@]*$/, "")) && cfWrites(args, input.hiddenArgs))
    return asks(
      "a cf command that acts on Cloudflare: all but a build, dev, a listed read, --help, --dry-run and --local",
    );
  if (!input.startedFile && !program.includes("/") && !scriptFile.test(program)) return allow;
  // /usr/bin/git ... --remote is a program, not a script; bash /srv/deploy's is a file.
  const script = input.startedFile || scriptFile.test(program) || !isAbsolute(program);
  if (script && args.some((word) => word === "--remote" || word.startsWith("--remote=")))
    return asks("a script run with --remote");
  // On another machine (hc exec --on) the file is that machine's, not one the guard can read here.
  if (input.machine) return asks(`${program}, on ${input.machine}, whose production_scripts may list it`);
  const named = input.home && program.startsWith("~/") ? join(input.home, program.slice(2)) : program;
  const path = /[*?[{~]/.test(named) ? undefined : placeIn(input.cwd, named);
  if (path === undefined)
    return input.runnerLost && !isAbsolute(named)
      ? asks(`${program}, in a workspace folder the guard cannot place, whose production_scripts may list it`)
      : allow;
  let real = path;
  try {
    real = canonical(path);
  } catch {} // A symlink loop: the path as written is all the guard can match.
  // The checkout the path is in, and the one the file it opens is in, each list their own.
  let listed: string | undefined;
  for (const top of new Set([checkoutOf(path), checkoutOf(real)])) {
    if (top === undefined) continue;
    const policy = policyFor(top, input);
    if (!isPolicy(policy)) return policy;
    if (policy.unread) return asks(`${program}, in ${top}, whose production_scripts the guard could not read`);
    if (policy.production.some((script) => script === path || script === real)) listed ??= policy.repo;
  }
  return listed ? asks(`${program}, which ${listed}'s production_scripts lists`) : allow;
}

// The checkout PATH is in: the nearest folder above it that holds a .git. None outside one.
function checkoutOf(path: string): string | undefined {
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    if (onDisk(join(dir, ".git"))) return dir;
    if (dir === "/" || dir === ".") return undefined;
  }
}

// What a segment's command and redirects write, and /dev/uinput.
// subbed: the segment has a substitution, whose output may be a writer's destination.
function decideWrites(
  words: string[],
  raw: string[],
  redirects: Redirect[],
  here: GuardInput,
  subbed = false,
  runHere = here,
): GuardDecision {
  let decision: GuardDecision = allow;
  const redirected = redirectTargets(redirects);
  const devices = redirects.flatMap(({ target }) => target ?? []);
  if (fakesInput(words, [...raw, ...devices])) decision = worse(decision, block(syntheticInput));
  const files = writeTargets(words);
  const targets = [...redirected, ...files];
  // env -C moves the writer but not the shell that opens the redirects.
  if (writesBeadsEnv(redirectTargets(redirects, true), here) || writesBeadsEnv(files, runHere)) return block(bdEnvFile);
  // Past the cap only a destination that starts with / as written is placed: not ~ (quoted,
  // it stays relative), a $VAR, a redirect whose target the guard could not read, or a file
  // writer given a substitution, which may be its destination.
  const placed = (target: string) => target.startsWith("/") && !/[$`]/.test(target);
  const unread =
    redirects.some(({ op, target }) => target === undefined && (fileWrites.has(op) || op === ">&")) ||
    (subbed &&
      (everyOperand.has(words[0]) ||
        toDestination.has(words[0]) ||
        (Object.hasOwn(inPlace, words[0]) && words.some((word) => inPlace[words[0]].test(word))) ||
        words[0] === "dd"));
  if (here.cwdsOverflowed && (unread || !targets.every(placed))) decision = worse(decision, block(tooManyCwds));
  if (here.role === "shep-bg" && targets.some((target) => !stream.test(target) && !readOnlyWrite(target, here)))
    decision = worse(decision, block(backgroundOnly));
  // A protected file's reason, below, wins over this one.
  if (readOnlyRole(here.role) && !here.boxed && !targets.every((target) => readOnlyTarget(target, here)))
    decision = worse(decision, block(readOnlyTool));
  if (writesGuardFiles(targets, here)) decision = worse(decision, block(protectedFile));
  if (writesTodoFiles(targets, here)) decision = worse(decision, block(todoFile));
  if (here.cwds?.includes(undefined) && targets.some(relativeTarget)) decision = worse(decision, warn(lostCwd));
  if (writesInTmp(words, redirected, targets, here.tmpdir)) decision = worse(decision, warn(tmpWrite(here.tmpdir!)));
  return decision;
}

export function decideBash(
  command: string,
  input: GuardInput,
  depth = 0,
  split?: boolean,
  empties?: boolean,
): GuardDecision {
  // Wait for every reading and nested script before refusing. Shep checks bundles at the card step.
  const asked = new Map<string, string>();
  const whole = readBash(
    command,
    input,
    depth,
    asked,
    { position: (i) => i, path: "", data: new Set() },
    split,
    empties,
  );
  if (whole.action !== "ask" || input.role === "shep") return whole;
  const questions = [...asked.values()].filter(Boolean);
  if (questions.length < 2) return whole;
  const list = questions.map((question, i) => `(${i + 1}) ${question}`).join(" ");
  return block(
    `This command has ${questions.length} parts that each need the person's OK. Nothing ran. Run each part in a call of its own. They ask: ${list}`,
  );
}

// The joined reading inserts subWord. The split reading can cut a script short, or eval
// can rejoin its pieces with spaces. Count neither insertion when matching script sites.
function scriptPositions(script: string, prefix: number) {
  const positions = new Uint32Array(script.length + 1);
  let skip = 0;
  for (let i = 0; i < script.length; i++) {
    positions[i] = prefix;
    if (script.startsWith(subWord, i)) skip = i + subWord.length;
    if (i >= skip && script[i] !== " ") prefix++;
  }
  positions[script.length] = prefix;
  return (i: number) => positions[i];
}

function readBash(
  command: string,
  input: GuardInput,
  depth: number,
  asked: Map<string, string>,
  source: { position: (i: number) => number; path: string; data: Set<string>; stdin?: string },
  split?: boolean,
  empties?: boolean,
): GuardDecision {
  if (depth > 4) return block("This command is nested too deep to check. Split it into a simpler command.");
  const tempBodies: string[] = [];
  const segments = segmentsOf(command, `${depth}`, split, tempBodies);
  if (segments.some((s) => s.unclosed === "heredoc"))
    return block("The guard cannot tell where this heredoc ends. Use a plain single-quoted delimiter like 'EOF'.");
  // A $( ) is a word of unknown value, which may also print nothing, a space, or a flag:
  // read it as a word and as split, the stricter wins (git -C $(pwd) push, git $(true) push).
  if (split === undefined && segments.some((segment) => segment.subs.length)) {
    // An unquoted substitution can disappear. Share questions, not the classification
    // of positional data: the script operand may be a different word after a split.
    const separated = { ...source, path: `${source.path}/split` };
    return worse(
      readBash(command, input, depth, asked, source, false),
      readBash(command, input, depth, asked, separated, true),
    );
  }
  // An empty word is an option's value (git -C "" push) or one the program skips (gh "" pr
  // merge): read it as given and as left out, the stricter wins.
  if (empties === undefined && segments.some((segment) => segment.words.includes("")))
    return worse(
      readBash(command, input, depth, asked, source, split, true),
      readBash(command, input, depth, asked, source, split, false),
    );
  const program = (words: string[], dropped?: Dropped) =>
    commandWords(empties ? words : withoutEmpties(words), dropped);
  const guardKill = (name: string) => input.role !== "shep" && (name === "pkill" || name === "killall");
  // bash -c 'op $(x) read' | cat: the $( ) is in the script, so no fork above saw it.
  if ((split === undefined ? [false, true] : [split]).some((way) => feedsEmptySecret(command, way)))
    return block(emptySecret);
  const secret = input.deskSecret;
  for (const file of [secret?.file, ...(input.searchFiles ?? [])]) {
    if (file && namesSecret(command, file, input.home)) return block(secretFile);
  }
  if (secret && (/\$\{?OP_SERVICE_ACCOUNT_TOKEN/.test(command) || /\/proc\/\S*environ/.test(command)))
    return block(printsToken);
  const { tmpdir } = input;
  let decision: GuardDecision = allow;
  if (tmpdir && tempBodies.some((body) => madeAt(body.trim().split(/\s+/)).some((path) => inTmp(path, tmpdir))))
    decision = warn(tmpWrite(tmpdir));
  const configEdit = segments.some((s) => editsConfig(commandWords(unparen(s.words, s.quoted))));
  if (configEdit && !(depth === 0 && dryConfigRun(command, input)))
    decision = input.role === "shep" ? ask(configEditAsk) : block(configEditRefused);
  if (segments.some((s) => answersDesk(program(unparen(s.words, s.quoted)))))
    decision = worse(decision, decideDeskAnswer(command, input, depth));
  // Sets a part's ask aside, so the next part's cannot replace it: one Allow answers one question.
  const asks: GuardDecision[] = [];
  const endPart = (place?: string) => {
    if (decision.action !== "ask") return;
    if (place !== undefined && !asked.has(place)) asked.set(place, decision.reason);
    asks.push(decision);
    decision = allow;
  };
  const nested = (
    script: string,
    { stdin, ...here }: GuardInput & { stdin?: string },
    place: string,
    prefix = 0,
    site = place,
    policyOnly = false,
  ) => {
    const inner = new Map<string, string>();
    const run = readBash(script, here, depth + 1, inner, {
      position: scriptPositions(script, prefix),
      path: `${source.path}/${site}`,
      data: source.data,
      stdin,
    });
    // A data word can make the guard ask without identifying an executable site.
    // Preserve that decision through runners, separately from any ask on the wrapper itself.
    const data = run.action === "ask" && (policyOnly || !inner.size);
    if (data) endPart(place);
    decision = worse(decision, run);
    if (data) endPart();
    else if (run.action === "ask") {
      // The wrapper shares its command's question. Keep every nested site, even when a
      // shorter reading finds a question that the longer one missed.
      asked.set(place, "");
      for (const [key, question] of inner) {
        const child = `${site}/${key}`;
        // Carry the empty wrapper entry too, so another reading can't count it again.
        if (!question || !asked.has(child)) asked.set(child, question);
      }
    }
  };
  // Each dir the shell may be in; git and forges use it only when there is one.
  let cwds = input.cwds ?? [input.cwd];
  let capped = input.cwdsCapped ?? false;
  const cwdOf = () => (cwds.length === 1 ? cwds[0] : undefined);
  let overflowed = input.cwdsOverflowed ?? false;
  // Set the dirs the shell may be in, each once. Past a few the guard stops tracking them
  // for the rest of the command (a chain of redirected relative cds doubles them), and
  // refuses what it would have checked in the ones it dropped.
  const place = (list: (string | undefined)[]) => {
    const unique = [...new Set(list)];
    overflowed ||= unique.length > 8;
    capped ||= overflowed;
    cwds = overflowed ? [undefined] : unique;
  };
  let hcEnv = input.hcEnv ?? false;
  let gitEnv = input.gitEnv ?? false;
  let gitConfigEnv = input.gitConfigEnv ?? false;
  let bdMigrate = input.bdMigrate;
  let branchMoved = input.branchMoved ?? false;
  // Redirects and heredocs can run before the command; pipe/background peers can change aliases concurrently.
  // A pipe into a text filter cannot. What pipes into gt comes before it, so the loop drops the proof there.
  // Keep the proof only for heredoc text with no possible shell expansion.
  let graphiteAliases = segments.some(
    (segment, k) =>
      segment.after === "&" ||
      (segment.after === "|" && !pipeFilter(segments[k + 1])) ||
      !fdOnly(segment.redirects) ||
      segment.docs.some((line) => /[$`]/.test(line)),
  )
    ? undefined
    : input.graphiteAliases;
  // Where the shell was before each cd after &&: that cd may not have run.
  let skippedCd: (string | undefined)[] = [];
  const vars: TempVars = new Map();
  let straight = true;
  // An export, set -a, source or eval so far: a later program may get other settings
  // (npm_config_script_shell picks the shell npx runs) than the ones the desk had.
  let envSet = false;
  let allExport = false;
  // Trust a cf dev wrapper only at the start or after plain directory changes.
  // Other commands can redefine the wrapper, for example with an alias.
  let onlyCds = depth === 0;
  // A quoted or empty heredoc can set a named fd without leaving any body words.
  let cfPrelude = depth === 0 && !command.includes("<<") && !command.includes("\\");
  const discovery = depth === 0 && !input.hiddenArgs && !command.includes("\\") && cfDiscoveryLoop(segments);
  // The split reading can invent a command from the tail of D=$(...)/cloudflare.
  // Only the joined reading knows whether the path belongs to the assignment.
  const joined =
    split && segments.some((s) => s.subs.length && assign.test(s.words[0]))
      ? segmentsOf(command, `${depth}`)
      : undefined;
  let closed = false;
  // A function was defined: from there a call may move the shell, so each dir stays possible.
  let defined = false;
  let part = "";
  for (const [index, segment] of segments.entries()) {
    endPart(part);
    part = String(depth ? source.position(segment.start) : segment.end);
    // Apply a ) before the next segment, even when it stood alone after a ;.
    // No inner variables or cwd can be borrowed outside it.
    if (closed) {
      place(defined ? [...cwds, undefined] : [undefined]);
      skippedCd = [];
      straight = false;
      vars.clear();
    }
    // A function body runs when it is called, from wherever the shell is then, and may cd
    // anywhere: from its definition on, the shell may be in any dir it was in, or another.
    if (segment.pastFunction && !defined) {
      defined = capped = true;
      place([...cwds, undefined]);
    }
    // tokenize makes each unquoted ) a word of its own; a quoted one is text.
    closed = segment.words.some((word, i) => word === ")" && !segment.quoted[i]);
    // Past an unclosed $( the rest is unchecked: refused when it could hold
    // something the guard refuses or asks about, else run with a warning.
    if (segment.unclosed) {
      if (refusable(command)) return block(unclosedSub);
      decision = worse(decision, warn(unclosedWarn));
    }
    // export GIT_DIR=... holds for the rest of the command, so it counts from here on.
    if (segment.words.some((word) => gitPlace.test(word))) gitEnv = true;
    if (segment.words.some((word) => gitConfigVar.test(word))) gitConfigEnv = true;
    const envKey = segment.words.flatMap(envConfigKeys).find((key) => riskyConfig.test(key));
    if (envKey) return configBlock(envKey);
    // What ran after && may not have run once that chain ends.
    if (segment.before !== "&&") {
      for (const [name, v] of vars) if (v.chained) vars.delete(name);
      place([...cwds, ...skippedCd]);
      skippedCd = [];
    }
    const bare = unparen(segment.marked, segment.quoted);
    // Past a branch, loop, function, || or pipe, no mktemp -d variable holds. A ( subshell
    // runs in a straight line inside, so that holds until its ).
    if (compound.has(bare[0]) || ["||", "|", "&"].includes(segment.before)) {
      straight = false;
      vars.clear();
    }
    const piped = segment.before === "|" || segment.after === "|";
    const here = {
      ...input,
      cwd: cwdOf(),
      cwds,
      cwdsCapped: capped,
      cwdsOverflowed: overflowed,
      hcEnv,
      gitEnv,
      gitConfigEnv,
      bdMigrate,
      branchMoved,
      graphiteAliases,
      sole: false,
      pipeOrRedirect: piped || segment.redirects.length > 0,
      // What a runner started is this command's first word alone: decideProduction reads it from input.
      startedFile: undefined,
      runnerLost: undefined,
    };
    // The stdout of >( ) and ${| } is captured only when the command's is.
    segment.subs.forEach((sub, k) => {
      const captured = segment.captured[k] || here.captured;
      // hiddenArgs: a $( ) runs with what this command exported so far, which here does not hold.
      const site = `sub${source.position(segment.subEnds[k])}`;
      nested(sub, { ...here, captured, graphiteAliases: undefined, hiddenArgs: true }, site);
      endPart(site);
    });
    if (segment.subs.length) here.graphiteAliases = graphiteAliases = undefined;
    const raw = bare.map((word) => expandTemps(word, vars).replaceAll(literalDollar, "$"));
    const redirects = segment.redirects.map((redirect) => ({
      ...redirect,
      target: redirect.target && expandTemps(redirect.target, vars).replaceAll(literalDollar, "$"),
    }));
    if (straight) recordTemps(command, segment, raw, vars);
    // A substitution's output is not in raw and could add arguments that change help into a write.
    const plainArgs = !segment.verbatim.some(Boolean) && raw.every((word) => staticArg.test(word));
    const strict = !command.includes("\\") && !redirects.length;
    const staticArgs = plainArgs && strict;
    // 2>&1 only joins the help to its pipe; a redirect to a file is no help.
    const bareForm = depth === 0 && plainArgs && fdOnly(redirects) && !segment.subs.length && raw.length > 0;
    const help = bareForm && cliHelp(raw, !command.includes("\\"), graphiteAliases);
    const dry = bareForm && !command.includes("\\") && dryRun(raw, graphiteAliases);
    // Only these bare reads and directory changes leave Graphite's alias proof intact.
    // Only flags that take no value: any word after --output names a file, a symlink included.
    const bareRead =
      staticArgs &&
      raw.length >= 2 &&
      basename(raw[0]) === "git" &&
      ["status", "diff", "log", "show"].includes(raw[1]) &&
      raw.slice(2).every((word) => /^(-\d+|--oneline|--stat|--short)$/.test(word));
    const bareCd =
      staticArgs && raw.length <= 2 && ["cd", "pushd", "popd"].includes(raw[0]) && !raw[1]?.startsWith("-");
    if (!help && !bareRead && !bareCd) graphiteAliases = undefined;
    const dropped: Dropped = { names: [] };
    // Keep the launcher's empty caller fields on both readings, including under node.
    const caller = empties === false && raw.includes("") ? commandWords(raw) : undefined;
    const keep =
      caller && cleanupRunCheck(basename(caller[0] ?? "") === "node" ? (runWords(caller)?.words ?? []) : caller);
    const words = keep ? commandWords(raw, dropped) : program(raw, dropped);
    // A prefix lasts for this program and its children. An export, even by name after
    // a separate assignment, or a plain assignment under set -a reaches later segments.
    if (dropped.bdMigrate) here.bdMigrate = true;
    if (allExport && !words.length && !dropped.names.length && dropped.bdMigrate) bdMigrate = true;
    if (
      (declares.has(words[0]) || words[0] === "local") &&
      (words[0] === "export" || allExport || words.some((word) => /^-\w*x/.test(word))) &&
      words.some((word) => bdMigrateVar.test(word))
    )
      bdMigrate = true;
    // Shell assignments can outlast this segment. A wrapper's environment cannot.
    if (!dropped.names.length && (!words.length || declares.has(words[0]) || words[0] === "local"))
      hcEnv ||= raw.some(setsHcCore);
    here.hcEnv = hcEnv || !!dropped.hcEnv;
    if (dropped.names.includes("xargs")) here.xargs = true;
    if (here.xargs || dropped.splitArgv) here.wrapperArgs = true;
    // env -C moves the command and any child shell, not the outer redirects.
    const dir = dropped.dir && (proofRole(input.role) ? proofPath(dropped.dir, here) : dropped.dir);
    // Keep both names: .beads can itself be a link to a differently named directory.
    const at = dir ? [...new Set(cwds.flatMap((cwd) => [placeIn(cwd, dir), placeIn(cwd, dir, true)]))] : cwds;
    const writer = dir ? { ...here, cwds: at } : here;
    const scriptDirs = dir ? [...cwds, ...at] : cwds; // Never grant git a new trusted cwd.
    if (proofRole(input.role)) {
      if (
        usesPersonalState(raw, writer, basename(words[0] ?? "") === "cp" ? "cp" : "shell") ||
        usesPersonalState(
          redirects.flatMap(({ target }) => target ?? []),
          here,
          "shell",
        )
      )
        decision = worse(decision, block(proofFixture));
    }
    // A redirect on the sandbox's own line is outside the box.
    if (dropped.names.includes("sandbox") && (readOnlyRole(input.role) || input.role === "builder") && !input.boxed) {
      decision = worse(decision, decideWrites([], [], redirects, here));
      here.boxed = true;
    }
    // The text check above stops at the & of 2>&1; the words have no redirect.
    if (
      (secret || input.searchFiles?.length) &&
      basename(words[0] ?? "") === "systemd-creds" &&
      words.includes("decrypt")
    )
      return block(secretFile);
    if (secret) {
      if (printsEnv(words, raw)) return block(printsToken);
      if (revealsVault(words, raw) || showsSecret(words, redirects, here)) return block(vaultShown);
    }
    if (runsAsRoot(words, dropped) && !(rootHelp(unwrapped(raw)) && !segment.subs.length))
      decision = worse(
        decision,
        input.role === "shep" ? block(rootShep) : (noChange(input.role) ?? askOr(here, rootAsk, rootHeadless, "setup")),
      );
    // Where the command runs: env -C, sudo -D or run0 -D moves it.
    const runDir = dropped.dir === undefined ? here.cwd : placeIn(here.cwd, dropped.dir);
    const runHere = dropped.dir === undefined ? here : { ...here, cwd: runDir, cwds: [runDir] };
    // A substitution here, or in the words a runner started this command from.
    const subbed = segment.subs.length > 0 || here.subbed === true;
    // A git push whose words the guard may misread asks (bercail-9bfs), here or in what a runner
    // or sh -c starts from these words, which show it neither.
    const unread = subbed || segment.inexact || here.unreadPush === true;
    const checkScripts = (argv: string[], site = part) => {
      // Read the literal argv first. Dropping an empty -c operand for a policy check
      // must not turn $0 into a script, even when a runner quotes the argv again.
      const operand = (offset: number) => `${source.path}/${site}/${offset}`;
      const scripts = shellScripts(argv, (offset) => {
        if (empties) source.data.add(operand(offset));
      });
      for (const { script, offset, policyOnly, unknownDir } of scripts) {
        const child = unknownDir
          ? { ...here, cwd: undefined, cwds: [undefined], runnerLost: true }
          : { ...here, cwds: scriptDirs };
        nested(
          script,
          { ...child, hiddenArgs: true, unreadPush: unread || undefined },
          part,
          offset,
          site,
          policyOnly || source.data.has(operand(offset)),
        );
      }
    };
    // Only the actual argv tells us whether stdin is a script. An empty file
    // operand or an env -S program can disappear in the other policy readings.
    let stdin: string | undefined;
    if (empties !== false && !dropped.names.includes("xargs") && (dropped.splitArgv || readsStdin(words))) {
      const pipe = segment.before === "|" ? pipeScript(segments[index - 1]) : source.stdin;
      stdin = redirectedFd(segment.streams, "0", pipe, ({ op, target, body }) => {
        if (op === "<<<" && target && !target.includes("$") && !target.includes(tempPrefix))
          return target.replaceAll(literalDollar, "$");
        return body;
      });
    }
    if (dropped.splitArgv) {
      const child = {
        ...runHere,
        cwds: at,
        hiddenArgs: true,
        subbed: subbed || undefined,
        unreadPush: unread || undefined,
      };
      for (const argv of dropped.splitArgv)
        nested(argvText(argv), { ...child, stdin: argv === dropped.splitArgv.at(-1) ? stdin : undefined }, part);
    } else if (stdin) nested(stdin, { ...here, cwds: scriptDirs, hiddenArgs: true }, part);
    if (["export", "declare", "typeset", "local", "source", ".", "eval"].includes(words[0])) envSet = true;
    if (words[0] === "set" && words.some((word) => /^-[a-z]*a/.test(word) || word === "allexport"))
      envSet = allExport = true;
    cfPrelude &&=
      !segment.pastFunction && !segment.subs.length && !segment.verbatim.some(Boolean) && fdOnly(segment.redirects);
    // An assignment before the program may change what runs, and a wrapper may add
    // words (xargs from its input, env -S from a string).
    const changed = envSet || (raw[0] !== words[0] && !(onlyCds && wrappedCfDev(segment, raw, words)));
    const hiddenArgs =
      input.hiddenArgs ||
      segment.subs.length > 0 ||
      !!segment.unclosed ||
      segment.inexact ||
      (changed && !(cfPrelude && cfHelpOrDev(segment, words))) ||
      raw.includes("") ||
      undefined;
    onlyCds &&= bareCd && !segment.subs.length;
    cfPrelude &&=
      bareCd ||
      (segment.words[0] === "export" && segment.words.length > 1 && segment.words.slice(1).every(cfTelemetry));
    const whole = joined?.[index];
    const assignedPath =
      whole?.words.length === 1 &&
      !whole.verbatim[0] &&
      assign.test(whole.words[0]) &&
      segment.subs.length === 1 &&
      whole.subs[0] === segment.subs[0] &&
      raw.length === 2 &&
      whole.words[0] === raw[0] + subWord + raw[1] &&
      ["cf", "cloudflare", "wrangler"].includes(basename(raw[1]));
    if (words.length && !assignedPath && segment !== discovery)
      decision = worse(
        decision,
        decideProduction(words, {
          ...runHere,
          startedFile: input.startedFile,
          runnerLost: input.runnerLost,
          hiddenArgs,
        }),
      );
    // Behind bercail sandbox, raw starts with bercail whatever stands before bercail root.
    const prefixed = hiddenArgs === true || unwrapped(raw)[0] !== words[0];
    if (words.length) decision = worse(decision, decideRoot(words, here, prefixed));
    // op run, npx, node and the like run the command after their flags: it is checked as its own.
    const inner = runWords(words);
    // hc send trusts this link even for a run with no command. A substitution in the
    // parent leaves subWord in one reading. An expansion in the child need not block it.
    if (
      inner?.hcParents &&
      here.role !== "shep" &&
      (here.machine !== undefined ||
        inner.on !== undefined ||
        !here.selfTerminal ||
        inner.hcParents.some((parent) => parent !== here.selfTerminal))
    )
      decision = worse(decision, block(hcParentRefused));
    if (inner?.words.length && segment !== discovery) {
      const dir = inner.dir === undefined ? runDir : inner.dir === null ? undefined : placeIn(runDir, inner.dir);
      const at = {
        ...runHere,
        startedFile: inner.file,
        // Lost until a folder the runner names resolves: pnpm -C sub under npm -w stays lost.
        runnerLost: inner.dir === null || (input.runnerLost && dir === undefined) || undefined,
        hiddenArgs: hiddenArgs || !runnerPassesArgs(words, inner.words) || undefined,
        // argvText quotes the words, so the inner command shows no substitution of its own.
        subbed: subbed || undefined,
        unreadPush: unread || undefined,
        ...(inner.dir === undefined ? {} : { cwd: dir, cwds: [dir] }),
        ...(inner.on === undefined ? {} : { machine: runHere.machine ? `${runHere.machine}/${inner.on}` : inner.on }),
      };
      nested(argvText(inner.words), at, part);
    }
    // >file alone runs no command but writes.
    if (words.length === 0) {
      decision = worse(decision, decideWrites(words, raw, redirects, here));
      continue;
    }
    // Nothing the guard reads differently from bash: no env prefix or wrapper, and git
    // itself, not ./git. A hash refspec may be in single quotes, which PowerShell needs
    // around its braces and bash reads as the same word.
    const typed = command.trim().split(/ +/);
    here.sole =
      raw[0] === "git" &&
      depth === 0 &&
      segments.length === 1 &&
      !segment.subs.length &&
      !segment.docs.length &&
      !segment.unclosed &&
      typed.length === raw.length &&
      raw.every(
        (word, k) =>
          (typed[k] === word && plainWord.test(word)) ||
          ((typed[k] === word || typed[k] === `'${word}'`) && hashRefspec.test(word)),
      ) &&
      words.length === raw.length;
    // Keep src/main.ts distinct from another project's main.ts before stripping paths.
    const invoked = words[0].includes("/") ? words.slice() : words;
    // /usr/bin/git is git.
    if (words[0].includes("/")) words[0] = basename(words[0]);
    // A cd in a pipe or in the background may run in a subshell: where the shell is, is unknown.
    // A cd after && may not have run once that chain ends.
    if (["cd", "pushd", "popd"].includes(words[0]) && segment.before === "&&") skippedCd.push(...cwds);
    // cd $(pwd): the target is the substitution's output, which words leave out. A
    // redirect can fail before cd runs, and past a definition a call may undo it, so the
    // shell is in either dir.
    const unseen = piped || segment.after === "&" || subbed;
    // bercail sandbox and scratch run start a child, whose cd does not move this shell.
    const moves = dropped.names.some((name) => name === "sandbox" || name === "scratch") ? undefined : words[0];
    if (moves === "cd" || moves === "pushd")
      place(
        cwds.flatMap((cwd) => {
          const to = unseen ? undefined : cdTarget(words, cwd, input.home);
          const dirs = redirects.length || defined ? [cwd, to] : [to];
          if (!unseen && words.slice(1).some((arg) => /^-[LPe@]*P/.test(arg)))
            dirs.push(cdTarget(words, cwd, input.home, true));
          // Keep the unknown cwd for git. A known expansion can only add a path to check.
          if ((!to || words.includes("--")) && !unseen && proofRole(input.role) && !input.boxed) {
            const expanded = words.filter((word) => word !== "--").map((word) => proofPath(word, input));
            dirs.push(cdTarget(expanded, cwd, input.home));
          }
          return dirs;
        }),
      );
    else if (moves === "popd") place(defined ? [...cwds, undefined] : [undefined]);
    // The split argv's one command starts at 0. Its tail can hold this same script.
    checkScripts(words, dropped.splitArgv ? `${part}/0` : part);
    // What eval or source sets stays set, and the guard cannot see what that is.
    if (words[0] === "eval" || words[0] === "source" || words[0] === ".") {
      gitEnv = branchMoved = true;
      vars.clear();
    }
    // On another machine or under a different root a path cannot name a checkout here.
    const remote = here.machine !== undefined;
    const forge = forgeCall(words, gitEnv || gitConfigEnv || remote ? undefined : here.cwd);
    // gt as it may run: an alias in Graphite's file can name submit or merge, with flags and a
    // folder of its own. gt's own reading of the words is decided too, so an alias never
    // loosens a check. Each run is read with its folder options and without, as the word after
    // --cwd may be a flag of its own.
    const forms =
      words[0] === "gt"
        ? [words, forge.words]
            .flatMap((typed) => gtRuns(typed, input.graphiteAliasRuns))
            .flatMap((run) => {
              const form = forgeCall(run, forge.dir);
              return [{ words: run, dir: form.dir }, form];
            })
        : [forge];
    if (!help && forms.some((form) => isForgeMerge(form.words))) {
      // gh-stack is an extension: allow its help without preserving the Graphite alias proof.
      if (!bareForm || command.includes("\\") || raw.join(" ") !== "gh stack merge --help") return block(prMerge);
    }
    // The words as written go last, so a block names what the agent wrote.
    // entire's own words keep --repo: it is one of entire's value flags, and can itself be
    // another flag's value, so stripping it with the next word could drop the verb. forge.dir
    // still takes the folder's trust away.
    const call = pluginCall(forge.words);
    const entire = forge.words[0] === "entire" && !call;
    // entire's words as bash passes them, empty ones included: an empty value (--project "")
    // would take the next word, the verb, in their place.
    const kept = entire ? emptiesKept(raw, words) : undefined;
    const ownWords = entire ? (kept?.words ?? words) : forge.words;
    // cobra skips any other empty word: entire "" trail merge runs trail merge.
    const valued = entire ? entireValueFlags : pluginValueFlags;
    const skipped = ownWords.filter((word, i) => word || valued.has(ownWords[i - 1]));
    const readings = [
      entire ? entireValueReading(ownWords) : undefined,
      ownWords,
      skipped.length < ownWords.length && (entire || call) ? skipped : undefined,
    ];
    // entire itself, as Shep wrote it: no substitution, no shell it runs in, and no prefix or
    // wrapper (env -C, sudo, …) that commandWords dropped and that could change its folder or argv.
    const literal =
      depth === 0 && staticArgs && !segment.subs.length && raw[0] === "entire" && words.length === raw.length;
    const written = depth === 0 && !segment.subs.length ? raw : undefined;
    const exact = !unread && !raw.includes("");
    // The words bash passes, one for one: no wrapper or runner that may add some, each word
    // plain, and no process substitution, which passes a word the guard does not read. A Brain
    // or Graph call only as the one command a Shep card would run, by name, with no selector
    // forgeCall dropped: no runner, path, or earlier export or PATH=… that changes what runs.
    // Only a local setup change reads it, so only one parses the command again.
    const plainArgv =
      (entire
        ? kept?.whole === true
        : depth === 0 &&
          call !== undefined &&
          pluginCallKind(call) === "localSetup" &&
          runsAsTyped(command, input, forge.words)) &&
      !here.hiddenArgs &&
      !here.unreadPush &&
      !segment.unclosed &&
      segment.plain;
    // Empty words the guard cannot place leave the command unread.
    const unplaced = entire && !kept && raw.includes("");
    const kinds = readings.map(
      (reading) => reading && (unplaced ? "ask" : entireKind(reading, subbed, ownWords, exact, plainArgv)),
    );
    if (kinds[1] && !help) {
      kinds.forEach((kind, i) => {
        if (kind)
          decision = worse(decision, decideEntire(kind, forge.words, forge.dir, here, readings[i], literal, written));
      });
      // graph verify runs these in --repo, which forgeCall left out of forge.dir. A selector
      // can swallow a repeated flag in one reading, leaving a different script to ask about.
      if (call?.key === "graph.verify") {
        for (const flag of ["--test", "--setup"]) {
          const script = call.flags.get(flag);
          if (script === undefined) continue;
          const start = wordOffset(words, forge.indices[script.index]);
          nested(
            script.value,
            { ...here, cwd: forge.dir, cwds: undefined, hiddenArgs: true },
            part,
            0,
            `${part}/flag${start}`,
          );
        }
      }
      const path = entirePath(forge.words);
      if (path.includes("checkout") || path.includes("resume") || forge.words.includes("--checkout"))
        branchMoved = true;
    }
    if (forge.words[0] === "entire" && repoHelp(forge.words, help)) decision = worse(decision, warn(repoHelpNote));
    // What each form publishes, and the flags it runs with: gh's as written.
    const publishes = forms.map((form) => ({
      ...form,
      publishing: help ? undefined : forgePublish(form.words),
      flags: words[0] === "gt" ? form.words : words,
    }));
    const forgePlain = plainWords(forge.words);
    const sync = words[0] === "gh" && forgePlain[1] === "repo" && forgePlain[2] === "sync";
    // gt takes short flags bundled: gt ss -nf forces too.
    const force = (word: string) =>
      word === "-f" || word.startsWith("--force") || (words[0] === "gt" && /^-[a-zA-Z]*f/.test(word));
    if (sync && words.some(force)) return forceFor(input);
    if (publishes.some(({ publishing, flags }) => publishing === "push" && flags.some(force))) return forceFor(input);
    // Any gt command, since an alias can name submit; words after -- are operands.
    const gtFlags =
      words[0] !== "gt"
        ? []
        : forms.flatMap(({ words: run }) => (run.includes("--") ? run.slice(0, run.indexOf("--")) : run));
    if (gtFlags.some((word) => /^--(ignore-out-of-sync-trunk|ignoreOutOfSyncTrunk)(=|$)/.test(word)))
      return block(staleTrunk);
    if (publishes.some(({ publishing, flags }) => publishing && hasNoVerify("push", flags))) return block(noVerify);
    const via = words[0] === "gt" ? `gt ${forgePlain[1] ?? "submit"}` : forgePlain.slice(0, 3).join(" ");
    // Each commit, and each push to a folder, decided once.
    const decided = new Set<string>();
    for (const { publishing, dir } of publishes) {
      const key = publishing === "push" ? `push ${dir}` : publishing;
      if (!key || decided.has(key)) continue;
      decided.add(key);
      decision = worse(
        decision,
        publishing === "commit"
          ? decideCommit(here)
          : dry
            ? (noChange(input.role) ?? allow)
            : decidePush([], dir, here, via),
      );
    }
    const refused = sync && !help ? noChange(input.role) : undefined;
    if (refused) decision = worse(decision, refused);
    if (isPolicyTrust(words)) decision = worse(decision, input.role === "shep" ? ask(trustAsk) : block(trustCommand));
    // A runner's child records its own git step, but the next push is in the outer shell.
    const cli = inner && bercailEntry(inner.words[0]) === "compiled" ? inner.words : invoked;
    const entry = bercailEntry(cli[0], runHere.cwd);
    // Only trust help right after the verb. Later flags can be literal data.
    const firstArg = cli[1] === "catch-up" ? cli[2] : cli[3];
    const compiledHelp = entry === "compiled" && !unread && ["--help", "-h"].includes(firstArg);
    if (!help && !compiledHelp && entry && cli[1] === "catch-up") {
      if (cli === invoked) {
        input.gitSteps?.push("bercail catch-up");
        if (!here.boxed) decision = worse(decision, noChange(input.role) ?? allow);
      }
      branchMoved = true;
    }
    // bin/bercail handles -h before cleanup. Match the whole command, not a segment
    // that may inherit redirects from an enclosing group.
    const shortCleanupHelp =
      entry === "launcher" &&
      bareForm &&
      typed.length === 3 &&
      typed[0] === raw[0] &&
      typed[1] === "cleanup" &&
      typed[2] === "-h";
    if (!help && !shortCleanupHelp) decision = worse(decision, decideCleanup(invoked, runHere, unread));
    decision = worse(decision, decideSpaceClose(words, here));
    if (!compiledHelp) decision = worse(decision, decideToolUpdate(invoked, here));
    decision = worse(decision, decideJob(invoked, here));
    if (words[0] === "bd") {
      const migration = bdMigration(words, exact && !here.xargs);
      if (migration === "pull") {
        // Compare the argv before basename stripped the program's path.
        const direct =
          input.role === "" &&
          input.hasUI &&
          deskAddress.test(input.selfTerminal ?? "") &&
          input.alone &&
          depth === 0 &&
          segments.length === 1 &&
          runsAsTyped(command, input, raw);
        decision = worse(decision, direct ? ask(bdPullAsk) : block(bdPullRefused));
      } else if (migration || here.bdMigrate)
        decision = worse(decision, noChange(input.role) ?? askOr(here, bdMigrateAsk, bdMigrateHeadless));
    }
    if (questionOp(words, "answer")) decision = worse(decision, block(answerCommand));
    if (runsPicker(invoked)) decision = worse(decision, block(pickCommand));
    if (!help && startsWebHolder(words)) return block(webHolderOnly);
    if (guardKill(words[0])) {
      // Only this Pi's direct children. A wrapper or another flag could widen or invert the match.
      const ownChildren =
        words[0] === "pkill" &&
        words[1] === "-P" &&
        words[2] === String(process.pid) &&
        (words.length === 3 || (words.length === 4 && !words[3].startsWith("-"))) &&
        depth === 0 &&
        runsAsTyped(command, input, words);
      if (!ownChildren) return block(broadKill);
    }
    decision = worse(decision, decideHcInput(words, here, subbed));
    if (questionOp(words, "push-approval")) decision = worse(decision, block(pushApprovalCommand));
    if (!compiledHelp && isRoutineAsk(invoked)) decision = worse(decision, block(routineAsk));
    if (
      ["guard-create", "guard-default", "guard-wait", "guard-claim"].some((op) => questionOp(words, op)) ||
      runsGuardAsk(invoked)
    )
      decision = worse(decision, block(guardAskCommand));
    if (!compiledHelp && input.role !== "shep") {
      const args = todoArgs(invoked, runHere.cwd);
      if (args && ["add", "done", "supersede"].includes(args[0])) decision = worse(decision, block(basecampWrite));
      if (args && (args[0] === "route" || (args[0] === "target" && ["add", "rm"].includes(args[1]))))
        decision = worse(decision, block(todoTargets));
    }
    if (isLand(invoked) && input.role !== "shep") decision = worse(decision, block(landCommand));
    if (sweepsLand(invoked) && !words.includes("--dry-run"))
      decision = worse(decision, askOr(here, landSweepAsk, headless, "publish"));
    if (runsLandWorker(invoked)) decision = worse(decision, block(landWorker));
    decision = worse(decision, decideAccountCli(words, input.role));
    decision = worse(decision, decideWrites(words, raw, redirects, here, subbed, writer));
    const prCheckout = words[0] === "gh" && forgePlain[1] === "pr" && forgePlain[2] === "checkout";
    const checkoutRefused = prCheckout && !help ? noChange(input.role) : undefined;
    if (checkoutRefused) decision = worse(decision, checkoutRefused);
    if (!help && (words[0] === "gt" || prCheckout)) branchMoved = true;
    if (!help && (isGhRelease(forge.words) || isGhApiRelease(forge.words))) {
      decision = worse(decision, decideRelease(forge.dir, here));
    }
    const git = parseGit(words, here.cwd);
    if (git && !help) {
      if (changesRepo(git)) input.gitSteps?.push(`git ${git.sub}`);
      if (gitEnv || gitConfigEnv || remote) git.dir = undefined;
      decision = worse(decision, dry ? (noChange(input.role) ?? allow) : decideGit(git, here, unread));
      if (movesBranch(git)) branchMoved = true;
    }
    if (decision.action === "block") return decision;
  }
  endPart(part);
  return [...asks, decision].reduce(worse, allow);
}

// Every path a Pi file tool may open for the one it was given, that one first. Pi 1.11 takes
// it as written; all but write then try the spellings macOS gives a name (a narrow space
// before AM/PM, NFD accents, a curly apostrophe), and all of those with Unicode spaces as
// plain ones. Older Pis make the spaces plain and drop a leading @ before they read the rest.
export function toolPaths(tool: string, given: string, home: string | undefined): string[] {
  const plain = (path: string) => path.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ");
  const spelled = [given, plain(given).replace(/^@/, "")].flatMap((named) => {
    let path = named;
    try {
      if (named.startsWith("file://")) path = fileURLToPath(named);
    } catch {
      /* Pi's tool throws on it too, and opens nothing. */
    }
    if (tool === "write") return [path];
    return [path, plain(path)].flatMap((p) => {
      const nfd = p.normalize("NFD");
      return [p, p.replace(/ (AM|PM)\./gi, "\u202f$1."), nfd, p.replace(/'/g, "\u2019"), nfd.replace(/'/g, "\u2019")];
    });
  });
  const expand = (p: string) => (home && (p === "~" || p.startsWith("~/")) ? join(home, p.slice(2)) : p);
  return [...new Set(spelled.map(expand))];
}

export function decideTool(
  tool: string,
  command: string | undefined,
  input: GuardInput,
  given?: string,
): GuardDecision {
  if (input.role === "web-reader") {
    if (!readerTools.has(tool)) return block(readerOnly);
    return sendsToken(input.toolArgs) ? block(tokenOut) : allow;
  }
  // read, edit, write, grep, find and ls all take a path; another tool's may not be a string.
  const paths = typeof given === "string" && given ? toolPaths(tool, given, input.home) : [];
  if (usesPersonalState(paths, input, "tool")) return block(proofFixture);
  // Before the write rules: a warning there would let a write to the secret through.
  for (const path of input.deskSecret || input.searchFiles?.length ? paths : []) {
    const target = resolve(input.cwd ?? "/", path);
    if (input.deskSecret && inSecret(tool, target, input.deskSecret.file, input.home)) return block(secretFile);
    const protectedPath = (p: string) => input.searchFiles?.some((file) => inSecret(tool, p, file, input.home));
    try {
      if (input.searchFiles?.length && (protectedPath(target) || protectedPath(canonical(target))))
        return block(secretFile);
    } catch {
      return block(secretFile); // A link loop leaves the target unknown.
    }
  }
  if (tool === "edit" || tool === "write") {
    const scratch = tool === "write" && paths.length > 0 && paths.every((path) => readOnlyWrite(path, input));
    if (noChange(input.role) && !scratch) return block(readOnlyTool);
    if (writesBeadsEnv(paths, input, true)) return block(bdEnvFile);
    if (writesGuardFiles(paths, input, true)) return block(protectedFile);
    if (writesTodoFiles(paths, input, true)) return block(todoFile);
    const { tmpdir } = input;
    if (tmpdir && paths.some((path) => inTmp(path, tmpdir))) return warn(tmpWrite(tmpdir));
  }
  if (tool === "bash") return input.role === "discuss" ? block(discussOnly) : decideBash(command ?? "", input);
  if (tool === "codemode") return block(codemodeOff);
  if (knowsTool(tool)) return allow;
  if (sendsToken(input.toolArgs)) return block(tokenOut);
  // The holder logs web_ask with the outcome. It isn't one of the reader's own webTools.
  if (tool === "web_ask" || webTools.has(tool)) return webRoles.has(input.role) ? allow : block(webRefused(tool));
  // A tool the guard cannot read (Pi's powershell, an MCP or extension tool) could run a
  // command it never sees, so the person says yes first.
  if (input.role === "discuss") return block(discussOnly);
  if (readOnlyRole(input.role)) return block(readOnly);
  if (input.role === "shep" || input.role === "shep-bg") return block(unknownToolShep(tool));
  return askOr(input, unknownToolAsk(tool), unknownToolHeadless(tool), "unknown");
}

// What a desk's prompt shows of a call to a tool the guard does not know: powershell's
// command, or the tool's input.
function callText(tool: string, input: unknown): string {
  const command = (input as { command?: unknown } | undefined)?.command;
  return tool === "powershell" && typeof command === "string" ? command : (JSON.stringify(input) ?? "");
}

// Where a plain tag or push writes refs: the common dir, through links, of the local repo
// for a tag (bercail-is7q), or the one push destination (bercail-zjjy). A worktree in
// scratch alone says nothing about where its refs live.
async function scratchAt(
  pi: ExtensionAPI,
  command: string,
  cwd: string,
  signal: AbortSignal | undefined,
): Promise<Pick<GuardInput, "scratchTag" | "scratchPush"> | undefined> {
  const words = command.trim().split(/ +/);
  const call = words.every((word) => plainWord.test(word)) ? parseGit(words, cwd) : undefined;
  if (!call || call.dir === undefined || !plainGlobal(call.global)) return undefined;
  const { dir, args, sub } = call;
  if (sub !== "tag" && sub !== "push") return undefined;
  try {
    // As lib/scratch.sh checks it: in a shared /var/tmp, a link or a folder others own or
    // can write to is not bercail's.
    const rootAt = process.env.BERCAIL_SCRATCH_ROOT || `/var/tmp/bercail-${process.getuid?.() ?? ""}`;
    const own = lstatSync(rootAt);
    if (!own.isDirectory() || own.uid !== process.getuid?.() || own.mode & 0o022) return undefined;
    const root = realpathSync.native(rootAt);
    const commonDir = (path: string) => {
      if (!isAbsolute(path) || /[\r\n\uFFFD]/.test(path)) return undefined;
      const repo = realpathSync.native(path);
      return /[\r\n\uFFFD]/.test(repo) ? undefined : repo;
    };
    const git = (...argv: string[]) => pi.exec("git", ["-C", dir, ...argv], { timeout: 5000, signal });
    const facts = sub === "push" ? pushFacts(args) : undefined;
    if (facts && !scratchPushArgs(args, facts)) return undefined;
    if (!facts && (!args.length || args.length > 2 || args.some((arg) => arg.startsWith("-")))) return undefined;
    if (!facts || facts.tags) {
      const read = await git("rev-parse", "--path-format=absolute", "--git-common-dir");
      if (read.code !== 0 || read.killed || read.stderr || !read.stdout.endsWith("\n")) return undefined;
      const local = commonDir(read.stdout.slice(0, -1));
      if (!local) return undefined;
      // git remote can omit file-based remotes, and git config misses their push mappings.
      for (const folder of ["remotes", "branches"]) {
        const path = join(local, folder);
        if (lstatSync(path, { throwIfNoEntry: false }) && readdirSync(path).length) return undefined;
      }
      if (!facts) {
        if (!local.startsWith(`${root}/`)) return undefined;
        const remotes = await git("remote");
        if (remotes.code !== 0 || remotes.killed || remotes.stderr || remotes.stdout !== "") return undefined;
        // Even without -s, tag.gpgSign would make a signed, annotated tag.
        const sign = await git("config", "--type=bool", "--default=false", "--get", "tag.gpgSign");
        if (sign.code !== 0 || sign.killed || sign.stderr || sign.stdout !== "false\n") return undefined;
        return { scratchTag: { dir, args: args.join(" "), common: local } };
      }
    }
    const remote = facts.remote;
    if (!remote) return undefined;
    // The remote's one push URL, or the word itself when no remote has that name.
    const named = await git("remote", "get-url", "--push", "--all", "--", remote);
    // 2: no remote of that name.
    if (named.code !== 0 && named.code !== 2) return undefined;
    if (facts.tags && (named.killed || (named.code === 0 && named.stderr))) return undefined;
    // One path: no second URL or newline, no scheme or host:, no ~ git expands to a home,
    // nothing Pi decoded lossily.
    const url = named.code === 0 ? named.stdout.replace(/\n$/, "") : remote;
    // eslint-disable-next-line no-control-regex
    if (/^~|[:\u0000-\u001f\u007f\uFFFD]/.test(url)) return undefined;
    // For the two tag flags, also rule out forced or deleted refs supplied by config.
    const selection = facts.tags ? "|push|mirror" : "";
    const config = await git(
      "config",
      "--null",
      "--get-regexp",
      `^(url\\..*\\.(push)?insteadof|remotes\\..*|remote\\..*\\.(vcs|receivepack${selection})|push\\.recursesubmodules|submodule\\.recurse)$`,
    );
    if (config.code !== 0 && config.code !== 1) return undefined;
    if (
      facts.tags &&
      (config.killed ||
        config.stderr ||
        config.stdout.includes("\uFFFD") ||
        (config.code === 1 ? config.stdout !== "" : !config.stdout.endsWith("\0")))
    )
      return undefined;
    // NUL-separated key and value: a rule's key (its URL) can hold a space or a newline.
    for (const entry of config.stdout.split("\0").filter(Boolean)) {
      const cut = entry.indexOf("\n");
      const [key, value] = cut < 0 ? [entry, ""] : [entry.slice(0, cut), entry.slice(cut + 1)];
      if (key.startsWith("url.")) {
        if (remote.startsWith(value) || url.startsWith(value)) return undefined;
      } else if (facts.tags && /^remote\..*\.(push|mirror)$/.test(key)) {
        if (key === `remote.${remote}.push`) return undefined;
        if (key === `remote.${remote}.mirror` && !/^(false|no|off|0)$/i.test(value)) return undefined;
      } else if (
        !["push.recursesubmodules", "submodule.recurse"].includes(key) ||
        !/^(false|no|off|0|check)$/i.test(value)
      )
        return undefined;
    }
    // git reads a relative URL from the worktree's top, not from the folder it runs in.
    if (!isAbsolute(url)) {
      const top = await git("rev-parse", "--show-toplevel");
      if (top.code !== 0 || realpathSync.native(top.stdout.replace(/\n$/, "")) !== realpathSync.native(dir))
        return undefined;
    }
    // The folder must be a git dir itself, as a bare repo is: where git -C finds a repo above
    // it, git push tries <path>/.git and <path>.git instead. Its refs live in its common dir,
    // a worktree's in its main repo.
    const at = isAbsolute(url) ? url : `${dir}/${url}`;
    const read = await pi.exec(
      "git",
      ["-C", at, "rev-parse", "--path-format=absolute", "--absolute-git-dir", "--git-common-dir"],
      { timeout: 5000, signal },
    );
    const [gitDir, common, ...more] = read.stdout.replace(/\n$/, "").split("\n");
    if (read.code !== 0 || more.length || !common || realpathSync.native(gitDir) !== realpathSync.native(at))
      return undefined;
    const repo = commonDir(common);
    return repo?.startsWith(`${root}/`) ? { scratchPush: { dir, remote, url: repo } } : undefined;
  } catch {
    return undefined;
  }
}

// What hc's terminal TARGET is to this agent. "picker" when its argv or its foreground's
// runs the person's picker, by what runs and not by a label an agent can change, or when
// hc cannot say: a failed hc get, or TARGET on another machine (machine/t7), whose
// program the guard does not read. "own" for its terminal, a child it started, or, when it
// is a bstack builder, judge or autopilot sibling (started with BERCAIL_SIBLING=1, fixed in
// its environment where a label could be changed), the lead that started it. A desk, an
// autopilot desk too, has its space's shell as parent and never types there.
async function terminalKind(pi: ExtensionAPI, target: string, signal: AbortSignal | undefined): Promise<TerminalKind> {
  if (target.includes("/")) return "picker";
  type Got = { address?: unknown; name?: unknown; parent?: unknown; argv?: unknown; foreground?: Got | null };
  const get = async (terminal: string) => {
    const out = await pi.exec("hc", ["get", terminal, "--json"], { timeout: 5000, signal });
    return out.code === 0 ? (JSON.parse(out.stdout) as Got) : undefined;
  };
  const self = process.env.HC_TERMINAL_ID;
  try {
    // A self hc cannot read makes the target another's, never a picker.
    const [it, me] = await Promise.all([get(target), self ? get(self).catch(() => undefined) : undefined]);
    // hc starts the holder through sh, with the script path in its argv even after a rename.
    const holder = (argv: unknown) =>
      Array.isArray(argv) && argv.some((w) => typeof w === "string" && basename(w) === "web-holder.ts");
    if (it?.name === "bercail-web" || holder(it?.argv) || holder(it?.foreground?.argv)) return "web";
    if (typeof it?.address !== "string" || argvRunsPicker(it.argv)) return "picker";
    if (it.foreground != null && argvRunsPicker(it.foreground.argv)) return "picker";
    if (typeof me?.address !== "string") return "other";
    const lead = process.env.BERCAIL_SIBLING === "1" && it.address === me.parent;
    return it.address === me.address || it.parent === me.address || lead ? "own" : "other";
  } catch {
    return "picker";
  }
}

// A desk's own branch, for its pushes: the last handoff record naming this terminal gives
// its worktree and branch. None for no record, a branch that is the trunk (main, master,
// the default branch origin's server names) or a default it cannot read, a name git resolves
// to another ref, git config that makes a push send more (tags, submodules, a mirror), or a
// push URL that is not origin's one fetch URL. mapped: git may send a refspec with no :dst elsewhere, by push.default upstream or a
// remote.origin.push. Read on each push: config and the server's default may change.
async function deskBranchAt(
  pi: ExtensionAPI,
  desk: string,
  cwd: string,
  signal: AbortSignal | undefined,
  requested: string | undefined,
): Promise<GuardInput["deskBranch"]> {
  let lines: string[];
  try {
    lines = readFileSync(join(stateDir(), "handoffs.jsonl"), "utf8").split("\n");
  } catch {
    return undefined;
  }
  let record: { path?: unknown; branch?: unknown } | undefined;
  for (let i = lines.length - 1; i >= 0 && !record; i--) {
    try {
      const line = JSON.parse(lines[i]);
      if (line?.desk === desk) record = line;
    } catch {}
  }
  const { path, branch } = record ?? {};
  // Its worktree is where the push runs, before git reads anything there or at origin.
  if (path !== cwd || !isAbsolute(path) || typeof branch !== "string" || !branch || isMainRef(branch)) return undefined;
  if (requested !== undefined && requested !== branch) return undefined;
  try {
    const git = (...args: string[]) => pi.exec("git", ["-C", path, ...args], { timeout: 5000, signal });
    // One place it pushes to, the one ls-remote reads origin's default from below.
    // Byte for byte but git's last newline: a path may end in a space.
    // Pi decodes output as UTF-8, so a path that is not decodes lossily: then it cannot tell.
    const fetch = await git("remote", "get-url", "--all", "origin");
    const push = await git("remote", "get-url", "--push", "--all", "origin");
    const url = fetch.stdout.replace(/\n$/, "");
    if (fetch.code !== 0 || push.code !== 0 || !url || /[\n\uFFFD]/.test(url) || push.stdout.replace(/\n$/, "") !== url)
      return undefined;
    // The branch's own name resolves to the branch, not a tag or other ref git looks up first.
    const full = await git("rev-parse", "--symbolic-full-name", branch);
    if (full.code !== 0 || full.stdout.trim() !== `refs/heads/${branch}`) return undefined;
    const config = await git(
      "config",
      "--get-regexp",
      "^(push\\.(default|followtags|recursesubmodules)|remote\\.origin\\.(push|mirror)|submodule\\.recurse)$",
    );
    if (config.code !== 0 && config.code !== 1) return undefined;
    const lines = config.stdout.split("\n").map((line) => line.trim().toLowerCase());
    const more = /^(push\.followtags|push\.recursesubmodules|remote\.origin\.mirror|submodule\.recurse)( |$)/;
    if (lines.some((line) => more.test(line) && !/ (false|no|off|0|check)$/.test(line))) return undefined;
    const mapped = lines.some(
      (line) => line.startsWith("remote.origin.push ") || /^push\.default (upstream|tracking)$/.test(line),
    );
    // The server's default branch, not the copy a fetch left in refs/remotes/origin/HEAD.
    const head = await git("ls-remote", "--symref", "origin", "HEAD");
    const remoteHead = /^ref: (refs\/heads\/\S+)\tHEAD$/m.exec(head.stdout)?.[1];
    if (head.code !== 0 || !remoteHead || remoteHead === `refs/heads/${branch}`) return undefined;
    return { path, branch, mapped };
  } catch {
    return undefined;
  }
}

async function branchAt(pi: ExtensionAPI, dir: string, signal: AbortSignal | undefined): Promise<string> {
  try {
    const result = await pi.exec("git", ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"], { timeout: 5000, signal });
    return result.code === 0 ? result.stdout.trim() : "";
  } catch {
    return "";
  }
}

type PolicyJson = {
  repo: string;
  /** The checkout's top folder: this worktree. */
  root?: string;
  /** [desk_secrets] in config.toml: the token file, and why it cannot be used, if so. */
  desk_secret?: { file: string; problem: string } | null;
  /** Entire captures sessions in this checkout (git_backend_entire_capture). */
  entire?: boolean;
  prompt: string;
  policy: { push: Policy["push"]; agent_may_release: boolean; production_scripts?: string[] };
  sources: Record<string, string>;
};

// bercail policy show --json, or undefined outside a git checkout or without bercail.
async function policyJson(
  pi: ExtensionAPI,
  dir: string,
  signal: AbortSignal | undefined,
): Promise<PolicyJson | undefined> {
  try {
    const result = await pi.exec(process.env.BERCAIL_BIN || "bercail", ["policy", "show", "--json", dir], {
      timeout: 10000,
      signal,
    });
    return result.code === 0 ? (JSON.parse(result.stdout) as PolicyJson) : undefined;
  } catch {
    return undefined;
  }
}

// What the guard enforces of bercail policy show --json. No JSON: the default, unread.
export function policyFromJson(json: PolicyJson | undefined): Policy {
  if (!json) return { ...defaultPolicy, unread: true };
  return {
    push: json.policy.push === "main" || json.policy.push === "branch" ? json.policy.push : "ask",
    agentMayRelease: json.policy.agent_may_release === true,
    entire: json.entire === true,
    production: (Array.isArray(json.policy.production_scripts) ? json.policy.production_scripts : [])
      .filter((script) => typeof script === "string" && script !== "")
      .map((script) => resolve(json.root ?? json.repo, script)),
    repo: json.repo,
    from: json.sources ?? {},
  };
}

// The repo's desk secret, for the guard's rules: every role gets them, even when
// the file is unusable.
export function deskSecretOf(json: PolicyJson | undefined): DeskSecret | undefined {
  const file = json?.desk_secret?.file;
  return file ? { file, root: json.root ?? json.repo } : undefined;
}

// A desk's lead, a builder, autopilot and a headless run may use the desk secret.
// Shep, background Shep, Discuss and the judge may not.
const secretRoles = new Set(["", "lead", "builder", "autopilot"]);

// For a role that may use it, puts the op shim in SHIM first on ENV's PATH and
// names the file for it there; the token stays in the file. Any other role, or
// a Pi started from a desk's shell, loses the shim it inherited. Returns what to
// tell the person when the secret is there but unusable.
export function useDeskSecret(
  json: PolicyJson | undefined,
  role: string,
  env: NodeJS.ProcessEnv,
  shim: string,
): string | undefined {
  const secret = json?.desk_secret;
  const dirs = (env.PATH ?? "").split(":");
  const path = dirs.filter((dir) => dir !== shim);
  if (path.length < dirs.length) env.PATH = path.join(":");
  delete env.BERCAIL_OP_SERVICE_ACCOUNT;
  if (!json || !secret?.file || !secretRoles.has(role)) return undefined;
  if (secret.problem)
    return `bercail: ${json.repo}'s desk secret is not used: ${secret.problem}. op asks the 1Password app instead.`;
  env.PATH = [shim, ...path].join(":");
  env.BERCAIL_OP_SERVICE_ACCOUNT = secret.file;
  return undefined;
}

// A review worktree (<repo>.review-<n>, from bercail review-pr) holds someone
// else's PR head, so its .pi/ extensions are the author's code.
export function isReviewWorktree(cwd: string): boolean {
  return cwd.split("/").some((part) => /\.review-\d+$/.test(part));
}

// A dangling symlink is on disk too: writing through it lands somewhere else.
export function onDisk(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

export function stateDir(): string {
  return join(process.env.XDG_STATE_HOME || join(process.env.HOME ?? "", ".local/state"), "bercail");
}

// URL credentials never reach the log.
const redactUrls = (text: string) => text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, "$1***@");

export function redact(command: string): string {
  const clean = redactUrls(command);
  return clean.length > 500 ? `${clean.slice(0, 500)}…` : clean;
}

// One line in a log under the state dir.
function appendLog(name: string, command: string, input: GuardInput, fields: Record<string, unknown>): void {
  try {
    const file = join(stateDir(), name);
    mkdirSync(dirname(file), { recursive: true });
    const entry = {
      at: new Date().toISOString(),
      terminal: process.env.HC_TERMINAL_ID ?? "",
      role: input.role || "lead",
      cwd: input.cwd,
      command: redact(command),
      ...fields,
    };
    appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch {
    // The log is for the person's audit; a full disk must not stop the agent.
  }
}

function logApproval(command: string, approved: string[], input: GuardInput): void {
  appendLog("guard-approvals.jsonl", command, input, { approved });
}

// Warnings and refusals share a log, so one seen often becomes evidence for a fix.
function logWarning(
  tool: string,
  command: string,
  kind: "warning" | "refusal" | "handoff",
  reasons: string[],
  input: GuardInput,
) {
  appendLog("guard-warnings.jsonl", command, input, { tool, kind, reasons });
}

// The line a warning adds to the tool's result; the agent repeats it in its report.
const warningLine = (warning: string) => `bercail guard warning: ${warning}`;

// What entire agent-help --json lists as read-only: top-level commands, or a
// command's subcommands. [] when entire is missing or says nothing.
async function entireReadOnly(
  pi: ExtensionAPI,
  command: string,
  cwd: string,
  signal: AbortSignal | undefined,
): Promise<string[]> {
  try {
    const args = ["agent-help", ...(command ? [command] : []), "--json"];
    const result = await pi.exec("entire", args, { timeout: 10000, signal, cwd });
    const json = JSON.parse(result.stdout) as { subcommands?: { name?: unknown; audience?: unknown }[] };
    return (json.subcommands ?? [])
      .filter((sub) => sub.audience === "read-only" && typeof sub.name === "string")
      .map((sub) => sub.name as string);
  } catch {
    return [];
  }
}

// The person's Decisions answer that approves this push, spent on it (bercail shep
// question push-approval claims it under the ledger's lock), and the push URL its card
// showed; or why none does: then it asks, and says so.
async function pushApproval(
  pi: ExtensionAPI,
  push: PushRequest,
  signal: AbortSignal | undefined,
): Promise<{ token: string; url: string } | { missed: string }> {
  const args = ["shep", "question", "push-approval", push.dir, push.remote, ...push.refspecs];
  const missed = (why: string) => ({ missed: `bercail shep question push-approval ${why}` });
  const result = await pi.exec(process.env.BERCAIL_BIN || "bercail", args, { timeout: 30000, signal });
  let out: { approved?: unknown; url?: unknown; reason?: unknown } | null = null;
  try {
    out = JSON.parse(result.stdout);
  } catch {}
  // A URL with a space or a newline is none: it goes in a config key.
  if (
    result.code === 0 &&
    typeof out?.approved === "string" &&
    /^Q[1-9]\d*@[1-9]\d*$/.test(out.approved) &&
    typeof out.url === "string" &&
    /^\S+$/.test(out.url)
  )
    return { token: out.approved, url: out.url };
  // Before the exit code, which Pi reads as 0 for a program it stopped.
  if (result.killed) return missed("was stopped, or gave no answer in 30 s");
  if (result.code !== 0) return missed(`failed: ${result.stderr.trim().split("\n")[0] || `exit ${result.code}`}`);
  return typeof out?.reason === "string" ? { missed: out.reason } : missed("gave no answer the guard can read");
}

// After a push an answer approved: the policy file its card pinned, trusted once it is on
// the trunk (bercail shep question policy-trust checks and writes it). What it did, as
// warnings; none when the card pinned none.
async function policyTrust(pi: ExtensionAPI, token: string, signal: AbortSignal | undefined): Promise<string[]> {
  const retry = `Run bercail shep question policy-trust ${token} again once the push is on the trunk.`;
  try {
    const result = await pi.exec(process.env.BERCAIL_BIN || "bercail", ["shep", "question", "policy-trust", token], {
      timeout: 90000,
      signal,
    });
    const out = JSON.parse(result.stdout) as { trusted?: string | null; repo?: string; reason?: string };
    if (result.code === 0 && typeof out.trusted === "string")
      return [`Trusted ${out.repo}'s new .bercail/policy.toml (sha256 ${out.trusted.slice(0, 12)}), as ${token} said.`];
    if (result.code === 0 && out.trusted === null && out.reason === undefined) return [];
    return [`Did not trust the policy file ${token} pinned: ${out.reason ?? "its trust was not written"}. ${retry}`];
  } catch {
    return [`Did not trust the policy file ${token} pinned: bercail shep question policy-trust failed. ${retry}`];
  }
}

/** What the guard looks up while it decides: reads only, in the order the decision asks. */
export type Lookups = {
  branch: (dir: string) => Promise<string>;
  policy: (dir: string) => Promise<Policy>;
  entireHelp: (command: string) => Promise<readonly string[]>;
  terminal: (target: string) => Promise<TerminalKind>;
};

// The decision on a tool call with every lookup it needs made, and the input it was
// made on. Past the lookups it makes, headless refuses. A UI decides the rest on
// worst-case facts, so a rule that refuses still refuses (an unread branch, the
// default policy in an Entire repo, no read-only entire command), and anything else asks.
export async function decideLive(
  tool: string,
  command: string | undefined,
  start: GuardInput,
  path: string | undefined,
  look: Lookups,
): Promise<{ decision: GuardDecision; input: GuardInput }> {
  let input = start;
  let decision = decideTool(tool, command, input, path);
  for (let i = 0; i < 8 && lookup(decision); i++) {
    if (decision.action === "need-branch")
      input = { ...input, branches: { ...input.branches, [decision.dir]: await look.branch(decision.dir) } };
    else if (decision.action === "need-policy")
      input = { ...input, policies: { ...input.policies, [decision.dir]: await look.policy(decision.dir) } };
    else if (decision.action === "need-entire-help") {
      const key = decision.command;
      input = { ...input, entireHelp: { ...input.entireHelp, [key]: await look.entireHelp(key) } };
    } else if (decision.action === "need-terminal")
      input = { ...input, terminals: { ...input.terminals, [decision.target]: await look.terminal(decision.target) } };
    decision = decideTool(tool, command, input, path);
  }
  if (lookup(decision) && !input.hasUI) decision = block(tooManyRepos);
  if (lookup(decision)) {
    let worst = input;
    for (let i = 0; i < 64 && lookup(decision); i++) {
      if (decision.action === "need-branch") worst = { ...worst, branches: { ...worst.branches, [decision.dir]: "" } };
      else if (decision.action === "need-policy")
        worst = {
          ...worst,
          policies: { ...worst.policies, [decision.dir]: { ...defaultPolicy, entire: true, repo: decision.dir } },
        };
      else if (decision.action === "need-entire-help")
        worst = { ...worst, entireHelp: { ...worst.entireHelp, [decision.command]: [] } };
      else if (decision.action === "need-terminal")
        worst = { ...worst, terminals: { ...worst.terminals, [decision.target]: "picker" } };
      decision = decideTool(tool, command, worst, path);
    }
    if (decision.action !== "block") decision = ask(tooManyReposAsk, "unknown");
  }
  return { decision, input };
}

// Shep never waits on a confirm (docs/plans/shep-free-guard.md): an ask in its session
// becomes one of these operations, pinned to the objects it acts on, and a model-free
// worker (guard-ask.ts) runs it only on the person's Allow on a Decisions card.

/** What Shep's command asks for, read from its words alone. */
export type GuardOp =
  // gone: bercail cleanup --gone, which records a checkout removed some other way.
  | { kind: "cleanup"; path: string; gone?: true }
  // job: a trail job's bercail job merge, which closes the trail once no change is open.
  | { kind: "trail merge"; dir: string; trail: string | null; job?: string }
  // lease: a restack's --force-with-lease, on its one refspec's branch. deletes: landed CI
  // refs, or the one leftover branch, it deletes, each leased at its commit, and no refspecs.
  | {
      kind: "push";
      dir: string;
      remote: string;
      refspecs: string[];
      lease?: { ref: string; old: string };
      deletes?: { ref: string; old: string }[];
    }
  // Any other one command, run as these words in dir with no shell.
  | { kind: "command"; dir: string; argv: string[] };

/** What it acts on, read from disk, git and entire: the worker runs on these alone. */
export type GuardFacts =
  // A config.toml edit: the lines its --dry-run adds and removes.
  | { kind: "command"; dir: string; argv: string[]; diff: string }
  // A desk answer's Yes, in the desk's worktree: what its --dry-run says it answers.
  | { kind: "command"; dir: string; argv: string[]; answer: string }
  // A policy trust, in the repo it names: what bercail policy preview says it trusts.
  | { kind: "command"; dir: string; argv: string[]; trust: string }
  // An annotated release tag, in the repo's real path: the commit's hash, which the card shows.
  | { kind: "command"; dir: string; argv: string[]; tag: string }
  // A sweep of landed CI refs, in the checkout it names: the remote it sweeps, which the card shows.
  | { kind: "command"; dir: string; argv: string[]; sweep: string }
  // A Herdr space's close: the space, its folder and whether that is there, which the card shows.
  | { kind: "command"; dir: string; argv: string[]; space: string }
  // job: the job the worktree's latest handoff names; closedJob: that job, while it reads closed.
  | { kind: "cleanup"; worktree: string; branch: string | null; head: string; job?: string; closedJob?: string }
  // The gone checkout's path as its handoffs name it, their one repo, the last one's branch,
  // and how many there are.
  | { kind: "cleanup"; gone: true; path: string; repo: string; branch: string | null; handoffs: number }
  // stack: what Entire merges with the change, as entire trail stack reads; null when it could not be read.
  // policyTrust: the .bercail/policy.toml it puts on the trunk, when it edits it: its sha256 and its diff.
  | {
      kind: "trail merge";
      checkout: string;
      trailId: string;
      change: string;
      head: string;
      base: string;
      stack: { beneath: string[]; base: string } | null;
      job?: string;
      policyTrust?: { sha256: string; diff: string };
    }
  | {
      kind: "push";
      dir: string;
      gitDir: string;
      url: string;
      refspecs: string[];
      lease?: { ref: string; old: string };
      handoff?: string; // fingerprint of the handoff authorizing a lease push
      deletes?: { ref: string; old: string }[];
    }
  | { kind: "command"; dir: string; argv: string[] };

// The words of each command joined by &&, as bash passes them, when nothing in them
// expands: bare words of plain characters (a hash refspec's ^{commit} too), and quoted
// text, single or double, that holds no $, backtick or backslash in double quotes. A
// control character, a glob, a ~, a redirect, a pipe, a ; or a & alone: undefined.
function asWritten(command: string): string[][] | undefined {
  // Nothing the card could hide or reorder: no control, format (bidi) or line separator, no lone surrogate.
  if (!command.isWellFormed() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(command)) return undefined;
  const segments: string[][] = [[]];
  let i = 0;
  while (i < command.length) {
    if (command[i] === " ") {
      i++;
      continue;
    }
    if (command.startsWith("&&", i) && (command[i + 2] ?? " ") === " ") {
      segments.push([]);
      i += 2;
      continue;
    }
    let word = "";
    let bare = "";
    while (i < command.length && command[i] !== " ") {
      const c = command[i];
      if (c === "'" || c === '"') {
        const end = command.indexOf(c, i + 1);
        if (end < 0) return undefined;
        const text = command.slice(i + 1, end);
        if (c === '"' && /[$`\\]/.test(text)) return undefined;
        word += text;
        bare += "\0";
        i = end + 1;
        continue;
      }
      if (!/[\w./:@=^{}-]/.test(c)) return undefined;
      word += c;
      bare += c;
      i++;
    }
    // Braces expand unless they are a hash refspec's, whole and unquoted.
    if (/[{}^]/.test(bare) && (bare !== word || !hashRefspec.test(word))) return undefined;
    segments.at(-1)!.push(word);
  }
  return segments.every((words) => words.length) ? segments : undefined;
}

// v<major>.<minor>.<patch>, and a prerelease after a -: a name git takes as a tag's.
const releaseTag = /^v\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/;

// Programs that run their arguments as a script: the card would show the script, not what it runs.
const interpreters = new Set(["bash", "sh", "dash", "zsh", "ksh", "fish", "eval", "source", "."]);

// A word as the shell, and asWritten, read it back: bare when plain, else quoted.
const shellWord = (word: string) =>
  plainWord.test(word)
    ? word
    : !word.includes("'")
      ? `'${word}'`
      : !/[$`\\"]/.test(word)
        ? `"${word}"`
        : `'${word.replaceAll("'", `'"'"'`)}'`;
export const argvText = (argv: string[]) => argv.map(shellWord).join(" ");

// The whole command is these words as written, after at most one cd DIR &&.
function runsAsTyped(command: string, input: GuardInput, words: string[]): boolean {
  const op = guardOperation(command, input.cwd, input.home);
  return typeof op !== "string" && op.kind === "command" && JSON.stringify(op.argv) === JSON.stringify(words);
}

// The one operation a command is, or why it is not one: the whole command is that
// command, after at most one cd DIR &&, in words the shell passes as written.
export function guardOperation(command: string, cwd: string | undefined, home: string | undefined): GuardOp | string {
  const written = asWritten(command);
  const segments = segmentsOf(command);
  // The guard decides on segmentsOf's words: they must be the ones the worker runs.
  const same =
    written?.length === segments.length &&
    segments.every(
      (s, i) =>
        !s.subs.length &&
        !s.docs.length &&
        !s.unclosed &&
        s.after === (i < segments.length - 1 ? "&&" : "") &&
        JSON.stringify(s.words) === JSON.stringify(written[i]),
    );
  if (!same)
    return "it is not one command as written (no pipes, redirects, substitutions, variables, globs, or chains but cd DIR && …)";
  let dir = cwd;
  if (segments.length === 2 && segments[0].words[0] === "cd") {
    // An absolute path, which bash's cd reads as the guard does: no ~, option, empty word or CDPATH.
    if (segments[0].words.length !== 2 || !segments[0].words[1].startsWith("/"))
      return "its cd names no one absolute folder";
    dir = cdTarget(segments[0].words, cwd, home);
  } else if (segments.length !== 1) return "it runs more than one command";
  const words = segments.at(-1)!.words;
  // git follows a symlink before a .., and the guard reads .. as text.
  if ([...segments[0].words, ...words].some((word) => /(^|\/)\.\.(\/|$)/.test(word)))
    return "it names a folder with .., which a symlink can send elsewhere";
  if (dir === undefined || !isAbsolute(dir)) return "the guard cannot tell which folder it runs in";
  // The guard's checks read an empty word two ways, so the argv they judge may not be the one run.
  if (words.includes("")) return "it has an empty argument";
  // The worker runs the command itself: what an env prefix, a wrapper or a shell would run is not on the card.
  if (commandWords(words).length !== words.length || interpreters.has(basename(words[0])))
    return "it runs its command through an env prefix, a wrapper or a shell; run the command itself";
  // What op run or a runner starts, the guard checked as its own command. git, bercail and
  // entire have cards that pin what they act on, which a card for the runner's words would not,
  // and the gt it starts may read another alias file than the guard does.
  // A shell it starts runs a script the card would show only as text.
  let started = words;
  let wrapped = false;
  for (let n = 0; n < 8; n++) {
    const plain = commandWords(started);
    const next = runWords(plain);
    started = next?.words ?? plain;
    if (!next) break;
    wrapped = true;
  }
  const program = basename(started[0] ?? "");
  if (
    wrapped &&
    (bercailEntry(started[0]) ||
      ["git", "gt", "entire", "herdr-app"].includes(program) ||
      interpreters.has(program) ||
      Object.hasOwn(notRun, program))
  )
    return `it starts ${program} through op run or a runner, so its card would not pin what that acts on; run ${program} itself, as one command`;
  // What the guard reads as a cleanup or a trail merge, in any shape: only the pinned one is handed off.
  const plain = plainWords(words);
  const named = [basename(words[0]), ...words.slice(1)];
  const merges = [named, entireValueReading(named)].some((reading) => reading && entireKind(reading) === "merge");
  const entry = bercailEntry(words[0], dir);
  if (entry && plain[1] === "cleanup") {
    // The worker runs the launcher, which could read a private verb as a worktree name.
    if (entry === "compiled")
      return "a cleanup is handed off only through the bercail launcher; run bercail cleanup <worktree>";
    // --gone takes the absolute path its handoff names, which is gone: nothing to place.
    if (words.length === 4 && words[1] === "cleanup" && words[2] === "--gone" && words[3].startsWith("/"))
      return { kind: "cleanup", path: words[3], gone: true };
    if (words.length !== 3 || words[1] !== "cleanup" || words[2].startsWith("-"))
      return "bercail cleanup takes the one worktree it retires, or --gone and the absolute path of one already removed";
    return { kind: "cleanup", path: placeIn(dir, words[2])! };
  }
  if (merges) {
    if (words[1] !== "trail" || words[2] !== "merge" || words.length > 4 || words[3]?.startsWith("-"))
      return "a trail merge is handed off only as entire trail merge [<trail>|<repo>/<n>], or bercail job merge trail:<n> [--change <repo>/<n>]";
    return { kind: "trail merge", dir, trail: words[3] ?? null };
  }
  // bercail job merge trail:<n> [--change <repo>/<n>] [--repo DIR]: the trail's change, pinned
  // as a trail merge's, that the worker merges and then closes the trail with.
  if (entry && plain[1] === "job" && plain[2] === "merge") {
    if (words[1] !== "job" || words[2] !== "merge")
      return "a trail job merge is handed off only as bercail job merge trail:<n> [--change <repo>/<n>] [--repo DIR]";
    const flags: Record<string, string> = {};
    for (let i = 4; i < words.length; i += 2) {
      if (!["--change", "--repo"].includes(words[i]) || !words[i + 1] || flags[words[i]] !== undefined)
        return "a trail job merge is handed off only as bercail job merge trail:<n> [--change <repo>/<n>] [--repo DIR]";
      flags[words[i]] = words[i + 1];
    }
    const job = /^trail:([1-9][0-9]{0,8})$/.exec(words[3] ?? "");
    const change = flags["--change"];
    if (!job || (change !== undefined && !/^[\w.-]+\/[1-9][0-9]*$/.test(change)))
      return "a trail job merge names its trail as trail:<n>, and a change as <repo>/<n>";
    if (flags["--repo"] !== undefined) dir = placeIn(dir, flags["--repo"]);
    if (dir === undefined) return "its --repo names no one folder";
    return { kind: "trail merge", dir, trail: change ?? job[1], job: words[3] };
  }
  if (sweepsLand(words) && (words.length !== 4 || words[1] !== "land" || words[2] !== "sweep")) return landSweepShape;
  // A desk answer's Yes goes to a card only in its one shape; a No or a --dry-run runs unasked.
  if (answersDesk(words) && !deskYes(words) && !deskAnswerArgs(words)?.dry && deskAnswerArgs(words)?.answer !== "no")
    return "a desk answer's Yes is handed off only as bercail desk answer DESK yes --prompt ID";
  if (basename(words[0]) === "git") {
    let i = 1;
    if (words[1] === "-C") {
      dir = words[2] ? placeIn(dir, words[2]) : undefined;
      i = 3;
    }
    if (dir === undefined) return "its git -C names no one folder";
    const [sub, remote, ...refspecs] = words.slice(i);
    // An annotated release tag, the shape a release takes (bercail-nqyu); any other tag does not pin.
    if (sub === "tag") {
      const [a, name, m, message, commit, ...more] = words.slice(i + 1);
      if (a !== "-a" || !releaseTag.test(name ?? "") || m !== "-m" || !objectId.test(commit ?? "") || more.length)
        return "a tag is handed off only as git [-C DIR] tag -a v<version> -m <message> <commit hash>, an annotated release tag of a commit named by its full hash";
      return { kind: "command", dir, argv: ["git", "tag", "-a", name, "-m", message, commit] };
    }
    // A restack's push names its worktree with -C, as an absolute path, and nothing else.
    const restack = sub === "push" ? restackOf(words.slice(i + 1)) : undefined;
    if (restack && (segments.length !== 1 || i !== 3 || !isAbsolute(words[2])))
      return "a restack's push names its worktree as git -C <absolute path>, with no cd";
    if (restack) return { kind: "push", dir, remote: restack.remote, refspecs: [restack.spec], lease: restack.lease };
    // So does a delete of landed CI refs, or of one leftover branch.
    const landed = sub === "push" ? landDeletesOf(words.slice(i + 1)) : undefined;
    if (landed && (segments.length !== 1 || i !== 3 || !isAbsolute(words[2])))
      return "a leased delete names its checkout as git -C <absolute path>, with no cd";
    if (landed) return { kind: "push", dir, remote: landed.remote, refspecs: [], deletes: landed.deletes };
    if (sub !== "push" || !remote || !refspecs.length || [remote, ...refspecs].some((w) => w.startsWith("-")))
      return "a push is handed off only as git [-C DIR] push REMOTE REFSPEC..., with no flags, a restack as git -C <worktree> push --force-with-lease=refs/heads/<branch>:<old head> REMOTE <new head>:refs/heads/<branch>, a delete of landed CI refs as git -C <checkout> push --force-with-lease=refs/heads/bercail-land/<ref>:<its commit>... REMOTE :refs/heads/bercail-land/<ref>..., or a delete of one leftover branch in that same shape";
    if (!remoteName.test(remote)) return "it pushes to a URL, not a remote's name";
    return { kind: "push", dir, remote, refspecs };
  }
  return { kind: "command", dir, argv: words };
}

/** A read the pinning makes: its stdout without the newline that ends it, or a throw. */
export type Read = (command: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) => Promise<string>;

const bdBin = () => process.env.HANDOFF_BD_BIN || "bd";

// No GIT_DIR, GIT_CONFIG or the like of the caller's: they would point git elsewhere.
// A bd read must not inherit permission to migrate the store.
export function cleanEnv(command?: string): NodeJS.ProcessEnv {
  const bd = command === bdBin();
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !gitPlace.test(key) &&
          !gitConfigVar.test(key) &&
          key !== "GIT_ALTERNATE_OBJECT_DIRECTORIES" &&
          !(bd && key.startsWith("BD_")),
      ),
    ),
    GIT_TERMINAL_PROMPT: "0",
  };
}

export const readOut: Read = (command, args, cwd, env) =>
  new Promise((done, failed) =>
    execFile(
      command,
      args,
      { cwd, env: { ...cleanEnv(command), ...env }, timeout: 30000, maxBuffer: 8 * 1024 * 1024, encoding: "utf8" },
      (error, stdout, stderr) => {
        // Only the newline: a URL that ends in a space is another URL.
        if (!error) return done(stdout.replace(/\n+$/, ""));
        const why = (stderr || error.message).trim().split("\n")[0];
        failed(
          Object.assign(new Error(`${command} ${args.slice(0, 3).join(" ")}: ${why}`), {
            code: error.code,
            program: basename(command),
            gateBusy:
              error.code === 1 && (stdout.includes("workspace gate busy") || stderr.includes("workspace gate busy")),
          }),
        );
      },
    ),
  );

// A failed read in the guard's own words: the program and its exit code or errno, never
// its output, which may quote a token or a config file.
function readFailure(error: unknown): string {
  const { program, code } = error as { program?: string; code?: unknown };
  const errno = typeof code === "string" && /^E[A-Z]+$/.test(code) ? ` (${code})` : "";
  const how = typeof code === "number" ? ` with exit ${code}` : errno;
  if (program) return `${program} failed${how}`;
  return error instanceof SyntaxError ? "a read gave output that is not the JSON it expects" : "a read failed";
}

// The push URLs a card can show (shep/pi/question-target.ts showable): a path, ssh with
// no password, or http(s), git:// or entire:// with no user, and none with a query or a space.
const showableUrl = [
  /^\/[^\s?#]*$/,
  /^file:\/\/\/[^\s?#]*$/,
  /^[\w.-]+@[\w.-]+:[^\s?#]*$/,
  /^(ssh|git\+ssh|ssh\+git):\/\/([\w.-]+@)?[\w.-]+(:\d+)?\/[^\s?#]*$/,
  /^(https?|git|entire):\/\/[\w.-]+(:\d+)?\/[^\s?#@]*$/,
];

// A push URL as the card names it: an entire:// remote as the Entire project it is.
export function urlText(url: string): string {
  const entire = /^entire:\/\/[^/]+\/(.+)$/.exec(url);
  return entire ? `the Entire project ${entire[1]} (${url})` : url;
}

const headRef = /^refs\/heads\/[\w./-]+$/;
const objectId = /^([0-9a-f]{40}|[0-9a-f]{64})$/;

function fail(why: string): never {
  throw new Error(why);
}

// A read that failed of what the card pins (the remote, or a job's issue): a loaded machine,
// a dropped link or a locked beads database says nothing of what it holds, so it is no
// reason a card's facts changed. The worker tries again. Its message names what was read.
export class Unchecked extends Error {}

// What may not go to a card at all: handOff gives Shep its message as the whole refusal.
class Refused extends Error {}
const unchecked =
  (what: string) =>
  (error: Error): never => {
    throw new Unchecked(`${what}: ${error.message}`);
  };

// The remote's one push URL as git uses it, which git then sends to as written: a
// group, several URLs, one with a credential, or one a url.* rule rewrites again does not
// pin. A local repo is pinned by its real path, so a symlink moved later cannot redirect it.
async function pinUrl(read: Read, dir: string, remote: string): Promise<string> {
  const urls = (await read("git", ["-C", dir, "remote", "get-url", "--push", "--all", "--", remote], dir))
    .split("\n")
    .filter(Boolean);
  if (urls.length !== 1) fail(`${remote} must push to one URL, not ${urls.length}`);
  let url = urls[0];
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(url) || !showableUrl.some((shape) => shape.test(url)))
    fail(`${remote}'s push URL is not one a card can show: a path, ssh, or https with no credential or query`);
  // git decodes a file:// URL's %-escapes, which a path read here would not.
  if (url.startsWith("file://")) fail(`${remote}'s push URL is a file:// URL; set it to the repo's path`);
  if (url.startsWith("/")) {
    // realpath reads .. as text before it follows a symlink; git follows the symlink first.
    if (/(^|\/)\.\.?(\/|$)/.test(url)) fail(`${remote}'s push URL names a folder with . or ..`);
    try {
      url = realpathSync(url);
    } catch {
      fail(`${remote}'s push URL ${url} is not a repo on this machine`);
    }
  }
  // NUL-separated: a rule's key (its URL) can hold a space or a newline.
  const rules = await read(
    "git",
    ["-C", dir, "config", "--null", "--get-regexp", "^url\\..*\\.(push)?insteadof$"],
    dir,
  ).catch((error) => (error.code === 1 ? "" : Promise.reject(error)));
  for (const entry of rules.split("\0").filter(Boolean))
    if (url.startsWith(entry.slice(entry.indexOf("\n") + 1))) fail(`a url.* rule rewrites ${remote}'s push URL`);
  return url;
}

// Each refspec as <object ID>:<full branch ref>: a source git names, sent to the ref
// git would update. A delete, a glob, a tag, or a ref git would pick from the remote's
// refs or remote.<name>.push (a short destination, or none under that config) does not pin.
async function pinRefspec(read: Read, dir: string, spec: string, mapped: boolean): Promise<string> {
  const parts = spec.split(":");
  if (parts.length > 2 || !parts[0] || spec.includes("*")) fail(`${spec} is not one source to one branch`);
  const [src, dst] = parts;
  const git = (...args: string[]) => read("git", ["-C", dir, ...args], dir);
  const full =
    src === "HEAD"
      ? await git("symbolic-ref", "-q", "HEAD").catch(() => "")
      : await git("rev-parse", "--symbolic-full-name", src).catch(() => "");
  // The commit of the ref it names, so the card's ref and commit are one reading.
  const oid = await git("rev-parse", "--verify", "--end-of-options", `${full || src}^{commit}`).catch(() =>
    fail(`${src} is not a commit in ${dir}`),
  );
  if (dst !== undefined && !dst.startsWith("refs/"))
    fail(`${spec} names its destination short, which git matches against the remote's refs; write refs/heads/${dst}`);
  if (dst === undefined && mapped)
    fail(`remote.<name>.push decides where ${spec} goes; write it as ${spec}:refs/heads/<branch>`);
  const ref = dst ?? full;
  if (!headRef.test(ref)) fail(`${spec} does not push to a branch the guard can name (refs/heads/<branch>)`);
  if (!objectId.test(oid)) fail(`${src} did not resolve to one commit`);
  return `${oid}:${ref}`;
}

// The change a trail merge acts on, read where Shep named it (a bare merge is the
// branch's), and the repo's main checkout, where the worker merges it.
async function pinTrail(read: Read, dir: string, trail: string | null, job?: string) {
  const here = realpathSync(await read("git", ["-C", dir, "rev-parse", "--show-toplevel"], dir));
  const worktrees = await read("git", ["-C", here, "worktree", "list", "--porcelain"], here);
  const checkout = realpathSync(worktrees.split("\n")[0].slice("worktree ".length));
  const args = ["trail", "show", ...(trail ? [trail] : []), "--json"];
  let out: string | undefined;
  // What entire showed rides on the reasons below that it gives no pin, for the worker's log
  // (bercail-6kii); never in the message, which goes on cards and events.
  const unpinned = (error: Error): never => {
    throw Object.assign(error, out === undefined ? {} : { shown: out });
  };
  let shown;
  try {
    // A job merge runs in the main checkout, so it is read there: what entire shows is what runs.
    out = await read(process.env.ENTIRE_BIN || "entire", args, job ? checkout : here);
    shown = JSON.parse(out);
  } catch (error) {
    // JSON.parse's message quotes the output.
    const why = error instanceof SyntaxError ? "its output is not JSON" : (error as Error).message;
    unpinned(new Error(`entire trail show failed: ${why} (trails need the network and Entire's login)`));
  }
  const changes = Array.isArray(shown?.changes) ? shown.changes : [];
  // A project trail's one open change; through a change or the branch, that change.
  const named = trail === null || trail.includes("/");
  const open = changes.filter((c: { status?: unknown }) => c?.status === "open");
  const change = named ? changes.find((c: { current?: unknown }) => c?.current === true) : open[0];
  if (!named && open.length !== 1)
    unpinned(new Error(`the trail has ${open.length} open changes; name one as <repo>/<number>`));
  // Entire gives an open change null mergeability while it has no snapshot or could not read
  // one (entire agent-help trail show): unknown, which is no reason the card's head moved. A
  // change or base that moved too shows once Entire reads it again; until then nothing runs.
  if (change?.status === "open" && change.mergeability == null)
    unpinned(new Unchecked("the change's head: entire trail show gives no merge state for it now"));
  const head = change?.mergeability?.head_sha;
  if (
    typeof shown?.id !== "string" ||
    !shown.id ||
    change?.status !== "open" ||
    typeof change.repository !== "string" ||
    !/^[\w.-]+$/.test(change.repository) ||
    !Number.isSafeInteger(change.number) ||
    typeof head !== "string" ||
    !objectId.test(head) ||
    typeof change.base !== "string" ||
    !change.base
  )
    unpinned(new Error("entire trail show names no one open change with a head and a base"));
  const target = `${change.repository}/${change.number}`;
  // A job checks its own base when it runs. A bare merge needs that check on every pin, including after Allow.
  if (job && `trail:${shown.number}` !== job) fail(`${target} is not a change of ${job}`);
  const tip = job ? await originTips(read, checkout, change, target) : await onBase(read, checkout, change, target);
  const stack = await pinStack(read, job ? checkout : here, change.repository, change.number, change.base);
  const policyTrust = await policyEdit(read, checkout, change.base, stack, tip, head);
  return {
    kind: "trail merge" as const,
    checkout,
    trailId: shown.id,
    change: target,
    head,
    base: change.base,
    stack,
    ...(job ? { job } : {}),
    ...(policyTrust ? { policyTrust } : {}),
  };
}

// When a trail merge lands its change alone on the main checkout's trunk, and the change
// edits the policy file there: its head's file's sha256, as bercail policy trust hashes it,
// and its diff against the trunk's tip TIP, which the card shows. The person's Allow trusts
// that file once the trunk on origin holds it. Undefined when the change leaves the file
// alone or deletes it, takes other trails with it, or lands on another branch.
async function policyEdit(
  read: Read,
  checkout: string,
  base: string,
  stack: { beneath: string[]; base: string } | null,
  tip: string,
  head: string,
) {
  if (!stack || stack.beneath.length || stack.base !== base) return undefined;
  const git = historyGit(read, checkout);
  // The trunk as git_backend_trunk reads it: origin/HEAD, else init.defaultBranch, master, main.
  const has = (name: string) =>
    git("show-ref", "--verify", "--quiet", `refs/heads/${name}`).then(
      () => true,
      () => false,
    );
  const origin = await git("symbolic-ref", "--quiet", "refs/remotes/origin/HEAD").catch(() => "");
  const trunk = origin.startsWith("refs/remotes/origin/")
    ? origin.slice("refs/remotes/origin/".length)
    : await git("config", "--get", "init.defaultBranch")
        .catch(() => "")
        .then(async (named) => (named && (await has(named)) ? named : (await has("master")) ? "master" : "main"));
  if (base !== trunk) return undefined;
  const compare = (...args: string[]) =>
    git(
      "diff",
      "--no-color",
      "--no-ext-diff",
      // Every byte as text, as bercail policy preview shows it: no binary stub, no textconv.
      "--text",
      "--no-textconv",
      "--no-renames",
      ...args,
      "--end-of-options",
      tip,
      head,
      "--",
      policyFile,
    ).catch((error) => fail(`git diff could not compare ${policyAt(head)}: ${readFailure(error)}`));
  const status = await compare("--name-status");
  if (!status || status.startsWith("D")) return undefined;
  const diff = await compare();
  if (!diff.isWellFormed() || /\uFFFD|(?![\t\n])\p{Cc}|[\p{Cf}\p{Zl}\p{Zp}]/u.test(diff))
    fail(
      `${policyAt(head)} holds text a card cannot show as it is: a byte that is not UTF-8, or a control or bidi character`,
    );
  const sha256 = await blobSha256(checkout, `${head}:${policyFile}`).catch((error) =>
    fail(`${policyAt(head)} could not be read: ${(error as Error).message}`),
  );
  return { sha256, diff };
}

const policyAt = (head: string) => `${policyFile} at ${head.slice(0, 12)}`;

const policyFile = ".bercail/policy.toml";

// The sha256 of the blob SPEC (<commit>:<path>) in DIR's repo, of its bytes as bercail policy
// trust hashes a file. Not through Read, which gives text.
export function blobSha256(dir: string, spec: string): Promise<string> {
  return new Promise((done, failed) =>
    execFile(
      "git",
      ["-C", dir, "--no-replace-objects", "cat-file", "blob", spec],
      { cwd: dir, env: { ...cleanEnv(), GIT_GRAFT_FILE: "/dev/null" }, encoding: "buffer", maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) =>
        error
          ? failed(new Error(`git cat-file blob ${spec}: ${error.message.split("\n")[0]}`))
          : done(createHash("sha256").update(stdout).digest("hex")),
    ),
  );
}

// Local replacements and grafts can give a commit parents it does not have on origin.
const historyGit =
  (read: Read, dir: string) =>
  (...args: string[]) =>
    read("git", ["-C", dir, "--no-replace-objects", ...args], dir, { GIT_GRAFT_FILE: "/dev/null" });

// As in src/jobs/merge.ts, the gates must have run on a head that contains the base's tip.
// Entire gives us the base's name but not its commit, so check in the change's own repo.
async function onBase(
  read: Read,
  checkout: string,
  c: { repository: string; repositoryId?: unknown; branch?: unknown; base: string; mergeability: { head_sha: string } },
  target: string,
) {
  let repoId;
  try {
    repoId = JSON.parse(await read(process.env.ENTIRE_BIN || "entire", ["repo", "view", "--json"], checkout))?.repoId;
  } catch (error) {
    throw new Unchecked(`entire repo view in ${checkout}: ${readFailure(error)}`);
  }
  if (typeof repoId !== "string" || !repoId) fail(`entire repo view gave no repo ID for ${checkout}`);
  if (c.repositoryId !== repoId)
    fail(`${target} is a change of ${c.repository}, not of the repo in ${checkout}: merge it from ${c.repository}`);
  const tip = await originTips(read, checkout, c, target);
  const { branch, base } = c;
  const head = c.mergeability.head_sha;
  const git = historyGit(read, checkout);
  const holds = await git("merge-base", "--is-ancestor", "--end-of-options", tip, head).then(
    () => true,
    (error) =>
      error.code === 1 ? false : fail(`git merge-base could not compare ${target} with ${base}: ${readFailure(error)}`),
  );
  if (holds) return tip;
  // A shallow clone may lack the history that joins them: not knowing is not behind.
  if ((await git("rev-parse", "--is-shallow-repository")) === "true")
    fail(`${checkout} is a shallow clone. Run git fetch --unshallow origin there to check ${target} against ${base}`);
  return fail(
    `${target} at ${head.slice(0, 12)} is behind ${base} on origin (${tip.slice(0, 12)}). Bring ${String(branch)} up to date with ${base}, let its gates pass, and merge again`,
  );
}

// The base's tip on origin, read together with the change's branch, which must be at the head
// Entire shows, and both commits fetched into the checkout.
async function originTips(
  read: Read,
  checkout: string,
  c: { branch?: unknown; base: string; mergeability: { head_sha: string } },
  target: string,
) {
  const { branch, base } = c;
  if (typeof branch !== "string" || !branch) fail(`entire trail show gives no branch for ${target}`);
  const head = c.mergeability.head_sha;
  const git = historyGit(read, checkout);
  const ref = `refs/heads/${base}`;
  const topic = `refs/heads/${branch}`;
  // Read both tips together. Match the full ref, not a suffix matched by ls-remote.
  const remoteFailed = (error: unknown): never => {
    throw new Unchecked(`${target} against ${base} on origin: ${readFailure(error)}`);
  };
  const listed = await git("ls-remote", "--end-of-options", "origin", ref, topic).catch(remoteFailed);
  const refs = listed.split("\n").map((line) => line.split("\t"));
  const tip = refs.find(([, name]) => name === ref)?.[0];
  if (!tip || !objectId.test(tip)) fail(`origin has no commit for ${base}`);
  const current = refs.find(([, name]) => name === topic)?.[0];
  if (current !== head)
    fail(
      `origin's ${branch} is ${current?.slice(0, 12) || "missing"}, not ${head.slice(0, 12)}. Wait for Entire to show the branch's head and its gates`,
    );
  // Fetch only the missing commits.
  const missing = async (sha: string) => (await git("cat-file", "-t", sha).catch(() => "")) !== "commit";
  const want: string[] = [];
  if (await missing(tip)) want.push(ref);
  if (await missing(head)) want.push(topic);
  if (want.length) {
    for (const name of want)
      await git("check-ref-format", name).catch(() => fail(`${name} is not a branch git can name`));
    await fetchOnly(git, want).catch(remoteFailed);
  }
  return tip;
}

// Fetch REFS from origin without moving the checkout's refs or overwriting FETCH_HEAD.
const fetchOnly = (git: ReturnType<typeof historyGit>, refs: string[]) =>
  git(
    "fetch",
    "--quiet",
    "--no-tags",
    "--no-write-fetch-head",
    "--no-prune",
    "--refmap=",
    "--recurse-submodules=no",
    "origin",
    ...refs,
  );

// BRANCH's tip on DIR's origin, its commit fetched; undefined when origin has no such branch.
export async function originTip(dir: string, branch: string): Promise<string | undefined> {
  const git = historyGit(readOut, dir);
  const ref = `refs/heads/${branch}`;
  const listed = await git("ls-remote", "--end-of-options", "origin", ref);
  const tip = listed
    .split("\n")
    .map((line) => line.split("\t"))
    .find(([, name]) => name === ref)?.[0];
  if (tip && (await git("cat-file", "-t", tip).catch(() => "")) !== "commit") await fetchOnly(git, [ref]);
  return tip;
}

// The trails Entire merges with a change, bottom first, and the branch they all land on:
// Entire's server merges a native trail with every trail beneath it in its stack
// (entire-api/1069), and the merge names only the top one. A stack that cannot be read, in
// any part, is null: a read that fails may hide trails beneath, so it is never no stack.
async function pinStack(read: Read, dir: string, repo: string, number: number, base: string) {
  let shown;
  try {
    shown = JSON.parse(
      await read(process.env.ENTIRE_BIN || "entire", ["trail", "stack", `${repo}/${number}`, "--json"], dir),
    );
  } catch {
    return null;
  }
  if (shown?.stack === null && shown.unavailable !== true) return { beneath: [], base };
  const members = shown?.stack?.pull_requests;
  const into = shown?.stack?.base;
  if (!Array.isArray(members) || typeof into !== "string" || !/^[\w./-]+$/.test(into)) return null;
  // The change itself, at the position the server counts from the bottom: a list that left
  // out a trail beneath it would say otherwise.
  const at = members.findIndex((m) => m?.current === true);
  if (at < 0 || members[at].trail_number !== number || Number(shown.stack.position) !== at + 1) return null;
  const below = members.slice(0, at).map((m) => m?.trail_number);
  if (!below.every((n) => Number.isSafeInteger(n) && n > 0)) return null;
  return { beneath: below.map((n) => `${repo}/${n}`), base: into };
}

// A journal in bercail's state folder, oldest first. Each line must be an object, as jq's
// select over the file needs.
function journal(name: string): any[] {
  let lines: string[] = [];
  try {
    lines = readFileSync(join(stateDir(), name), "utf8").split("\n");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return lines.flatMap((line, i) => {
    if (!line.trim()) return [];
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {}
    if (typeof entry !== "object" || entry === null || Array.isArray(entry))
      fail(`${name} line ${i + 1} is not a JSON object`);
    return [entry];
  });
}

// The handoffs that name a checkout's path, oldest first.
const handoffsAt = (path: string) => journal("handoffs.jsonl").filter((handoff) => handoff.path === path);

// The last handoff in handoffs (handoffs.jsonl, read once) that started a desk in a checkout,
// unless bercail cleanup retired the checkout at or after it (retired: retired.jsonl).
function startedDesk(handoffs: any[], retired: any[], path: string) {
  const desk = handoffs
    .filter(
      (handoff) => handoff.path === path && handoff.desk && handoff.ok !== false && handoff.agent_started !== false,
    )
    .at(-1);
  const gone = desk && retired.some((line) => line.path === path && !(String(line.at) < String(desk.at ?? "")));
  return { desk, retired: Boolean(gone) };
}

// A stack branch another checkout git lists has out, or that its live desk was handed, is that
// checkout's to publish. worktrees: git worktree list --porcelain -z, split on NUL. A listed
// checkout that is gone holds nothing, nor one retired since its desk started.
function otherCheckoutOf(worktrees: string[], handoffs: any[], retired: any[], dir: string, ref: string) {
  const branch = ref.slice("refs/heads/".length);
  let path = "";
  let other = false;
  for (const field of worktrees) {
    if (field.startsWith("worktree ")) {
      path = field.slice("worktree ".length);
      let real = "";
      try {
        real = realpathSync(path);
      } catch {}
      other = real !== "" && real !== dir;
      const { desk, retired: gone } = other ? startedDesk(handoffs, retired, path) : { desk: undefined, retired: true };
      if (desk && !gone && desk.branch === branch)
        fail(`the handoff of ${path} names ${branch}, so it is that desk's to publish`);
    } else if (other && field === `branch ${ref}`)
      fail(`${branch} is checked out in ${path}, so it is that checkout's to publish`);
  }
}

// Gone only when lstat says so: a path it cannot read is not known to be gone, and throws.
function isGone(path: string): boolean {
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    return true;
  }
}

// An empty folder that is itself at path, reached through no link: what a checkout
// removed by hand can leave, and bercail cleanup --gone removes with rmdir.
function isEmptyFolder(path: string): boolean {
  return lstatSync(path).isDirectory() && realpathSync(path) === path && readdirSync(path).length === 0;
}

// A maintenance gate is a temporary refusal, not evidence about the job.
async function readBd(read: Read, repo: string, ...args: string[]) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read(bdBin(), [...args, "--json", "--readonly"], repo, {
        BEADS_GATE_WAIT_TIMEOUT: "500ms",
      });
    } catch (error) {
      if (!(error as { gateBusy?: boolean }).gateBusy || attempt >= 10) throw error;
      await new Promise((done) => setTimeout(done, 500));
    }
  }
}

// A cleanup --gone's checkout, as bercail cleanup --gone checks it, and stricter: nothing
// at its path but an empty folder, and handoffs that name it, all of one repo whose top
// folder git no longer lists it in. Dispatch retires every handoff at the path, so the
// repo whose policy speaks for it must own them all; their count pins them, so a later
// handoff there moves it.
// A handoff from before records carried repo proposes one by its path, as worktrunk puts
// a checkout beside the main one (<repo>.<branch, / and \ as ->), and the job's issue in
// that repo's beads binds it: handoff-spawn commented the checkout's path and branch there.
async function pinGone(read: Read, path: string) {
  // The journal bercail reads from /, as its shell spells it: join() would resolve a
  // relative root against Pi's folder, and collapse a .. that bash follows after a symlink.
  const root = process.env.XDG_STATE_HOME || process.env.HOME || "";
  if (!isAbsolute(root) || /(^|\/)\.\.(\/|$)/.test(root))
    fail("the state folder (XDG_STATE_HOME, else HOME) is not an absolute path without ..");
  if (!isGone(path) && !isEmptyFolder(path)) fail(`${path} is still there; bercail cleanup ${path} retires it`);
  const named = handoffsAt(path);
  if (!named.length) fail(`no handoff names ${path}, so no job waits on it`);
  const repoOf = (handoff: { repo?: unknown; branch?: unknown }) => {
    if (handoff.repo !== undefined && handoff.repo !== null) return handoff.repo;
    if (typeof handoff.branch !== "string" || !handoff.branch) return undefined;
    const suffix = `.${handoff.branch.replace(/[/\\]/g, "-")}`;
    return path.endsWith(suffix) && basename(path) !== suffix ? path.slice(0, -suffix.length) : undefined;
  };
  const repos = new Set(named.map(repoOf));
  const [recorded] = repos;
  if (repos.size !== 1 || typeof recorded !== "string" || !isAbsolute(recorded))
    fail(`the handoffs of ${path} name no one repo, whose policy could speak for them all`);
  const last = named.at(-1);
  if (last.branch !== undefined && typeof last.branch !== "string")
    fail(`the handoff of ${path} names a branch that is not text`);
  const repo = realpathSync(recorded);
  if (realpathSync(await read("git", ["-C", repo, "rev-parse", "--show-toplevel"], repo)) !== repo)
    fail(`the handoffs of ${path} name ${recorded}, which is not a repo's top folder`);
  const worktrees = await read("git", ["-C", repo, "worktree", "list", "--porcelain"], repo);
  const unrecorded = named.filter((handoff) => handoff.repo === undefined || handoff.repo === null);
  if (unrecorded.length && realpathSync(worktrees.split("\n")[0].slice("worktree ".length)) !== repo)
    fail(`the handoffs of ${path} name ${recorded}, which is not a repo's main checkout`);
  // bd may read another store than the folder's own (BEADS_DIR, a redirect): only its own vouches.
  if (
    unrecorded.length &&
    JSON.parse(await read(bdBin(), ["context", "--json", "--readonly"], repo))?.beads_dir !== join(repo, ".beads")
  )
    fail(
      `bd in ${recorded} reads another store than ${join(repo, ".beads")}, so its issues cannot say it owns ${path}`,
    );
  for (const { issue, branch } of unrecorded) {
    if (typeof issue !== "string" || !/^[a-z0-9][\w.-]*$/i.test(issue))
      fail(`a handoff of ${path} names no repo and no issue whose beads could say which repo owns it`);
    const said = `linked worktree ${path} (branch ${branch})`;
    const comments = JSON.parse(await readBd(read, repo, "comments", issue));
    const intro = (c: { text?: unknown }) =>
      typeof c?.text === "string" && c.text.startsWith("bercail handoff: ") && c.text.includes(said);
    if (!Array.isArray(comments) || !comments.some(intro))
      fail(`no comment on ${issue} in ${recorded}'s beads says "${said}", so ${recorded} is not known to own it`);
  }
  if (worktrees.split("\n").includes(`worktree ${path}`))
    fail(`git still lists ${path} as a worktree; run git -C ${repo} worktree prune first`);
  return {
    kind: "cleanup" as const,
    gone: true as const,
    path,
    repo,
    branch: last.branch || null,
    handoffs: named.length,
  };
}

// The main checkout owns the job and decides whether Shep may retire a linked worktree.
async function cleanupMain(read: Read, worktree: string): Promise<string> {
  const listed = await read("git", ["-C", worktree, "worktree", "list", "--porcelain", "-z"], worktree);
  const [first, kind] = listed.split("\0", 2);
  if (!first.startsWith("worktree /") || kind === "bare") fail(`no main checkout for ${worktree}`);
  return realpathSync(first.slice("worktree ".length));
}

// The job the worktree's latest handoff names, and it again as closedJob while it reads closed:
// a cleanup card pins both, so its worker runs nothing once that job is open again or another
// job is named, and a card asked while it was open runs once it closes (changedFacts). A job
// it names but cannot read throws Unchecked: unread is not known to be open, nor known to have
// changed.
async function pinJob(read: Read, worktree: string): Promise<{ job?: string; closedJob?: string }> {
  const issue = handoffsAt(worktree).at(-1)?.issue;
  if (issue === undefined || issue === null) return {};
  if (typeof issue !== "string" || !/^(trail:[1-9][0-9]{0,8}|[a-z0-9][\w.-]*)$/i.test(issue))
    fail(`the handoff of ${worktree} names a job the guard cannot read`);
  const main = await cleanupMain(read, worktree);
  const trail = issue.startsWith("trail:");
  const out = await (
    trail
      ? read(process.env.BERCAIL_BIN || "bercail", ["job", "show", issue, "--repo", main, "--json"], main)
      : readBd(read, main, "show", issue)
  ).catch(unchecked(`the job ${issue}`));
  const shown = JSON.parse(out);
  const job = Array.isArray(shown) ? shown[0] : shown;
  if (job?.id !== issue || typeof job.status !== "string")
    fail(`the guard could not read ${issue}, the job the handoff of ${worktree} names`);
  return job.status === "closed" || (trail && job.phase === "complete")
    ? { job: issue, closedJob: issue }
    : { job: issue };
}

// A gt command pins only under a name that is no alias: gt runs an alias as its file says at
// the Allow, not as it said when the card went up. The worker's checks pin through here too, so
// a card whose name became an alias since then no longer pins.
function refuseGtAlias(argv: string[]) {
  const aliases = readGraphiteAliases();
  if (!aliases) throw new Unchecked("Graphite's alias file: it cannot be read, so what gt runs is unknown");
  // The last place its command may be: a word before it may be an option's value.
  const at = gtCommandAt(argv).findLast((k) => aliases.has(argv[k]) || gtDefaultAliases.has(argv[k])) ?? -1;
  const runs = aliases.get(argv[at]) ?? gtDefaultAliases.get(argv[at]);
  if (!runs) return;
  const full = argvText([...argv.slice(0, at), ...runs, ...argv.slice(at + 1)]);
  throw new Refused(
    `gt ${argv[at]} is a Graphite alias, and what it runs can change while a card is open. Run the full command instead: ${full}. If that is another command, or starts with an alias too, leave it to the person.`,
  );
}

// The objects an operation acts on now. It throws when they cannot be pinned.
export async function pinOperation(op: GuardOp, read: Read = readOut): Promise<GuardFacts> {
  if (op.kind === "command" && basename(op.argv[0]) === "gt") refuseGtAlias(op.argv);
  if (op.kind === "trail merge") return pinTrail(read, op.dir, op.trail, op.job);
  if (op.kind === "cleanup" && op.gone) return pinGone(read, op.path);
  // Its folder by its real path, so a symlink moved later cannot send it elsewhere.
  if (op.kind === "command" && isPolicyTrust(op.argv)) return pinPolicyTrust(read, realpathSync(op.dir), op.argv);
  if (op.kind === "command" && editsConfig(op.argv)) return pinConfigEdit(read, realpathSync(op.dir), op.argv);
  if (op.kind === "command" && answersDesk(op.argv)) return pinDeskAnswer(read, op.dir, op.argv);
  if (op.kind === "command" && sweepsLand(op.argv)) return pinLandSweep(read, op.dir, op.argv[3]);
  if (op.kind === "command" && op.argv[0] === "git") return pinTag(read, op.dir, op.argv);
  if (op.kind === "command" && closesSpace(op.argv)) return pinSpaceClose(read, realpathSync(op.dir), op.argv);
  if (op.kind === "command") return { kind: "command", dir: realpathSync(op.dir), argv: op.argv };
  if (op.kind === "cleanup") {
    const worktree = realpathSync(op.path);
    const git = (...args: string[]) => read("git", ["-C", worktree, ...args], worktree);
    if (realpathSync(await git("rev-parse", "--show-toplevel")) !== worktree)
      fail(`${op.path} is inside a worktree; name the worktree itself`);
    const branch = await git("symbolic-ref", "-q", "HEAD").catch(() => null);
    const head = await git("rev-parse", "--verify", "HEAD^{commit}");
    return { kind: "cleanup", worktree, branch, head, ...(await pinJob(read, worktree)) };
  }
  const dir = realpathSync(await read("git", ["-C", op.dir, "rev-parse", "--show-toplevel"], op.dir));
  const gitDir = realpathSync(await read("git", ["-C", dir, "rev-parse", "--absolute-git-dir"], dir));
  if (op.deletes) {
    if (realpathSync(op.dir) !== dir) fail(`${op.dir} is not the checkout's top folder`);
    const url = await pinUrl(read, dir, op.remote);
    await pinLandDeletes(read, dir, url, op.deletes);
    return { kind: "push", dir, gitDir, url, refspecs: [], deletes: op.deletes };
  }
  const mapped = await read("git", ["-C", dir, "config", "--get-all", `remote.${op.remote}.push`], dir).then(
    (out) => out !== "",
    (error) => (error.code === 1 ? false : Promise.reject(error)),
  );
  const refspecs: string[] = [];
  for (const spec of op.refspecs) refspecs.push(await pinRefspec(read, dir, spec, mapped));
  if (new Set(refspecs.map((spec) => spec.split(":")[1])).size !== refspecs.length)
    fail("it pushes to the same branch twice");
  const url = await pinUrl(read, dir, op.remote);
  if (!op.lease) return { kind: "push", dir, gitDir, url, refspecs };
  if (realpathSync(op.dir) !== dir) fail(`${op.dir} is not the worktree's top folder`);
  const handoff = await pinLease(read, dir, url, op.refspecs[0], refspecs[0], op.lease.old);
  return { kind: "push", dir, gitDir, url, refspecs, lease: op.lease, handoff };
}

// Shared with dispatch. Keep card eligibility here so a change triggers the guard's
// existing reload check and high-stakes review.
export async function stackContains(common: string, backend: unknown, anchor: unknown, branch: unknown) {
  return stackHolds(common, backend, anchor, branch).catch(() => false);
}

// The same answer, but metadata it cannot read or that is malformed throws: no answer is
// not "in no stack".
async function stackHolds(common: string, backend: unknown, anchor: unknown, branch: unknown) {
  if (!stackName(anchor) || !stackName(branch)) return false;
  if (backend === "gh") return ghStackContains(common, anchor, branch);
  if (backend === "gt") return graphiteContains(common, anchor, branch);
  return false;
}

function malformed(path: string): never {
  throw new Error(`${path} is not stack metadata the guard can read`);
}

// A regular file at its own path: never follow symlinks or block on a FIFO.
function stackJson(path: string): unknown {
  const fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error(`${path} is not a small regular file`);
    return JSON.parse(readFileSync(fd, "utf8"));
  } finally {
    closeSync(fd);
  }
}

const stackName = (value: unknown): value is string => typeof value === "string" && value !== "";
const stackObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// The gh stack catalog lists both branches once, in one stack, excluding its trunk.
function ghStackContains(common: string, anchor: string, branch: string) {
  const path = join(common, "gh-stack");
  const catalog = stackJson(path);
  if (!stackObject(catalog) || catalog.schemaVersion !== 1 || !Array.isArray(catalog.stacks)) malformed(path);
  const stackOf = new Map<string, number>();
  for (const [i, stack] of catalog.stacks.entries()) {
    if (
      !stackObject(stack) ||
      !stackObject(stack.trunk) ||
      !stackName(stack.trunk.branch) ||
      !Array.isArray(stack.branches)
    )
      malformed(path);
    for (const entry of stack.branches) {
      if (!stackObject(entry) || !stackName(entry.branch) || entry.branch === stack.trunk.branch) malformed(path);
      if (stackOf.has(entry.branch)) malformed(path);
      stackOf.set(entry.branch, i);
    }
  }
  const at = stackOf.get(anchor);
  return at !== undefined && stackOf.get(branch) === at;
}

// In Graphite one branch must be on the other's parent chain to a configured trunk.
// Sharing only a trunk, or branching apart before it, does not prove membership.
async function graphiteContains(common: string, anchor: string, branch: string) {
  const path = join(common, ".graphite_repo_config");
  const config = stackJson(path);
  if (!stackObject(config)) malformed(path);
  const trunks = new Set<string>();
  if (config.trunk !== undefined) {
    if (!stackName(config.trunk)) malformed(path);
    trunks.add(config.trunk);
  }
  if (config.trunks !== undefined) {
    if (!Array.isArray(config.trunks)) malformed(path);
    for (const trunk of config.trunks) {
      if (!stackObject(trunk) || !stackName(trunk.name)) malformed(path);
      trunks.add(trunk.name);
    }
  }
  if (!trunks.size) malformed(path);
  if (trunks.has(anchor) || trunks.has(branch)) return false;
  const db = join(common, ".graphite_metadata.db");
  const parents = await graphiteParents(db);
  const chain = (start: string) => {
    const seen = new Set<string>();
    for (let at = start; !trunks.has(at);) {
      const parent = parents.get(at);
      if (seen.has(at)) malformed(db);
      if (!stackName(parent)) return null;
      seen.add(at);
      at = parent;
    }
    return seen;
  };
  const up = chain(anchor);
  const down = chain(branch);
  return up !== null && down !== null && (down.has(anchor) || up.has(branch));
}

async function graphiteParents(db: string) {
  const { DatabaseSync } = await import("node:sqlite");
  if (!lstatSync(db).isFile()) throw new Error(`${db} is not a regular file`);
  const store = new DatabaseSync(db, { readOnly: true });
  try {
    const parents = new Map<string, unknown>();
    for (const row of store.prepare("select branch_name, parent_branch_name from branch_metadata").all()) {
      if (!stackName(row.branch_name) || parents.has(row.branch_name)) throw new Error(`${db} is ambiguous`);
      parents.set(row.branch_name, row.parent_branch_name);
    }
    return parents;
  } finally {
    store.close();
  }
}

// A lease push binds the last started, unretired handoff in this checkout. That
// handoff owns its checked-out branch, or can vouch for its stack even when HEAD
// moved. The destination's local ref and remote lease must still match both heads.
async function pinLease(read: Read, dir: string, url: string, asked: string, pinned: string, old: string) {
  const [head, ref] = pinned.split(":");
  const branch = ref.slice("refs/heads/".length);
  if (isMainRef(ref)) fail(leaseToMain);
  if (asked.split(":")[0] !== head) fail(`${asked.split(":")[0]} is not a commit's full hash`);
  const handoffs = journal("handoffs.jsonl");
  const retired = journal("retired.jsonl");
  const { desk, retired: gone } = startedDesk(handoffs, retired, dir);
  if (!desk) fail(`no desk's handoff names ${dir} on ${branch}, so it is no desk's own branch`);
  if (gone) fail(`bercail cleanup retired ${dir} after its desk started, so it is no desk's own checkout`);
  const git = (...args: string[]) =>
    read("git", ["-C", dir, ...args], dir).catch((error) => (error.code === 1 ? "" : Promise.reject(error)));
  // The same path in another repo is another checkout. NUL-separated: a path can hold a newline.
  const worktrees = (await git("worktree", "list", "--porcelain", "-z")).split("\0");
  const main = worktrees[0].slice("worktree ".length);
  let recorded = "";
  try {
    recorded = isAbsolute(desk.repo) ? realpathSync(desk.repo) : "";
  } catch {}
  if (!recorded || !main || recorded !== realpathSync(main))
    fail(`the handoff of ${dir} names the repo ${desk.repo}, not this checkout's ${main || "unknown repo"}`);
  // The desk's own branch, checked out here; else a branch of its stack: the stack of its
  // handoff's branch or, when that branch is in no stack (a rebuild can drop it), of the
  // branch its checkout is on.
  const own = desk.branch === branch;
  const current = await git("symbolic-ref", "-q", "HEAD");
  if (!own || current !== ref) {
    const common = await git("rev-parse", "--path-format=absolute", "--git-common-dir");
    const root = common ? realpathSync(common) : "";
    const inStack = async (at: string, of: string) => root !== "" && (await stackContains(root, desk.git, at, of));
    const checkout = current.startsWith("refs/heads/") ? current.slice("refs/heads/".length) : "";
    // Only metadata read whole, or not there at all, can say the handoff's branch is in no stack.
    const tracked =
      root !== "" &&
      (await stackHolds(root, desk.git, desk.branch, desk.branch).catch((error) =>
        error?.code === "ENOENT" ? false : fail(`the guard cannot read the stack of ${dir}: ${error?.message}`),
      ));
    const anchor = tracked ? desk.branch : checkout;
    if (!anchor || !(await inStack(anchor, branch)))
      fail(
        own
          ? `${dir} is not on ${branch}: a restack's push publishes the checkout's own branch`
          : `no desk's handoff names ${dir} on ${branch}, so it is no desk's own branch`,
      );
    if (anchor !== branch)
      await read("git", ["-C", dir, "show-ref", "--verify", "--quiet", "--", `refs/heads/${anchor}`], dir);
  }
  otherCheckoutOf(worktrees, handoffs, retired, dir, ref);
  // The branch's own ref, exactly: not a symbolic one, nor a tag git would take for its name.
  if (await git("symbolic-ref", "-q", ref)) fail(`${ref} is a symbolic ref in ${dir}`);
  const now = await read("git", ["-C", dir, "show-ref", "--verify", "--hash", "--", ref], dir).catch((error) =>
    error.code === 128 ? "" : Promise.reject(error),
  );
  if (now !== head) fail(`${branch} is at ${now || "no commit"} in ${dir}, not ${head}`);
  const listed = await read("git", ["-C", dir, "ls-remote", "--symref", url, "HEAD", ref], dir).catch(
    unchecked("the remote"),
  );
  const there = listed.split("\n");
  const trunk = there.find((line) => line.startsWith("ref: ") && line.endsWith("\tHEAD"))?.slice(5, -5);
  if (!trunk) fail(`the guard cannot read the default branch of ${urlText(url)}`);
  if (trunk === ref) fail(`${branch} is the default branch of ${urlText(url)}`);
  const remoteHead = there.find((line) => line.endsWith(`\t${ref}`))?.split("\t")[0];
  if (remoteHead !== old)
    fail(`${branch} is at ${remoteHead ?? "nothing"} on ${urlText(url)}, not the old head ${old}`);
  // A replacement desk can inherit the same branch and heads, but not the card.
  return createHash("sha256").update(JSON.stringify(desk)).digest("hex");
}

// A landed CI ref goes only while nothing is lost with it: on the remote it is still at
// the commit its lease names, and that commit is on the remote's default branch, read now
// and found in this checkout, or the trunk made its change again (replayedOn). A leftover
// branch goes only when that branch holds its commit itself: no land replayed it. The trunk's
// commit is not pinned, so the trunk moving on does not stale the card; each pinning, the
// worker's last one too, reads it again. The history is the commits' own, as it is for a
// trail merge.
async function pinLandDeletes(read: Read, dir: string, url: string, deletes: { ref: string; old: string }[]) {
  const { there, loss } = await landTrunk(read, dir, url, ...deletes.map((d) => d.ref));
  for (const { ref, old } of deletes) {
    const now = there.find((line) => line.split("\t")[1] === ref)?.split("\t")[0];
    if (now !== old) fail(`${ref} is at ${now ?? "nothing"} on ${urlText(url)}, not ${old}`);
    const why = await loss({ ref, old });
    if (why) fail(`${ref} at ${old}: ${why}`);
  }
}

// What the remote lists now for these ref patterns, and why deleting one of those refs could
// lose something: undefined when its default branch holds the commit or, for a land ref, made
// its change again.
async function landTrunk(read: Read, dir: string, url: string, ...refs: string[]) {
  const git = historyGit(read, dir);
  // Older protocols hide branch aliases. Even an empty server option makes Git refuse
  // a fallback to one of them, so a leftover branch's delete cannot follow a hidden alias.
  const landOnly = refs.every((ref) => ref.startsWith("refs/heads/bercail-land/"));
  const list = landOnly ? ["ls-remote"] : ["-c", "protocol.version=2", "ls-remote", "--server-option="];
  const listed = await git(...list, "--symref", "--end-of-options", url, "HEAD", ...refs).catch(
    unchecked("the remote"),
  );
  const there = listed.split("\n");
  const trunk = there.find((line) => line.startsWith("ref: ") && line.endsWith("\tHEAD"))?.slice(5, -5);
  const tip = there.find((line) => /^[0-9a-f]+\tHEAD$/.test(line))?.split("\t")[0];
  if (!trunk || !tip || (!landOnly && !trunk.startsWith("refs/heads/")))
    fail(`the guard cannot read the default branch of ${urlText(url)}`);
  if (!(await git("cat-file", "-t", tip).catch(() => "")).startsWith("commit"))
    fail(`${trunk} is at ${tip} on ${urlText(url)}, which ${dir} does not have; fetch it first`);
  const loss = async ({ ref, old }: { ref: string; old: string }) => {
    if (ref === trunk) return `it is the default branch of ${urlText(url)}`;
    if (await isAncestor(git, old, tip)) return undefined;
    const land = landRef.test(ref);
    if (land && (await replayedOn(git, old, tip))) return undefined;
    return `its commit is not on ${trunk} of ${urlText(url)}${land ? ", and no commit there makes the same change" : ""}, so deleting the ref could lose it`;
  };
  return { there, loss };
}

// A sweep names its checkout's top folder, whose policy speaks for it and whose origin it sweeps.
async function pinLandSweep(read: Read, at: string, checkout: string) {
  const named = realpathSync(placeIn(at, checkout) ?? fail(landSweepShape));
  const dir = realpathSync(await read("git", ["-C", named, "rev-parse", "--show-toplevel"], named));
  if (dir !== named) fail(`${checkout} is not the checkout's top folder`);
  const url = await pinUrl(read, dir, "origin");
  return { kind: "command" as const, dir, argv: ["bercail", "land", "sweep", dir], sweep: urlText(url) };
}

// Why a landed CI ref's land is not over: the wait bercail land started for its commit still
// runs, or a GitHub Actions run on the ref does. Other apps' check suites can stay queued for good.
async function landLive(read: Read, dir: string, url: string, { ref, old }: { ref: string; old: string }) {
  const labels = ["--label", "bercail.land=wait", "--label", `bercail.land_head=${old}`];
  const { terminals } = JSON.parse(await read("hc", ["ls", "--json", ...labels], dir));
  if (!Array.isArray(terminals)) fail("hc ls listed no terminals, so its land may still wait on CI");
  if (terminals.length) return `its land still waits on CI in hc terminal ${terminals[0].address}`;
  const [forge, owner, name] = repoOfUrl(url) ?? [];
  if (forge !== "gh") return undefined;
  const path = `repos/${owner}/${name}/commits/${old}/check-suites?per_page=100`;
  const shown = JSON.parse(await read("gh", ["api", "--hostname", "github.com", path], dir));
  const suites = shown?.check_suites;
  if (!Array.isArray(suites) || suites.length !== shown.total_count)
    fail("GitHub did not list all its check suites, so its CI may still run");
  const branch = ref.slice("refs/heads/".length);
  const runs = suites.some(
    (s) => s.app?.slug === "github-actions" && s.head_branch === branch && s.status !== "completed",
  );
  return runs ? "its CI still runs on GitHub" : undefined;
}

/** A sweep of origin's land CI refs (bercail-1vsg9): the push that deletes each one a delete
 *  of it alone would run for with no card, leased, and why each other one stays. */
export async function landSweep(checkout: string, read: Read = readOut) {
  const { dir } = await pinLandSweep(read, "/", checkout);
  const gitDir = await read("git", ["-C", dir, "rev-parse", "--absolute-git-dir"], dir);
  const url = await pinUrl(read, dir, "origin");
  const { there, loss } = await landTrunk(read, dir, url, "refs/heads/bercail-land/*");
  // Every ref asks the same of the policy and origin: read once.
  const answers = new Map<string, Promise<string>>();
  const once: Read = (command, args, cwd, env) => {
    const key = JSON.stringify([command, args, cwd, env]);
    if (!answers.has(key)) answers.set(key, read(command, args, cwd, env));
    return answers.get(key)!;
  };
  const deletes: { ref: string; old: string }[] = [];
  const kept: { ref: string; why: string }[] = [];
  for (const line of there) {
    const [old, ref = ""] = line.split("\t");
    if (!objectId.test(old) || !ref.startsWith("refs/heads/bercail-land/")) continue;
    const one = { ref, old };
    const check = async () => {
      if (!landRef.test(ref)) return "its name is not one the guard's delete can name";
      const own = await landDeleteDefault({ dir, url, deletes: [one] }, once);
      return own.defaults ? ((await loss(one)) ?? (await landLive(read, dir, url, one))) : own.why;
    };
    const why = await check().catch((error: Error) => `it could not be checked (${error.message})`);
    if (why) kept.push({ ref, why });
    else deletes.push(one);
  }
  return { deletes, kept, ...runOf({ kind: "push", dir, gitDir, url, refspecs: [], deletes }) };
}

const isAncestor = (git: ReturnType<typeof historyGit>, commit: string, of: string) =>
  git("merge-base", "--is-ancestor", "--end-of-options", commit, of).then(
    () => true,
    (error) => (error.code === 1 ? false : Promise.reject(error)),
  );

// Whether the trunk at tip made old's change again as another commit, as when land replays
// a change on a newer trunk (bercail-e5ujx): old's one parent is reachable from tip, and a
// commit since makes the same leaf changes (diff-tree's raw lines: paths, modes, object
// IDs). A patch-id would match a change that differs in whitespace or in where it applies.
// Leaves miss an empty tree, so a change that adds or removes one counts as lost; so does
// a shallow history, which can hide a parent.
async function replayedOn(git: ReturnType<typeof historyGit>, old: string, tip: string) {
  if ((await git("rev-parse", "--is-shallow-repository")) !== "false") return false;
  const [, parent, ...more] = (await git("rev-list", "--parents", "-n1", "--end-of-options", old)).split(" ");
  if (!parent || more.length || !(await isAncestor(git, parent, tip))) return false;
  const empty = await git("hash-object", "-t", "tree", "/dev/null");
  const change = async (commit: string) => {
    const args = ["-r", "-t", "--no-renames", "--no-abbrev", "--no-commit-id", commit];
    const lines = (await git("-c", "core.quotePath=true", "diff-tree", ...args)).split("\n").filter(Boolean);
    const head = (line: string) => line.split("\t")[0].split(" ");
    if (lines.some((line) => head(line).slice(2, 4).includes(empty))) return "";
    return lines
      .filter(
        (line) =>
          !head(line)
            .slice(0, 2)
            .some((mode) => mode.endsWith("040000")),
      )
      .join("\n");
  };
  const made = await change(old);
  if (!made) return false;
  const paths = await git("diff-tree", "-r", "-z", "--no-renames", "--name-only", "--no-commit-id", old);
  const since = await git(
    "--literal-pathspecs",
    "rev-list",
    "--no-merges",
    "--end-of-options",
    `${parent}..${tip}`,
    "--",
    ...paths.split("\0").filter(Boolean),
  );
  for (const commit of since.split("\n").filter(Boolean)) if ((await change(commit)) === made) return true;
  return false;
}

// A config.toml edit, run by bercail itself, never the program Shep named: the lines
// its --dry-run adds and removes now, under the file's name. The card shows them. The
// worker runs it with --expect and their hash, so bercail writes only that edit, under
// its lock; the card is stale once they read otherwise.
async function pinConfigEdit(read: Read, dir: string, words: string[]) {
  const [, area, verb] = words;
  if (
    basename(words[0]) !== "bercail" ||
    !["config set", "config unset", "routine enable", "routine disable"].includes(`${area} ${verb}`) ||
    words.includes("--expect")
  )
    fail("a config change is handed off only as bercail config set|unset … or bercail routine enable|disable …");
  const bin = process.env.BERCAIL_BIN || "bercail";
  // The caller's -- ends the options, including the card's.
  const end = words.includes("--") ? words.indexOf("--") : words.length;
  const withFlags = (...flags: string[]) => [...words.slice(1, end), ...flags, ...words.slice(end)];
  const shown = await read(bin, withFlags("--dry-run"), dir);
  if (!shown.startsWith("unchanged: ") && !/^--- .+\n\+\+\+ .+\n@{2} /.test(shown))
    fail("no config diff to approve; check the arguments or put -- before a literal flag");
  const lines = shown.split("\n").filter((line) => /^[-+]/.test(line));
  const diff = lines.length ? lines.join("\n") : shown;
  const argv = ["bercail", ...withFlags("--expect", createHash("sha256").update(diff).digest("hex"))];
  return { kind: "command" as const, dir, argv, diff };
}

// A policy trust, run by bercail itself in the repo it names, by its real path: what
// bercail policy preview says it trusts (the sha256, the main checkout, the file and
// its diff against the version last trusted), which the card shows, only when it
// decoded whole and holds no control, format (bidi) or line separator but tab and
// newline. The worker runs bercail policy trust-pinned with that sha256 and main
// checkout, so bercail trusts only the file and repo the card showed; an older bercail
// refuses both verbs. Once the preview reads otherwise, the card is stale.
async function pinPolicyTrust(read: Read, dir: string, words: string[]) {
  const [program, area, verb, target, ...rest] = words;
  if (!bercailEntry(program) || area !== "policy" || verb !== "trust" || rest.length || target?.startsWith("-"))
    fail("a policy trust is handed off only as bercail policy trust [repo]");
  const repo = realpathSync(placeIn(dir, target ?? ".") ?? fail("its repo names no one folder"));
  const bin = process.env.BERCAIL_BIN || "bercail";
  const trust = await read(bin, ["policy", "preview", repo], repo);
  if (!trust.isWellFormed() || /\uFFFD|(?![\t\n])\p{Cc}|[\p{Cf}\p{Zl}\p{Zp}]/u.test(trust))
    fail(
      "bercail policy preview holds text a card cannot show as it is: a byte that is not UTF-8, or a control or bidi character",
    );
  const [first, second] = trust.split("\n");
  const hash = /^sha256: ([0-9a-f]{64})$/.exec(first)?.[1];
  const main = /^repo: {3}(\/.*)$/.exec(second ?? "")?.[1];
  if (!hash || !main) fail("bercail policy preview did not start with the file's sha256 and its repo");
  return { kind: "command" as const, dir: repo, argv: ["bercail", "policy", "trust-pinned", hash, main, repo], trust };
}

// An annotated release tag, made in the repo's real top folder: a commit by its full hash in
// the repo's own hash format (not a ref or an abbreviation that looks like one), which the
// object itself says is a commit, read and written with no replace refs, in the git dir the
// card names, where no ref of the tag's name is yet, not even a symbolic one. It pushes nothing.
// Once the git dir moves or the ref appears, the card is stale.
async function pinTag(read: Read, dir: string, words: string[]) {
  const [, sub, a, name, m, message, commit] = words;
  if (
    sub !== "tag" ||
    a !== "-a" ||
    m !== "-m" ||
    !releaseTag.test(name ?? "") ||
    !objectId.test(commit ?? "") ||
    words.length !== 7
  )
    fail("a tag is handed off only as git [-C DIR] tag -a v<version> -m <message> <commit hash>");
  const top = realpathSync(await read("git", ["-C", dir, "rev-parse", "--show-toplevel"], dir));
  const git = (...args: string[]) => read("git", ["-C", top, ...args], top);
  const gitDir = realpathSync(await git("rev-parse", "--path-format=absolute", "--git-common-dir"));
  const oid = await git("rev-parse", "--verify", "--quiet", "--end-of-options", commit).catch(() => "");
  const type = oid === commit ? await git("--no-replace-objects", "cat-file", "-t", oid).catch(() => "") : "";
  if (type !== "commit") fail(`${commit} is not a commit's full hash in ${top}`);
  // show-ref --exists: 0 when the ref is there, dangling or not; 2 when it is not.
  const absent = await git("show-ref", "--exists", `refs/tags/${name}`).then(
    () => false,
    (error) => (error.code === 2 ? true : Promise.reject(error)),
  );
  if (!absent) fail(`refs/tags/${name} already exists in ${top}`);
  return {
    kind: "command" as const,
    dir: top,
    argv: ["git", "--no-replace-objects", "tag", "-a", name, "-m", message, commit],
    tag: `It makes the annotated tag refs/tags/${name} of commit ${commit} in the repo whose git dir is ${gitDir}, and pushes nothing.`,
  };
}

// A desk answer's Yes, run by bercail itself in the desk's worktree: the prompt as its
// --dry-run reads it now, which the card shows. The worker pins it again while the card
// waits and before it runs, so a prompt that closed or changed withdraws the card.
async function pinDeskAnswer(read: Read, dir: string, words: string[]) {
  if (!deskYes(words)) fail("a desk answer's Yes is handed off only as bercail desk answer DESK yes --prompt ID");
  const bin = process.env.BERCAIL_BIN || "bercail";
  const prompt = JSON.parse(await read(bin, ["desk", "prompt", words[3]], dir)) as Partial<DeskPrompt>;
  if (prompt.id !== words[6] || typeof prompt.cwd !== "string" || !isAbsolute(prompt.cwd))
    fail(`desk ${words[3]} has another prompt waiting now, or none`);
  // A command the guard cannot read, no standing rule can vouch for (bercail-j89f).
  if (Array.isArray(prompt.may) && prompt.may.includes("unknown"))
    throw new Refused(
      `Shep may not answer Yes to desk ${words[3]}'s guard prompt, under any rule: the guard cannot read what its command does. It asked: ${prompt.reason} Answer No with a reason (bercail desk answer ${words[3]} no --prompt ${words[6]} --reason "<why>"), or leave it to the person.`,
    );
  const desk = realpathSync(prompt.cwd);
  const answer = await read(bin, [...words.slice(1), "--dry-run"], desk);
  return { kind: "command" as const, dir: desk, argv: ["bercail", ...words.slice(1)], answer };
}

// Closing a Herdr space ends every terminal in it: none may be working or blocked, and the
// card shows the space's folder and whether it is there. The worker pins it again, so a
// folder that came back, or a terminal that went back to work, withdraws the card. It
// reads and runs herdr-app as PATH finds it, never a program the command names.
async function pinSpaceClose(read: Read, dir: string, words: string[]) {
  const id = words[4];
  const confirmed = words.length === 5 || (words.length === 7 && words[5] === "--confirmed" && words[6] === "true");
  const shape = words.slice(0, 4).join(" ") === "herdr-app do space.close --id";
  if (!shape || !id || id.startsWith("-") || !confirmed)
    fail("a space close is handed off only as herdr-app do space.close --id <id> [--confirmed true]");
  const spaces = JSON.parse(await read("herdr-app", ["ls"], dir))?.spaces;
  if (!Array.isArray(spaces)) fail("herdr-app ls listed no spaces");
  const space = spaces.find((s) => s?.id === id);
  if (!space) fail(`no Herdr space ${id} is open`);
  if (space.machine != null) fail(`Herdr space ${id} is on another machine, so the guard cannot check its folder`);
  const list = (value: unknown, what: string): any[] => (Array.isArray(value) ? value : fail(`${what} is not a list`));
  if (space.folder != null && (typeof space.folder !== "string" || !space.folder))
    fail(`herdr-app ls names no folder path for space ${id}`);
  const folder: string | undefined = space.folder ?? undefined;
  // Every live terminal here as hc gets it, and those the window names, as bercail cleanup
  // reads them: one hc no longer knows (exit 3) has ended.
  const hc = process.env.HC_BIN || "hc";
  const panes = list(space.tabs, `space ${id}'s tabs`).flatMap((tab) => list(tab?.terminals, "a tab's terminals"));
  const named = panes.flatMap((pane) => [pane?.terminal, ...list(pane?.sub_agents ?? [], "a pane's agents")]);
  const live = list(JSON.parse(await read(hc, ["ls", "--json"], dir))?.terminals, "hc's terminals")
    .map((t) => t?.address)
    .filter((address) => typeof address !== "string" || !address.includes("/"));
  const records = new Map<string, any>();
  for (const address of new Set([...named, ...live])) {
    if (typeof address !== "string" || !address) fail(`a terminal of Herdr space ${id} or hc has no address`);
    const shown = await read(hc, ["get", address, "--json"], dir).catch((error) =>
      error.code === 3 ? undefined : Promise.reject(error),
    );
    if (shown === undefined) continue;
    const detail = JSON.parse(shown);
    // As bercail cleanup reads it: live or finished, else not known to have ended.
    if (detail?.address !== address || !["live", "finished"].includes(detail.state))
      fail(`hc gave no record of terminal ${address}`);
    records.set(address, detail);
  }
  // What the close ends: each pane's terminal and the agents under it, those Herdr or
  // bercail label for the space, and all that dies with any of them.
  // named holds only addresses: the loop above failed on any other.
  const ends = new Set<string>(named);
  for (const [address, detail] of records)
    if (detail.labels?.["herdr.space"] === id || detail.labels?.["bercail.space"] === id) ends.add(address);
  for (let grew = true; grew;) {
    grew = false;
    for (const [address, detail] of records)
      if (!ends.has(address) && detail.die_with_parent === true && ends.has(detail.parent)) {
        ends.add(address);
        grew = true;
      }
  }
  for (const address of ends) {
    const detail = records.get(address);
    if (detail?.state !== "live" || detail.status == null) continue;
    const state = detail.status.state;
    if (typeof state !== "string") fail(`terminal ${address} in Herdr space ${id} does not say its state`);
    if (state === "working" || state === "blocked") fail(`terminal ${address} in Herdr space ${id} is ${state}`);
  }
  return {
    kind: "command" as const,
    dir,
    argv: words,
    space: folder
      ? `Herdr space ${id} on ${folder}, which is ${isGone(folder) ? "gone" : "there"}`
      : `Herdr space ${id}, which has no folder`,
  };
}

// The fixed argv the worker runs, and where: never the text Shep wrote. A push goes
// to the pinned URL with no tags or submodules a config could add, each commit as
// <hash>^{commit}, which no ref named like the hash can shadow.
// A config edit, a policy trust, a land ref sweep or a desk answer pins the word bercail and runs this process's bercail:
// Shep's session finds it on PATH and the worker by its path, so a pinned path would
// read as changed in the worker and never run.
export function runOf(facts: GuardFacts): { argv: string[]; cwd: string } {
  if (facts.kind === "command" && ("diff" in facts || "trust" in facts || "sweep" in facts || "answer" in facts))
    return { argv: [process.env.BERCAIL_BIN || "bercail", ...facts.argv.slice(1)], cwd: facts.dir };
  if (facts.kind === "command") return { argv: facts.argv, cwd: facts.dir };
  if (facts.kind === "cleanup" && "gone" in facts)
    return { argv: [process.env.BERCAIL_BIN || "bercail", "cleanup", "--gone", facts.path], cwd: "/" };
  if (facts.kind === "cleanup")
    return { argv: [process.env.BERCAIL_BIN || "bercail", "cleanup", facts.worktree], cwd: "/" };
  if (facts.kind === "trail merge" && facts.job)
    return {
      argv: [
        process.env.BERCAIL_BIN || "bercail",
        "job",
        "merge",
        facts.job,
        "--change",
        facts.change,
        "--repo",
        facts.checkout,
      ],
      cwd: facts.checkout,
    };
  if (facts.kind === "trail merge")
    return { argv: [process.env.ENTIRE_BIN || "entire", "trail", "merge", facts.change], cwd: facts.checkout };
  return {
    argv: [
      "git",
      "-C",
      facts.dir,
      "push",
      "--no-follow-tags",
      "--recurse-submodules=no",
      ...(facts.lease ? [`--force-with-lease=${facts.lease.ref}:${facts.lease.old}`] : []),
      ...(facts.deletes ?? []).map((d) => `--force-with-lease=${d.ref}:${d.old}`),
      facts.url,
      ...facts.refspecs.map((spec) => spec.replace(":", "^{commit}:")),
      ...(facts.deletes ?? []).map((d) => `:${d.ref}`),
    ],
    cwd: facts.dir,
  };
}

// Which pinned facts differ between two pinnings of one operation.
export function changedFacts(was: Record<string, unknown>, now: Record<string, unknown>): string[] {
  const keys = [...new Set([...Object.keys(was), ...Object.keys(now)])];
  // A cleanup asked while its job was open, whose same job reads closed now: closing only makes it safer.
  const closed = (key: string) =>
    key === "closedJob" &&
    was.kind === "cleanup" &&
    was.closedJob === undefined &&
    was.job !== undefined &&
    was.job === now.closedJob;
  return keys
    .filter((key) => JSON.stringify(was[key]) !== JSON.stringify(now[key]) && !closed(key))
    .map((key) => `${key} changed`);
}

/** A handed-off ask, under guard-asks/ (0600): what the worker runs, and for whom. */
export type GuardTicket = {
  v: 1;
  id: string;
  at: string;
  /** The candidate deadline for an automatic Allow, not a limit on a manual wait. */
  expires: string;
  command: string;
  cwd: string;
  reason: string;
  op: GuardOp;
  facts: GuardFacts;
  shep: { terminal: string; session: string };
};

export const guardAsks = () => join(stateDir(), "guard-asks");
export const ticketId = /^[0-9a-f]{12}$/;
const expiry = 3600 * 1000;

// The ticket's one start state, written once: the worker's "started" or the guard's
// "void", whichever comes first. link() fails when the other already wrote it.
export function markStart(id: string, value: "started" | "void"): string {
  const file = join(guardAsks(), `${id}.state`);
  const temp = `${file}.${process.pid}.${value}`;
  writeFileSync(temp, value, { mode: 0o600 });
  try {
    linkSync(temp, file);
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return readFileSync(file, "utf8");
  } finally {
    rmSync(temp, { force: true });
  }
}

// A new ticket, mode 0600, never over another.
export function writeTicket(fields: Omit<GuardTicket, "v" | "id" | "at" | "expires">): GuardTicket {
  const id = randomBytes(6).toString("hex");
  const at = new Date();
  const ticket: GuardTicket = {
    v: 1,
    id,
    at: at.toISOString(),
    expires: new Date(at.getTime() + expiry).toISOString(),
    ...fields,
  };
  mkdirSync(guardAsks(), { recursive: true, mode: 0o700 });
  writeFileSync(join(guardAsks(), `${id}.json`), `${JSON.stringify(ticket)}\n`, { mode: 0o600, flag: "wx" });
  return ticket;
}

// Shep's ask, handed to a worker: the ticket, hc run, and the start handshake. The
// reason Shep reads: handed off, or refused with what to do instead.
async function handOff(
  pi: ExtensionAPI,
  command: string,
  input: GuardInput,
  asked: string,
  session: string,
  signal: AbortSignal | undefined,
  missed?: string,
  unanswered?: string,
): Promise<{ handed: boolean; reason: string }> {
  const op = guardOperation(command, input.cwd, input.home);
  // Why its repo's shep_may_run did not let it run with no card, or no Decisions answer
  // approved a push that could take one, so the next miss shows.
  const noAnswer =
    unanswered ??
    (typeof op !== "string" && op.kind === "push" && !op.lease && !op.deletes ? answerablePush : undefined);
  const note = missed
    ? ` shep_may_run did not apply: ${missed.replace(/\.$/, "")}.`
    : noAnswer
      ? ` No answer approved this push: ${redact(noAnswer).replace(/\.$/, "")}.`
      : "";
  const refused = (why: string) => ({
    handed: false,
    reason: `${asked} Shep's session never waits on a confirm, and this could not go to a Decisions card: ${why}. Run it as one command of its own, as written, after at most one cd DIR && (a push as git -C DIR push REMOTE BRANCH, a trail merge as bercail job merge trail:<n> [--change <repo>/<n>] --repo DIR), or leave it to the person.${note}`,
  });
  if (typeof op === "string") return refused(op);
  let facts: GuardFacts;
  try {
    facts = await pinOperation(op);
  } catch (error) {
    if (error instanceof Refused) return { handed: false, reason: `${error.message}${note}` };
    return refused((error as Error).message);
  }
  // Its card binds to the repo of the folder it acts in, read as the ledger reads it (repoOf
  // in question-target.ts): a folder with none is refused here, not by the worker after the handoff.
  const at = factsDir(facts);
  try {
    realpathSync(
      (await readOut("git", ["-C", at, "rev-parse", "--path-format=absolute", "--git-common-dir"], at)).trim(),
    );
  } catch (error) {
    return refused(
      `its card binds to the repo of ${at}, which the guard cannot resolve: ${(error as Error).message}; cd into the checkout of the repo it acts on`,
    );
  }
  const wait = Number(process.env.BERCAIL_GUARD_ASK_WAIT_MS) || 10000;
  const start = Date.now();
  let id: string;
  try {
    ({ id } = writeTicket({
      command,
      cwd: input.cwd!,
      reason: asked,
      op,
      facts,
      shep: { terminal: process.env.HC_TERMINAL_ID ?? "", session },
    }));
  } catch (error) {
    return refused(`the guard could not write its ticket: ${(error as Error).message}`);
  }
  const worker = `guard-ask-${id}`;
  const bin = process.env.BERCAIL_BIN || "bercail";
  // hc runs it from the Herdr server, so only this env prefix reaches it.
  const env = [
    "BERCAIL_ROLE=shep",
    `XDG_STATE_HOME=${dirname(stateDir())}`,
    ...["BERCAIL_BIN", "ENTIRE_BIN"].flatMap((key) => (process.env[key] ? [`${key}=${process.env[key]}`] : [])),
  ];
  let why = `${worker} did not start within ${Math.round(wait / 1000)} s`;
  try {
    const args = ["run", "--bg", "--name", worker, "--cwd", guardAsks(), "--outlive-parent", "--no-notify", "--rm"];
    const started = await pi.exec("hc", [...args, "--", "env", ...env, bin, "guard", "ask", id], {
      timeout: wait,
      signal,
    });
    if (started.code !== 0)
      why = `hc could not start ${worker}: ${started.stderr.trim().split("\n")[0] || `exit ${started.code}`}`;
    else
      while (Date.now() - start < wait && !onDisk(join(guardAsks(), `${id}.state`)))
        await new Promise((done) => setTimeout(done, 100));
  } catch (error) {
    why = `hc could not start ${worker}: ${(error as Error).message}`;
  }
  // A worker that starts after this makes no card.
  let state: string;
  try {
    state = markStart(id, "void");
  } catch (error) {
    return refused(`${why}, and the guard could not void its ticket: ${(error as Error).message}`);
  }
  if (state !== "started") return refused(why);
  return {
    handed: true,
    reason: `Handed off, not run: the person answers this ${opWhat(facts)} on a Decisions card, and the worker ${worker} runs it only on their Allow, or, if nobody answers and the card says it defaults to Allow, at its deadline. Tell the person in one line that the card is up. Do not retry it, wait for it or run it another way; your turn goes on. Its outcome comes back as a guard event; report it then.${note}`,
  };
}

// What runs in place of Shep's command when it is one operation its repo lets Shep run
// with no card (withoutCard), pinned as a card's would be: the argv a card's worker
// would run (runOf), in its folder, never Shep's own words; and the warning it runs with.
// Missed, and it goes to a card that says why, when a call beside it in its message is
// not one the guard lets run (notBeside), or Shep's environment holds a git variable the
// pinning reads dropped (cleanEnv), so bash would read another repo or config. Undefined
// when it is no operation shep_may_run could name.
async function optedIn(
  command: string,
  input: GuardInput,
  notBeside: (cleanup?: string) => Promise<string | undefined>,
): Promise<{ command: string; why: string } | { missed: string } | undefined> {
  const op = guardOperation(command, input.cwd, input.home);
  if (typeof op === "string" || !mayRunOp(op)) return undefined;
  if (op.kind !== "cleanup") {
    const beside = await notBeside();
    return beside ? { missed: beside } : pinnedOptIn(op);
  }
  const run = await pinnedOptIn(op);
  if ("missed" in run) return run;
  const beside = await notBeside(run.command);
  return beside ? { missed: beside } : run;
}

// Check a single operation, including a sibling, without considering the rest of the message.
async function pinnedOptIn(op: GuardOp): Promise<{ command: string; why: string } | { missed: string }> {
  // Before any read.
  const differs = bashDiffers();
  if (differs) return { missed: differs };
  let facts: GuardFacts;
  try {
    facts = await pinOperation(op);
  } catch {
    // handOff pins it again, and says why if that fails too.
    return { missed: "the guard could not pin what it acts on" };
  }
  const verdict = await withoutCard(facts);
  if (!verdict.run) return { missed: verdict.why };
  const { argv, cwd } = runOf(facts);
  const program = executable(argv[0]);
  if (!program) return { missed: `the guard found no ${argv[0]} to run on Shep's PATH` };
  const run = pinnedCommand(program, argv.slice(1), cwd);
  return { command: run, why: `${verdict.why} It runs as: ${run}` };
}

// Why bash would not run a pinned argv as the guard read it: a PATH it would search
// differently, or a git variable in Shep's environment that the guard's reads drop
// (cleanEnv), so bash would read another repo or config. Undefined when it would.
function bashDiffers(): string | undefined {
  if (!absolutePath()) return "Shep's PATH has a folder that is not absolute";
  const git = Object.keys(process.env).find(
    (key) => gitPlace.test(key) || gitConfigVar.test(key) || key.startsWith("GIT_ALTERNATE"),
  );
  if (git) return `Shep's environment sets ${git}, which bash would read and the guard's reads drop`;
  return undefined;
}

// What bash runs for a pinned argv, in its folder, with env (NAME=value): the program by
// the real path the guard found it at (executable), since bash's own lookup could find another.
const pinnedCommand = (program: string, args: string[], cwd: string, env: string[] = []) => {
  const set = ["GIT_TERMINAL_PROMPT=0", ...env].map((word) => word.replace(/=(.*)$/s, (_, v) => `=${shellWord(v)}`));
  return `cd ${shellWord(cwd)} && ${set.join(" ")} ${argvText([program, ...args])}`;
};

// An operation shep_may_run could name, read from Shep's words: a cleanup, a delete or a
// sweep of landed CI refs, a trail job's merge, or an entire trail link of any shape (withoutCard says
// which shape it takes).
const mayRunOp = (op: GuardOp) =>
  op.kind === "cleanup" ||
  (op.kind === "push" && op.deletes !== undefined) ||
  (op.kind === "trail merge" && op.job !== undefined) ||
  (op.kind === "command" && sweepsLand(op.argv)) ||
  (op.kind === "command" && op.argv[1] === "trail" && op.argv[2] === "link" && basename(op.argv[0]) === "entire");

// Every PATH folder absolute: an empty or relative one is the current folder, which
// differs between the guard's reads and bash.
const absolutePath = () => {
  const dirs = (process.env.PATH ?? "").split(":");
  return dirs.every((dir) => dir && isAbsolute(dir)) ? dirs : undefined;
};

// A program as execFile finds it, by its real path: an absolute path as it is, a bare
// name in the first PATH folder that holds it. Undefined for a relative path, a PATH
// with a folder that is not absolute, or a program that is not there.
function executable(name: string): string | undefined {
  if (name.includes("/") && !isAbsolute(name)) return undefined;
  const dirs = name.includes("/") ? [dirname(name)] : absolutePath();
  for (const dir of dirs ?? []) {
    const path = join(dir, basename(name));
    try {
      if (statSync(path).isFile()) {
        accessSync(path, fsConstants.X_OK);
        return realpathSync(path);
      }
    } catch {}
  }
  return undefined;
}

// The operation in a few words, and what it acts on, for the card and the event.
export function opTarget(facts: GuardFacts): string {
  if (facts.kind === "command") return argvText(facts.argv);
  if (facts.kind === "cleanup") return "gone" in facts ? facts.path : facts.worktree;
  if (facts.kind === "trail merge") return facts.change;
  const refs = [...facts.refspecs.map((spec) => spec.split(":")[1]), ...(facts.deletes ?? []).map((d) => d.ref)];
  return `${urlText(facts.url)} ${refs.join(" ")}`;
}

// "push of <target>", or "command <its words>".
export const opWhat = (facts: GuardFacts) =>
  facts.kind === "command"
    ? `command ${opTarget(facts)}`
    : `${"deletes" in facts && facts.deletes ? "delete" : "lease" in facts && facts.lease ? "force-with-lease push" : facts.kind}${"gone" in facts ? " --gone" : ""} of ${opTarget(facts)}`;

// An unanswered guard card counts as an Allow at its deadline only when what it runs
// stays private or local (bercail-mdfb, docs/plans/guard-default-allow.md); anything
// else waits for the person. Read from the remote, never the words.

/** Whether a card nobody answered counts as an Allow at its deadline, and why. */
export type GuardDefault = { defaults: boolean; why: string };

const waits = (why: string): GuardDefault => ({ defaults: false, why });
const repoPart = /^[\w.-]+$/;

// A remote URL's repo: gh/<owner>/<repo> on github.com over ssh or https, or the
// forge/project/repo an entire:// URL names. Undefined for a path or another host.
function repoOfUrl(url: string): [string, string, string] | undefined {
  const gh =
    /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
      url,
    );
  if (gh) return ["gh", gh[1], gh[2]];
  const entire = /^entire:\/\/[\w.-]+(?::\d+)?\/(et|gh)\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url);
  return entire ? [entire[1], entire[2], entire[3]] : undefined;
}

// What the remote's own forge says of it: "the private ..." when it is private, else
// why it waits. A GitHub repo by gh on github.com; an Entire-native one by entire, asked
// with its clone URL, so the cluster that holds it answers. Only an exact PRIVATE, or
// private: true for the repo asked, is private; a failed read or another answer waits.
// What it says names the repo by its forge's ID and URL, so a repo replaced under the
// same name, or another cluster's, reads otherwise.
async function privateRepo(read: Read, url: string, dir: string): Promise<{ what: string } | { why: string }> {
  const repo = repoOfUrl(url);
  // A URL a card could not show may hold a credential: it is not named.
  if (!repo)
    return {
      why: `the guard cannot tell whether ${showableUrl.some((shape) => shape.test(url)) ? urlText(url) : "this origin"} is private`,
    };
  const [forge, owner, name] = repo;
  // Entire's mirror of a GitHub repo: GitHub's visibility says nothing of who reads Entire's copy.
  if (forge === "gh" && url.startsWith("entire://"))
    return { why: `${urlText(url)} mirrors a GitHub repo, so the guard cannot tell who sees it` };
  try {
    if (forge === "gh") {
      const shown = JSON.parse(
        await read("gh", ["repo", "view", `github.com/${owner}/${name}`, "--json", "visibility,id"], dir),
      );
      if (typeof shown?.id !== "string" || !shown.id) return { why: `gh named no repo ID for ${owner}/${name}` };
      if (shown.visibility === "PRIVATE") return { what: `the private GitHub repo ${owner}/${name} (${shown.id})` };
      return { why: `the GitHub repo ${owner}/${name} is ${String(shown.visibility ?? "unknown").toLowerCase()}` };
    }
    const shown = JSON.parse(await read(process.env.ENTIRE_BIN || "entire", ["repo", "view", url, "--json"], dir));
    // entire 0.13.7 names it et/<owner>/<name>; older ones put a slash before it.
    if (
      [`et/${owner}/${name}`, `/et/${owner}/${name}`].includes(shown?.repo) &&
      shown.private === true &&
      typeof shown.repoId === "string" &&
      shown.repoId
    )
      return { what: `the private Entire repo et/${owner}/${name} (${shown.repoId}, ${url})` };
    return {
      why: `the Entire repo et/${owner}/${name} is ${shown?.private === false ? "public" : "of unknown visibility"}`,
    };
  } catch (error) {
    return {
      why: `the guard could not read whether ${forge}/${owner}/${name} is private (${readFailure(error)})`,
    };
  }
}

// The checkout's origin: one URL that it fetches from and pushes to alike, a path by its
// real path. A split or doubled origin, whose repo the policy may not speak for, throws.
async function ownOrigin(read: Read, dir: string): Promise<string> {
  const urls = async (...flags: string[]) =>
    (await read("git", ["-C", dir, "remote", "get-url", ...flags, "--all", "origin"], dir)).split("\n").filter(Boolean);
  const [fetch, push] = [await urls(), await urls("--push")];
  if (fetch.length !== 1 || push.length !== 1 || fetch[0] !== push[0])
    fail("origin is not one URL it both fetches from and pushes to");
  return fetch[0].startsWith("/") && onDisk(fetch[0]) ? realpathSync(fetch[0]) : fetch[0];
}

// Where Entire's pre-push hook sends checkpoints (full agent transcripts) beside a push:
// nowhere, origin, or elsewhere (src/commands/doctor.ts reads the same settings).
function checkpointsGo(top: string): "nowhere" | "origin" | "elsewhere" {
  let settings: Record<string, any> = {};
  for (const file of ["settings.json", "settings.local.json"])
    try {
      const value = JSON.parse(readFileSync(join(top, ".entire", file), "utf8"));
      settings = {
        ...settings,
        ...value,
        strategy_options: { ...settings.strategy_options, ...value?.strategy_options },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return "elsewhere";
    }
  const options = settings.strategy_options ?? {};
  if (options.push_sessions === false) return "nowhere";
  return options.checkpoint_remote === undefined ? "origin" : "elsewhere";
}

// Whether a landed CI ref delete defaults: each ref as land names it, bercail-land/<branch>/
// <its commit>, on this checkout's own origin on GitHub, which holds no symbolic branch, or
// on this machine, read for one here. With Entire on, its pre-push hook pushes checkpoints
// beside the delete, so only where the trusted policy already lets a push to a branch run
// unasked. Its pinning, read again at the deadline and right before the run, holds each
// ref at a commit on the default branch, or one whose change it made again; the lease
// guards the refs, not that branch.
async function landDeleteDefault(
  facts: { dir: string; url: string; deletes: { ref: string; old: string }[] },
  read: Read,
): Promise<GuardDefault> {
  const { dir, url, deletes } = facts;
  if (deletes.some(({ ref }) => !ref.startsWith("refs/heads/bercail-land/")))
    return waits("only you can allow the delete of a branch that is not land's own");
  if (deletes.some(({ ref, old }) => !new RegExp(`^refs/heads/bercail-land/.+/${old}$`).test(ref)))
    return waits("a ref it deletes is not land's own bercail-land/<branch>/<its commit>");
  try {
    if ((await ownOrigin(read, dir)) !== url) return waits(`it deletes on ${urlText(url)}, not this repo's origin`);
    const gh = repoOfUrl(url);
    const where = url.startsWith("/")
      ? `the repo ${url} on this machine`
      : gh?.[0] === "gh" && !url.startsWith("entire://")
        ? `the GitHub repo ${gh[1]}/${gh[2]}`
        : undefined;
    if (!where) return waits(`it deletes on ${urlText(url)}, which is neither GitHub nor on this machine`);
    if (url.startsWith("/")) {
      const listed = ["for-each-ref", "--format=%(symref)", ...deletes.map((d) => d.ref)];
      if ((await read("git", ["--git-dir", url, ...listed], dir)).trim())
        return waits(`a ref it deletes is a symbolic ref on ${urlText(url)}, so deleting it would delete its target`);
    }
    const policy = await policyOf(read, dir);
    if (policy.entire && policy.push !== "branch" && policy.push !== "main")
      return waits(
        "Entire's pre-push hook pushes checkpoints beside it, and the repo's trusted policy asks before a push",
      );
    return {
      defaults: true,
      why: `each ref it deletes is land's own, at a commit on the default branch of ${where}, or one whose change it made again, at the last check`,
    };
  } catch (error) {
    return waits(`the guard could not read what it acts on (${(error as Error).message})`);
  }
}

// entire trail link <P> --no-auto-merge --branch B [--base B] [--json], flags in any order: a link of the branch it names, in
// the checkout's origin's project. Any other flag (a create, a status, another repo), or
// none naming the branch (the checkout's current one, which can move), waits. A retry
// also takes the --idempotency-key <uuid> Entire prints when a link fails, for the same
// fields; only shep_may_run reads it so (bercail-ymcc).
function plainLink(argv: string[], retry = false): boolean {
  // The entire it runs is the one the guard reads with: no path, no other ENTIRE_BIN.
  return (
    argv[0] === "entire" && (process.env.ENTIRE_BIN ?? "entire") === "entire" && linkedBranch(argv, retry) !== undefined
  );
}

const retryKey = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The branch a plain link (above) names, whatever runs it; undefined for any other shape.
function linkedBranch(words: string[], retry = false): string | undefined {
  const [, trail, link, number, ...flags] = words;
  if (trail !== "trail" || link !== "link" || !/^[1-9]\d{0,8}$/.test(number ?? "")) return undefined;
  const values = new Map<string, string>();
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i];
    if (values.has(flag)) return undefined;
    values.set(flag, "");
    if (flag === "--json" || flag === "--no-auto-merge") continue;
    const value = ["--branch", "--base"].includes(flag)
      ? /^[\w./-]+$/
      : retry && flag === "--idempotency-key"
        ? retryKey
        : undefined;
    if (!value?.test(flags[i + 1] ?? "") || flags[i + 1].startsWith("-")) return undefined;
    values.set(flag, flags[++i]);
  }
  return values.has("--no-auto-merge") ? values.get("--branch") : undefined;
}

// What a repo's trusted policy and Entire settings say, as bercail policy show reads them.
async function policyOf(
  read: Read,
  dir: string,
): Promise<{ mergeReversible: boolean; entire: boolean; push: string; shepMayRun: string[] }> {
  const shown = JSON.parse(await read(process.env.BERCAIL_BIN || "bercail", ["policy", "show", "--json", dir], dir));
  const list = shown?.policy?.shep_may_run;
  return {
    mergeReversible: shown?.policy?.merge_reversible === true,
    entire: shown?.entire === true,
    push: typeof shown?.policy?.push === "string" ? shown.policy.push : "ask",
    shepMayRun: Array.isArray(list) ? list.filter((item: unknown) => typeof item === "string") : [],
  };
}

// The repo an operation acts on, read private or local, in words that name it by its
// forge's ID and URL; or why not. A cleanup is local and publishes nothing, so no origin
// is read for it (bercail-n664q). A push goes to the checkout's own origin, with
// Entire's checkpoints nowhere else. A trail's change, or
// the trail a link names, is in the checkout's own Entire-native repo, whose project is
// the trail's audience. It throws on a read that fails.
async function privateTarget(
  facts: GuardFacts,
  read: Read,
  dir: string,
  entire: boolean,
): Promise<{ what: string } | { why: string }> {
  if (facts.kind === "cleanup")
    return { what: `${"gone" in facts ? "a cleanup --gone" : "a cleanup"} is local and publishes nothing` };
  if (facts.kind === "push") {
    // The policy read speaks for this repo's own remote, and Entire's hook pushes beside it.
    if ((await ownOrigin(read, dir)) !== facts.url)
      return { why: `it pushes to ${urlText(facts.url)}, not this repo's origin` };
    if (entire && checkpointsGo(dir) === "elsewhere")
      return { why: "Entire's pre-push hook would push checkpoints to another remote too" };
    if (facts.url.startsWith("/")) return { what: `it pushes to the repo ${facts.url} on this machine` };
    const seen = await privateRepo(read, facts.url, dir);
    return "what" in seen ? { what: `it pushes to ${seen.what}` } : seen;
  }
  const origin = await ownOrigin(read, dir);
  const repo = repoOfUrl(origin);
  if (repo?.[0] !== "et" || !origin.startsWith("entire://"))
    return { why: "its trail is not in an Entire-native repo, so the guard cannot tell who sees it" };
  if (facts.kind === "trail merge") {
    const shown = JSON.parse(
      await read(process.env.ENTIRE_BIN || "entire", ["trail", "show", facts.change, "--json"], dir),
    );
    const ref = shown?.project?.reference;
    if (
      shown?.id !== facts.trailId ||
      !repoPart.test(ref?.forge ?? "") ||
      !repoPart.test(ref?.project ?? "") ||
      `${ref.forge}/${ref.project}/${facts.change.split("/")[0]}` !== repo.join("/")
    )
      return { why: `${facts.change} is not a change in this checkout's own repo, whose policy is the one read` };
  }
  const seen = await privateRepo(read, origin, dir);
  const what = facts.kind === "trail merge" ? `it merges ${facts.change}` : "it links a branch";
  return "what" in seen ? { what: `${what} in ${seen.what}` } : seen;
}

// Why a plain link waits for the person: its trail already has an open change of this
// repo on another branch. Entire keeps a change on its trail (unlink answers 409), so a
// second branch for the same job leaves the first open (bercail-m02e). It throws on a
// read that fails or a trail it cannot read.
async function secondChange(facts: GuardFacts, read: Read, dir: string): Promise<string | undefined> {
  const branch = facts.kind === "command" ? linkedBranch(facts.argv, true) : undefined;
  if (facts.kind !== "command" || branch === undefined) return undefined;
  const repo = repoOfUrl(await ownOrigin(read, dir))?.join("/");
  const shown = JSON.parse(
    await read(process.env.ENTIRE_BIN || "entire", ["trail", "show", facts.argv[3], "--json"], dir),
  );
  const ref = shown?.project?.reference;
  // A trail in planning has no changes field.
  const changes = shown?.changes ?? [];
  if (!Array.isArray(changes) || !repoPart.test(ref?.forge ?? "") || !repoPart.test(ref?.project ?? ""))
    throw new Error(`entire trail show ${facts.argv[3]} printed no project and changes`);
  const open = changes.filter(
    (c) =>
      `${ref.forge}/${ref.project}/${c?.repository}` === repo &&
      c?.branch !== branch &&
      c?.status !== "merged" &&
      c?.status !== "closed",
  );
  if (!open.length) return undefined;
  const names = open.map((c) => `${c.repository}/${c.number} on ${c.branch}`).join(", ");
  return `trail ${facts.argv[3]} already has ${names} open in this repo: linking ${branch} opens another change, and Entire never unlinks the old one. Push the job's work to that change's branch instead (merge the trunk in, or a restack's lease push)`;
}

// The folder the card binds to; for a gone checkout, its handoff's repo.
export const factsDir = (facts: GuardFacts) =>
  facts.kind === "trail merge"
    ? facts.checkout
    : facts.kind === "cleanup"
      ? "gone" in facts
        ? facts.repo
        : facts.worktree
      : facts.dir;

// Whether a card for these pinned facts defaults to Allow at its deadline. A cleanup is
// local; a landed CI ref delete, as landDeleteDefault reads it. A push, a trail merge or
// a trail link defaults only in a repo whose trusted
// policy says merge_reversible = true, and only while its target reads private
// (privateTarget). Each call reads afresh; it never throws, and anything it cannot read
// waits. The why names the repo, so a card defaults only while it reads the same.
export async function guardDefault(facts: GuardFacts, read: Read = readOut): Promise<GuardDefault> {
  if (facts.kind === "cleanup" && "gone" in facts)
    return {
      defaults: true,
      why: "a cleanup --gone is local: it only records that the gone checkout is retired, and removes an empty folder left there",
    };
  if (facts.kind === "cleanup")
    return { defaults: true, why: "a cleanup is local: its branch can go only once its work is on the trunk" };
  if (facts.kind === "command" && "trust" in facts)
    return waits("trusting a repo's policy file is the person's call, and only their Allow makes it");
  if (facts.kind === "command" && "tag" in facts)
    return waits("a release tag is the person's call, and only their Allow makes it");
  if (facts.kind === "command" && !plainLink(facts.argv))
    return waits("the guard does not class this command as private or local");
  if (facts.kind === "push" && facts.lease)
    return waits("a force-with-lease push replaces the branch's history on the remote");
  if (facts.kind === "push" && facts.deletes) return landDeleteDefault({ ...facts, deletes: facts.deletes }, read);
  const held = cardWhy(facts);
  if (held) return waits(held);
  const dir = factsDir(facts);
  try {
    const policy = await policyOf(read, dir);
    if (!policy.mergeReversible) return waits("the repo's trusted policy does not say merge_reversible = true");
    const seen = await privateTarget(facts, read, dir, policy.entire);
    if (!("what" in seen)) return waits(seen.why);
    const second = await secondChange(facts, read, dir);
    return second ? waits(second) : { defaults: true, why: seen.what };
  } catch (error) {
    return waits(`the guard could not read what it acts on (${(error as Error).message})`);
  }
}

// Why a trail merge is the person's to answer on a card: it takes more than the change it
// names, or may, or it changes the policy file their Allow trusts. A ticket pinned before
// stacks were read has none, and counts as unread.
function cardWhy(facts: GuardFacts): string | undefined {
  if (facts.kind !== "trail merge") return undefined;
  if (facts.policyTrust)
    return `${facts.change} changes the repo's .bercail/policy.toml, and only the person's Allow trusts it`;
  if (!facts.stack)
    return `the stack of ${facts.change} could not be read (entire trail stack), and Entire merges any trails beneath it too`;
  if (facts.stack.beneath.length)
    return `Entire merges ${facts.change} with the trails beneath it in its stack (${facts.stack.beneath.join(", ")})`;
  return undefined;
}

// The operation's name in shep_may_run: a cleanup, a delete of one landed CI ref or a sweep
// of them, a trail job's merge, or a trail link.
function mayRunName(facts: GuardFacts): string | undefined {
  if (facts.kind === "cleanup") return facts.kind;
  // The one ref a ready land event prints: a delete of several is not atomic, and goes to a
  // card, as does a leftover branch's.
  if (facts.kind === "push" && facts.deletes?.length === 1 && landRef.test(facts.deletes[0].ref))
    return "land ref delete";
  if (facts.kind === "command" && "sweep" in facts) return "land ref delete";
  // A trail job's merge (bercail job merge), which checks the job and closes it: not a bare entire trail merge.
  if (facts.kind === "trail merge" && facts.job) return facts.kind;
  if (facts.kind === "command" && plainLink(facts.argv, true)) return "trail link";
}

// Whether Shep runs these pinned facts with no card: the repo's trusted policy lists the
// operation in shep_may_run (Simon's opt-in, bercail-mdfb), and its target reads private;
// or, for a cleanup, is local; or, for a landed CI ref, is one whose card would default
// (landDeleteDefault), in a public repo too: the trunk there holds its commit (bercail-0zm3p).
// The warning it runs with, or why it goes to a card. It never throws.
export async function withoutCard(facts: GuardFacts, read: Read = readOut): Promise<{ run: boolean; why: string }> {
  const name = mayRunName(facts);
  if (!name && facts.kind === "command" && facts.argv[1] === "trail" && facts.argv[2] === "link")
    return {
      run: false,
      why: "its trail link is only entire trail link <n> --no-auto-merge --branch <branch> [--base <branch>] [--idempotency-key <uuid>] [--json], run as entire with no ENTIRE_BIN",
    };
  if (!name) return { run: false, why: "shep_may_run names no such operation" };
  const held = cardWhy(facts);
  if (held) return { run: false, why: held };
  const at = factsDir(facts);
  try {
    const dir = facts.kind === "cleanup" ? await cleanupMain(read, at) : at;
    const policy = await policyOf(read, dir);
    if (!policy.shepMayRun.includes(name))
      return { run: false, why: `the trusted policy that ${dir} reads does not list "${name}" in shep_may_run` };
    const allowed = (what: string) => ({
      run: true,
      why: `Allowed with no guard card: the repo's trusted policy lists "${name}" in shep_may_run, and ${what}. Say in your report what it did.`,
    });
    if (facts.kind === "push" && facts.deletes) {
      const land = await landDeleteDefault({ ...facts, deletes: facts.deletes }, read);
      return land.defaults ? allowed(land.why) : { run: false, why: land.why };
    }
    if (facts.kind === "command" && "sweep" in facts)
      return allowed(`the sweep deletes on ${facts.sweep} only refs whose own delete that entry covers`);
    const seen = await privateTarget(facts, read, dir, policy.entire);
    if (!("what" in seen)) return { run: false, why: seen.why };
    const second = await secondChange(facts, read, dir);
    if (second) return { run: false, why: second };
    return allowed(seen.what);
  } catch (error) {
    return { run: false, why: `the guard could not read what it acts on (${readFailure(error)})` };
  }
}

/** A desk's guard prompt while it waits, which bercail desk prompt shows and desk answer answers. */
export type DeskPrompt = {
  v: 1;
  id: string;
  address: string;
  pid: number;
  session: string;
  cwd: string;
  tool: string;
  command: string;
  reason: string;
  // What the command may do, as the guard read it: "unknown" when it cannot read it.
  may: Reach[];
  at: string;
};
export type DeskAnswer = { id: string; answer: "yes" | "no"; reason: string };

// desk-prompts/<address>.json: the prompt; .answer.json: bercail desk answer's, with its
// writer's nonce; .done-<nonce>.json: the guard's receipt for that writer's answer.
export const deskPrompts = () => join(stateDir(), "desk-prompts");
const answerPoll = () => Number(process.env.BERCAIL_DESK_ANSWER_POLL_MS) || 500;

function writeWhole(path: string, text: string): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${text}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

// The answer file, taken once: renamed before it is read, so no reader finds it twice.
// undefined: none; null: one that does not parse.
function takeAnswer(base: string): unknown {
  const taken = `${base}.answer.taken-${process.pid}`;
  try {
    renameSync(`${base}.answer.json`, taken);
  } catch {
    return undefined;
  }
  try {
    return JSON.parse(readFileSync(taken, "utf8"));
  } catch {
    return null;
  } finally {
    rmSync(taken, { force: true });
  }
}

function answerFor(got: unknown, id: string): DeskAnswer | string {
  const a = got as Partial<DeskAnswer> | null;
  if (!a || typeof a !== "object" || a.id !== id) return "it answers another prompt";
  if ((a.answer !== "yes" && a.answer !== "no") || typeof a.reason !== "string") return "it is not yes or no";
  if (a.answer === "no" && !a.reason.trim()) return "a no gives its reason";
  return { id, answer: a.answer, reason: a.reason };
}

// The person's confirm, raced with an answer from outside the desk (bercail desk answer).
// The first settles it. The confirm resolving clears the poll in the same run of microtasks,
// before its next tick; an answer taken first gets its receipt, then closes the confirm.
// With nowhere to publish the prompt, the person alone answers.
export async function confirmOrAnswer(
  confirm: (title: string, message: string, opts?: { signal?: AbortSignal }) => Promise<boolean>,
  title: string,
  prompt: DeskPrompt,
): Promise<{ yes: boolean; answer?: DeskAnswer }> {
  const base = join(deskPrompts(), prompt.address);
  try {
    mkdirSync(deskPrompts(), { recursive: true, mode: 0o700 });
    writeWhole(`${base}.json`, JSON.stringify(prompt));
  } catch {
    return { yes: await confirm(title, prompt.reason) };
  }
  const controller = new AbortController();
  let answer: DeskAnswer | undefined;
  const poll = setInterval(() => {
    if (answer) return;
    const got = takeAnswer(base);
    if (got === undefined) return;
    const { id = null, nonce } = (got ?? {}) as { id?: unknown; nonce?: unknown };
    // No nonce, no receipt its writer can find: it is dropped, and nothing is answered.
    if (typeof nonce !== "string" || !/^[0-9a-f]{32}$/.test(nonce)) return;
    const read = answerFor(got, prompt.id);
    const at = new Date().toISOString();
    try {
      writeWhole(
        `${base}.done-${nonce}.json`,
        JSON.stringify(
          typeof read === "string"
            ? { id, nonce, status: "refused", why: read, at }
            : { id, nonce, status: "taken", answer: read.answer, at },
        ),
      );
    } catch {
      // Its writer could not learn what came of it: act on nothing.
      return;
    }
    if (typeof read === "string") return;
    answer = read;
    controller.abort();
  }, answerPoll());
  try {
    const yes = await confirm(title, prompt.reason, { signal: controller.signal });
    return answer ? { yes: answer.answer === "yes", answer } : { yes };
  } finally {
    clearInterval(poll);
    try {
      if (JSON.parse(readFileSync(`${base}.json`, "utf8")).id === prompt.id) rmSync(`${base}.json`, { force: true });
    } catch {}
  }
}

// What a desk's lead publishes while it asks: only a desk (role "" in a named terminal) has
// a prompt bercail desk answer can reach.
function deskPromptOf(
  role: string,
  ctx: { cwd: string; sessionManager?: { getSessionId?: () => string } },
  tool: string,
  command: string,
  reason: string,
  may: Reach[],
): DeskPrompt | undefined {
  const address = process.env.HC_TERMINAL_ID ?? "";
  if (role !== "" || !deskAddress.test(address)) return undefined;
  return {
    v: 1,
    id: randomUUID(),
    address,
    pid: process.pid,
    session: ctx.sessionManager?.getSessionId?.() ?? "",
    cwd: ctx.cwd,
    tool,
    // Whole, so a card for its Yes shows all of what runs; desk answer cuts what it logs.
    command: redactUrls(command),
    reason: redactUrls(reason),
    may,
    at: new Date().toISOString(),
  };
}

/** A desk's job, for its prompt: the stage its handoff record names, and the message of
 *  each request Shep dispatched to it on that issue, oldest first. */
export type DeskJob = { stage: string; requests: string[] };

const reachText: Record<Reach, string> = {
  publish: "publish (send work or changes past this machine)",
  spend: "spend the person's model tokens",
  setup: "change this machine's setup",
  delete: "end or delete work on this machine",
  unknown: "do what the guard cannot read: write, spend or publish",
};

const reachVerb: Record<Exclude<Reach, "unknown">, string> = {
  publish: "publish",
  spend: "spend tokens",
  setup: "change setup",
  delete: "delete work",
};

// Words in a request that rule some reach out: a plan-only job does none of it, a no-push
// or stage-only one publishes nothing. Only the words matched are quoted on the prompt:
// the follow-up files are not the guard's, so the rest of a sentence could be anyone's.
const jobLimits: [RegExp, Reach[]][] = [
  [/\b(plan|planning|research|investigation) only\b|\bchange nothing\b/i, ["publish", "spend", "setup", "delete"]],
  [
    /\bno (push|commit)\b|\b(do not|don't|never) (push|commit)\b|\bwithout pushing\b|\b(stage|local|locally) only\b/i,
    ["publish"],
  ],
];

// The prompt a desk's guard shows, and the card Shep's Yes raises shows: the question, what
// the command may do, the desk's job, and "Past the job" where the job rules that out
// (bercail-2zui). A bstack desk stages only: commit, push and release wait for an ask.
export function deskQuestion(reason: string, may: Reach[] | undefined, job: DeskJob | undefined): string {
  const parts = [reason];
  if (may?.length) parts.push(`It may ${may.map((reach) => reachText[reach]).join(", and ")}.`);
  if (!job) return parts.join(" ");
  const bstack = job.stage === "bstack";
  const limits: { says: string; rules: Reach[] }[] = bstack
    ? [{ says: "a bstack desk stages only", rules: ["publish"] }]
    : [];
  for (const message of job.requests)
    for (const [words, rules] of jobLimits) {
      const matched = words.exec(message)?.[0];
      const says = `its request says "${matched}"`;
      if (matched && !limits.some((limit) => limit.says === says)) limits.push({ says, rules });
    }
  const stage = bstack ? "a bstack desk, which stages only" : `stage ${job.stage || "unknown"}`;
  parts.push(`The desk's job: ${[stage, ...limits.slice(bstack ? 1 : 0).map((limit) => limit.says)].join("; ")}.`);
  // The latest words that rule it out: a request's, over the stage's.
  for (const reach of may ?? []) {
    const limit = limits.findLast((each) => reach === "unknown" || each.rules.includes(reach));
    if (limit)
      parts.push(
        reach === "unknown"
          ? `It may be past the job: the guard cannot read what it does, and ${limit.says}.`
          : `Past the job: it may ${reachVerb[reach]}, and ${limit.says}.`,
      );
  }
  return parts.join(" ");
}

// The job of the desk at ADDRESS working in CWD: its last handoff record there, and the
// requests delivered to it on that record's issue. undefined: no record.
function deskJobAt(address: string, cwd: string): DeskJob | undefined {
  let record: { stage?: unknown; issue?: unknown } | undefined;
  try {
    const lines = readFileSync(join(stateDir(), "handoffs.jsonl"), "utf8").split("\n");
    for (let i = lines.length - 1; i >= 0 && !record; i--) {
      try {
        const line = JSON.parse(lines[i]);
        if (line?.desk === address && line?.path === cwd) record = line;
      } catch {}
    }
  } catch {}
  if (typeof record?.issue !== "string") return undefined;
  const requests: string[] = [];
  const dir = join(stateDir(), "desk-follow-ups", address);
  let files: string[] = [];
  try {
    files = readdirSync(dir)
      .filter((file) => file.endsWith(".json"))
      .sort();
  } catch {}
  for (const file of files) {
    try {
      const got = JSON.parse(readFileSync(join(dir, file), "utf8"));
      const message = got?.request?.message;
      if (got?.delivery === "submitted" && got.issue === record.issue && typeof message === "string")
        requests.push(message);
    } catch {}
  }
  return { stage: typeof record.stage === "string" ? record.stage : "", requests };
}

const answeredYes =
  "This prompt was answered Yes from outside the desk (bercail desk answer), on the person's Allow on a Decisions card or from their terminal. Say so in your report.";

const policySection = "bercail_git_policy";

type ToolCall = { id: string; name: string; arguments: Record<string, unknown> };

const toolCallsOf = (message: { content?: unknown } | undefined): ToolCall[] =>
  Array.isArray(message?.content)
    ? message.content.filter((part: { type?: string; id?: unknown }) => part?.type === "toolCall")
    : [];

// Why a tool call is not alone in its assistant message, or undefined when it is: not a
// call another tool made, and no GIT_DIR of Shep's own, which bash would inherit and the
// guard's reads drop, nor GIT_CONFIG, which only git config reads, so what the guard reads
// is what runs. Its message's calls are kept at message_end, which Pi awaits before it
// checks any of them; a call it checks without one goes to a card. siblings: the other
// calls of its message, when they are all that keeps it from being alone.
function whyNotAlone(
  event: { toolCallId: string; parentToolCallId?: string },
  messages: Map<string, ToolCall[]>,
): { why: string | undefined; siblings: ToolCall[] } {
  const calls = messages.get(event.toolCallId);
  messages.delete(event.toolCallId);
  const not = (why: string) => ({ why, siblings: [] });
  if (event.parentToolCallId) return not("another tool made the call");
  const git = Object.keys(process.env).find((key) => gitPlace.test(key) || key === "GIT_CONFIG");
  if (git) return not(`Shep's environment sets ${git}, which bash would read and the guard's reads drop`);
  if (calls === undefined) return not("the guard saw no end of the message that holds this tool call");
  const siblings = calls.filter((call) => call.id !== event.toolCallId);
  return {
    why: siblings.length
      ? `it was one of ${calls.length} tool calls in its message, which Pi runs together; send it alone`
      : undefined,
    siblings,
  };
}

// The guard file's sha256, or "" when it cannot be read.
function fileHash(file: string): string {
  try {
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  } catch {
    return "";
  }
}

// Set by the reload this guard asks for, read by the guard the reload loads: one process.
// True: the turn ended on its own, so the agent goes on; false: the person stopped it.
const reloadedKey = Symbol.for("bercail.guard.reloaded");
// Set by each guard once it has registered its handlers.
const registeredKey = Symbol.for("bercail.guard.registered");

// Why the guard in FILE does not load and register its tool_call handler, or undefined
// when it does. Under a name of its own beside it, since a loader caches a module by
// its path, and against a stand-in for Pi, in this process.
async function whyNotLoads(file: string): Promise<string | undefined> {
  const probe = join(dirname(file), `.guard-probe-${process.pid}-${randomUUID()}.ts`);
  try {
    writeFileSync(probe, readFileSync(file));
    const next = (await import(pathToFileURL(probe).href)) as { default?: unknown };
    if (typeof next.default !== "function") return "it exports no extension";
    const events = new Set<string>();
    next.default(new Proxy({}, { get: (_, key) => (key === "on" ? (name: string) => events.add(name) : () => {}) }));
    return events.has("tool_call") ? undefined : "it registers no tool_call handler";
  } catch (error) {
    return String(error);
  } finally {
    rmSync(probe, { force: true });
  }
}

type SearchConfig = { ref?: string; file?: string; problem?: string };

// Search providers read process.env.EXA_API_KEY directly. Keep the key out of the OS
// environment and enumeration: neither shell tools nor environment dumps get it.
async function searchKey(pi: ExtensionAPI, shim: string, { ref, file, problem }: SearchConfig) {
  if (!ref?.startsWith("op://")) return;
  delete process.env.EXA_API_KEY;
  const role = process.env.BERCAIL_ROLE ?? "";
  if (problem || !webRoles.has(role) || !pi.getActiveTools().includes("web_search")) return;
  // Only this read gets the agents account. Never retry it against the app.
  const env = { ...process.env };
  useDeskSecret(undefined, role, env, shim);
  if (file) env.BERCAIL_OP_SERVICE_ACCOUNT = file;
  const op = file ? join(shim, "op") : "op";
  const read = await promisify(execFile)(op, ["read", ref], { env, timeout: 10000 }).catch(() => undefined);
  const key = read?.stdout.trim();
  if (!key) return; // doctor reports an unavailable key; Exa still has free search.
  process.env = new Proxy(process.env, {
    get: (target, name) => (name === "EXA_API_KEY" ? key : Reflect.get(target, name)),
    // Node rejects the partial property descriptor a proxy would otherwise pass on assignment.
    set: (target, name, value) => Reflect.set(target, name, value),
  });
}

export default function (pi: ExtensionAPI) {
  // Pi holds the guard it loaded at start; bercail update replaces the file, not that
  // code. A guard whose file changed refuses every call and reloads Pi once it is idle.
  const self = fileURLToPath(import.meta.url);
  const loaded = fileHash(self);
  let reload = false;
  let resume = false;
  // The hash of a guard file that does not load: this guard stays, refusing, until it changes.
  let broken = "";
  pi.registerCommand("bercail-guard-reload", {
    description: "Reload Pi's extensions: bercail's guard changed on disk",
    handler: async (_args, ctx) => {
      // A reload drops this guard before it loads the next, and a desk's follow-ups
      // still start turns: so the next must load here first.
      const now = fileHash(self);
      const why = await whyNotLoads(self);
      if (why) {
        broken = now;
        ctx.ui.notify(`${guardBroken} ${why}`, "error");
        return;
      }
      const globals = globalThis as Record<symbol, unknown>;
      globals[reloadedKey] = resume;
      delete globals[registeredKey];
      await ctx.reload();
      // Pi did not load the guard that loaded here: it exits rather than run without one.
      if (globals[registeredKey]) return;
      process.once("exit", () => console.error(guardLost));
      process.kill(process.pid, "SIGTERM");
    },
  });
  // Messages sent here run once every settled handler is done, with the agent idle.
  pi.on("agent_settled", (event) => {
    if (!reload) return;
    reload = false;
    resume = (event as { aborted?: boolean }).aborted !== true;
    pi.sendUserMessage("/bercail-guard-reload", { expandPromptTemplates: true });
  });

  const home = process.env.HOME;
  const config =
    process.env.BERCAIL_CONFIG ||
    join(process.env.XDG_CONFIG_HOME || join(home ?? "", ".config"), "bercail/config.toml");
  const protectedFiles = [
    // The one bercail config set writes, wherever BERCAIL_CONFIG or XDG_CONFIG_HOME point.
    join(home ?? "", ".config/bercail/config.toml"),
    join(stateDir(), "policy-trust.json"),
    join(stateDir(), "web/key-stopped"),
    // The handoff records and the retired checkouts: a desk pushes the branch its own
    // names without asking, and a lease push card pins on both.
    join(stateDir(), "handoffs.jsonl"),
    join(stateDir(), "retired.jsonl"),
    // Shep's question ledger: an answered question in it is the person's pick.
    join(stateDir(), "shep/questions.json"),
    join(stateDir(), "shep/questions.lock"),
    config,
  ];
  // Shep's state: its ledger, inbox and sessions; and the guard's tickets for Shep's asks.
  // And a desk's guard prompts and their answers.
  const protectedDirs = [join(stateDir(), "shep"), guardAsks(), deskPrompts()];
  // Not one of the guard's: a target decides where Shep writes, not what runs.
  const todoFiles = [join(dirname(config), "todo.json")];

  const shim = resolve(dirname(fileURLToPath(import.meta.url)), "../op-shim");
  // The policy of the folder the agent started in, once a lookup works. No abort
  // signal, and a failed lookup is not kept: either would leave the session
  // without its checkout's root or its desk-secret rules.
  let startLookup: { cwd: string; json: PolicyJson } | undefined;
  const startJson = async (cwd: string) => {
    if (startLookup?.cwd === cwd) return startLookup.json;
    const json = await policyJson(pi, cwd, undefined);
    if (json) startLookup = { cwd, json };
    return json;
  };

  // A PR head's .pi/ extensions never load, whatever trust.json says of the parent.
  pi.on("project_trust", async (event) => ({ trusted: isReviewWorktree(event.cwd) ? "no" : "undecided" }));

  // Discovery follows all providers' session_start handlers, even on a session switch.
  let startup = false;
  let searchFiles: string[] | undefined = [];
  pi.on("resources_discover", async (event) => {
    // A failed lookup must not look like a successful lookup with no account.
    searchFiles = undefined;
    try {
      const setting = await pi.exec(process.env.BERCAIL_BIN || "bercail", ["config", "search"], { timeout: 10000 });
      if (setting.code !== 0) return;
      const search = JSON.parse(setting.stdout) as SearchConfig;
      const file = search.file;
      searchFiles = file ? [...new Set([resolve(file), canonical(file)])] : [];
      // A reload needs the file rules too, but must not ask for the key again.
      if (startup) await searchKey(pi, shim, search);
    } finally {
      // Last, whatever the lookup did: the turn this starts takes the tools and prompt sections
      // registered by now, and a prompt that differs makes the provider cache the session again.
      const globals = globalThis as Record<symbol, unknown>;
      if (event.reason === "reload" && reloadedKey in globals) {
        const triggerTurn = globals[reloadedKey] === true;
        delete globals[reloadedKey];
        pi.sendMessage({ customType: "bercail-guard", display: true, content: guardReloaded }, { triggerTurn });
      }
    }
  });

  // Before the first command: Pi's bash tool runs with this process's environment.
  pi.on("session_start", async (event, ctx) => {
    startup = event.reason === "startup";
    const note = useDeskSecret(await startJson(ctx.cwd), process.env.BERCAIL_ROLE ?? "", process.env, shim);
    if (!note) return;
    if (ctx.hasUI) ctx.ui.notify(note, "warning");
    else console.error(note);
  });

  // Each run starts with the policy of the repo this agent works in, and without codemode,
  // whatever defaultTools or --tools turned on, so the model is not offered a tool it refuses.
  // It turns the tool off as well as taking it out of this run's tools: Pi 1.9.0's codemode
  // handler, which runs after this one, writes its prompt section while the tool is active.
  pi.on("before_agent_start", async (event, ctx) => {
    const tools = event.systemPromptOptions?.selectedTools;
    if (tools?.includes("codemode")) tools.splice(tools.indexOf("codemode"), 1);
    const active = pi.getActiveTools();
    if (active.includes("codemode")) pi.setActiveTools(active.filter((tool) => tool !== "codemode"));
    const sections = event.systemPromptOptions?.sections;
    if (!sections) return;
    const json = await policyJson(pi, ctx.cwd, ctx.signal);
    if (json?.prompt) sections[policySection] = json.prompt;
    else delete sections[policySection];
  });

  // entire agent-help's read-only lists, read once a session; warnings by tool call.
  const entireHelp: Record<string, string[]> = {};
  const warned = new Map<string, string[]>();
  // The answer each push it let through spent: once it ran, the policy file that card pinned.
  const pushed = new Map<string, string>();
  // The tool calls the last assistant message held, by call ID: Pi checks every call of a
  // message before it runs any, then runs them together.
  const messages = new Map<string, ToolCall[]>();
  // The first git step that changes HEAD, the index or refs a call of a message ran with: no
  // later call of that message may run another beside it.
  const gitStepOf = new WeakMap<ToolCall[], string>();
  pi.on("message_end", async (event) => {
    const { message } = event as { message: { role?: string; content?: unknown } };
    if (message.role !== "assistant") return;
    messages.clear();
    const calls = toolCallsOf(message);
    for (const call of calls) messages.set(call.id, calls);
  });

  pi.on("tool_call", async (event, ctx) => {
    const input = event.input as { command?: string; path?: string };
    const now = fileHash(self);
    if (!loaded || now !== loaded) {
      // A guard file that is gone or unreadable would reload into no guard at all.
      reload = loaded !== "" && now !== "" && now !== broken && ctx.hasUI;
      const reason =
        !loaded || !now ? guardGone : now === broken ? guardBroken : reload ? staleGuard : staleGuardHeadless;
      logWarning(event.toolName, String(input.command ?? input.path ?? ""), "refusal", [reason], {
        role: process.env.BERCAIL_ROLE ?? "",
        hasUI: ctx.hasUI,
        cwd: ctx.cwd,
      });
      return { block: true, reason };
    }
    if (!searchFiles) {
      return {
        block: true,
        reason:
          "Cannot check the agents token path. Run bercail config search in a terminal, fix the error and /reload.",
      };
    }
    const command = event.toolName === "bash" ? String(input.command ?? "") : undefined;
    // Read before whyNotAlone drops the message, whatever reason it gives.
    const message = messages.get(event.toolCallId);
    const beside = (message?.length ?? 0) > 1;
    const { why: notAlone, siblings } = whyNotAlone(event, messages);
    const json = await startJson(ctx.cwd);
    const desk = process.env.HC_TERMINAL_ID;
    const role = process.env.BERCAIL_ROLE ?? "";
    // Only for a command that could take the own-branch push: no remote read for any other.
    const candidate =
      role === "" && desk && notAlone === undefined && command ? deskPushCandidate(command, ctx.cwd) : undefined;
    const requested = candidate?.global.length ? candidate.args[1] : undefined;
    const deskBranch = desk && candidate ? await deskBranchAt(pi, desk, ctx.cwd, ctx.signal, requested) : undefined;
    const scratch =
      notAlone === undefined && command && !noChange(role)
        ? await scratchAt(pi, command, ctx.cwd, ctx.signal)
        : undefined;
    let guardInput: GuardInput = {
      role,
      selfTerminal: desk,
      hasUI: ctx.hasUI,
      cwd: ctx.cwd,
      home,
      protectedFiles,
      protectedDirs,
      todoFiles,
      ...(event.toolName === "bash" ? graphiteInput() : { toolArgs: event.input }),
      deskSecret: deskSecretOf(json),
      searchFiles,
      readOnlyWrites: {
        tmp: ["/tmp", process.env.TMPDIR ?? ""].filter((dir) => dir && resolve(dir) !== "/"),
        root: json?.root ?? ctx.cwd,
        exists: onDisk,
      },
      tmpdir: process.env.TMPDIR && resolve(process.env.TMPDIR) !== "/tmp" ? process.env.TMPDIR : undefined,
      alone: notAlone === undefined,
      beside,
      ...(deskBranch ? { deskBranch } : {}),
      ...scratch,
    };
    const lookups: Lookups = {
      branch: (dir) => branchAt(pi, dir, ctx.signal),
      policy: async (dir) => policyFromJson(await policyJson(pi, dir, ctx.signal)),
      entireHelp: async (key) => (entireHelp[key] ??= await entireReadOnly(pi, key, ctx.cwd, ctx.signal)),
      terminal: (target) => terminalKind(pi, target, ctx.signal),
    };
    // Why a call beside this one keeps it from shep_may_run: one the guard would not let
    // run as it is, decided as the guard decides that call's own check, from the same
    // input with none of this call's lookups.
    const start = guardInput;
    const gitSteps: string[] = [];
    const notBeside = async (cleanup?: string) => {
      if (!siblings.length) return notAlone;
      const cleanups = cleanup ? new Set([cleanup]) : undefined;
      // Calls of the message with a git step: past one, the guard refuses the later ones.
      let steps = gitSteps.length ? 1 : 0;
      for (const call of siblings) {
        const args = call.arguments as { command?: unknown; path?: unknown };
        const bash = call.name === "bash";
        // Not a command Pi would run; the guard decides nothing on it.
        if (bash && typeof args.command !== "string")
          return `it was one of ${siblings.length + 1} tool calls in its message, and a bash call beside it has no command; send it alone`;
        const own: string[] = [];
        const { decision } = await decideLive(
          call.name,
          bash ? (args.command as string) : undefined,
          {
            ...start,
            gitSteps: own,
            ...(bash
              ? graphiteInput()
              : { graphiteAliases: undefined, graphiteAliasRuns: undefined, toolArgs: call.arguments }),
          },
          typeof args.path === "string" ? args.path : undefined,
          lookups,
        );
        // Only cleanups may share this exception. Compare pinned commands so two paths
        // to the same worktree cannot start two retirements together.
        if (cleanups && decision.action === "ask" && bash) {
          const op = guardOperation(args.command as string, start.cwd, start.home);
          if (typeof op !== "string" && op.kind === "cleanup") {
            const run = await pinnedOptIn(op);
            if ("command" in run && !cleanups.has(run.command)) {
              cleanups.add(run.command);
              continue;
            }
          }
        }
        if (decision.action !== "allow")
          return `it was one of ${siblings.length + 1} tool calls in its message, and the guard ${decision.action === "block" ? "refuses" : "asks about"} a ${call.name} call beside it; send it alone`;
        if (own.length && ++steps > 1)
          return `it was one of ${siblings.length + 1} tool calls in its message, and the guard refuses the second of two that change HEAD, the index or refs; send it alone`;
      }
      return undefined;
    };
    // Only an own-branch push can drop -C to prevent a link redirect. A miss
    // must still use the original path for policy and scratch checks.
    const checked =
      candidate &&
      requested &&
      !scratch?.scratchPush &&
      deskBranch &&
      ownDeskPush(candidate.args, pushFacts(candidate.args), ctx.cwd, deskBranch, guardInput) === true
        ? `git push origin ${deskBranch.branch}`
        : command;
    const live = await decideLive(event.toolName, checked, { ...guardInput, gitSteps }, input.path, lookups);
    let decision = live.decision;
    guardInput = live.input;
    const earlier = message && gitStepOf.get(message);
    if (earlier && gitSteps.length && decision.action !== "block") decision = block(gitBeside(gitSteps[0], earlier));
    // A push it would ask about that the person's Decisions answer approves: the answer
    // is spent on it, and Pi runs the pinned push in place of Shep's words, to the URL
    // the card showed. It pushes to a remote of a fresh name, which one insteadOf rule of
    // the command's own turns into that URL. git rewrites a URL once, so an edit to the
    // remote, a url.* rule or a remote named as the URL cannot move it; only config that
    // knows the name could, and the guard neither logs nor warns with it. It runs with a
    // warning naming the answer. None, a call beside it the guard would not let run
    // (notBeside), or bash would not run it as pinned: it asks, and says why.
    let unanswered: string | undefined;
    if (decision.action === "ask" && decision.push) {
      const push = decision.push;
      const git = executable("git");
      // Before the lookup, which spends the answer.
      const differs = (await notBeside()) ?? bashDiffers();
      const approved = differs
        ? { missed: differs }
        : git
          ? await pushApproval(pi, push, ctx.signal)
          : { missed: "the guard found no git to run on Shep's PATH" };
      if ("missed" in approved) unanswered = approved.missed;
      else if (git) {
        const name = `bercail-push-${randomBytes(8).toString("hex")}`;
        const config = [
          [`remote.${name}.url`, name],
          [`remote.${name}.pushurl`, name],
          [`url.${approved.url}.insteadOf`, name],
        ];
        const env = [
          `GIT_CONFIG_COUNT=${config.length}`,
          ...config.flatMap(([key, value], i) => [`GIT_CONFIG_KEY_${i}=${key}`, `GIT_CONFIG_VALUE_${i}=${value}`]),
        ];
        // check, whatever config says: it never pushes a submodule, and refuses a commit
        // whose submodules' commits are on no remote.
        const flags = ["--no-follow-tags", "--recurse-submodules=check"];
        const args = ["-C", push.dir, "push", ...flags, name, ...push.refspecs];
        const run = pinnedCommand(git, args, push.dir, env);
        (event.input as { command: string }).command = run;
        decision = {
          action: "allow",
          warnings: [...(decision.warnings ?? []), pushApproved(approved.token, push.remote, approved.url)],
        };
        pushed.set(event.toolCallId, approved.token);
      }
    }
    const shown = command ?? (knowsTool(event.toolName) ? (input.path ?? "") : callText(event.toolName, input));
    // Another tool's input may hold a token in any field: the log keeps its name only, and a
    // web fetch's host. Nothing of a call that sends a token, PowerShell's included.
    const logged = knowsTool(event.toolName)
      ? shown
      : sendsToken(input)
        ? ""
        : event.toolName === "powershell"
          ? shown
          : webHost(event.toolName, input);
    // Shep never waits on a confirm: an ask runs with no card where its repo opts in
    // (shep_may_run), goes to a worker, or is refused. Only distinct, opted-in cleanups
    // may run beside one another. Other siblings must be allowed as written.
    if (decision.action === "ask" && guardInput.role === "shep") {
      const opted = command === undefined ? undefined : await optedIn(command, guardInput, notBeside);
      const direct = opted && "command" in opted ? opted : undefined;
      if (direct) {
        // Pi runs the mutated input: the pinned argv, not the words Shep wrote.
        (event.input as { command: string }).command = direct.command;
        decision = { action: "allow", approved: [direct.why], warnings: [direct.why] };
      } else {
        const session = (ctx as { sessionManager?: { getSessionId?: () => string } }).sessionManager?.getSessionId?.();
        const missed = opted && "missed" in opted ? opted.missed : undefined;
        const handed = await handOff(
          pi,
          logged,
          guardInput,
          decision.reason,
          session || "unknown",
          ctx.signal,
          missed,
          unanswered,
        );
        logWarning(event.toolName, logged, handed.handed ? "handoff" : "refusal", [handed.reason], guardInput);
        return { block: true, reason: handed.reason };
      }
    }
    const refuse = (reason: string) => {
      logWarning(event.toolName, logged, "refusal", [reason], guardInput);
      return { block: true, reason };
    };
    if (decision.action === "ask") {
      if (!ctx.hasUI) return refuse(headless);
      const desk = process.env.HC_TERMINAL_ID;
      const question =
        guardInput.role === ""
          ? deskQuestion(decision.reason, decision.may, desk ? deskJobAt(desk, ctx.cwd) : undefined)
          : decision.reason;
      const prompt = deskPromptOf(guardInput.role, ctx, event.toolName, shown, question, decision.may ?? []);
      const asked = prompt
        ? await confirmOrAnswer(ctx.ui.confirm.bind(ctx.ui), "Allow this command?", prompt)
        : { yes: await ctx.ui.confirm("Allow this command?", question) };
      if (asked.answer?.answer === "no")
        return refuse(
          `Answered No from outside the desk (bercail desk answer): ${redactUrls(asked.answer.reason)} It asked: ${redactUrls(decision.reason)} Leave it for the person.`,
        );
      if (!asked.yes) return refuse(`The person said no to: ${decision.reason} Leave it for them.`);
      // The Yes was to what gt ran when it asked, wherever in the command gt stands.
      const runs = (from: Pick<GuardInput, "graphiteAliasRuns">) =>
        JSON.stringify(from.graphiteAliasRuns && [...from.graphiteAliasRuns]);
      if (/\bgt\b/.test(command ?? "") && runs(graphiteInput()) !== runs(guardInput))
        return refuse(
          "Graphite's alias file changed while this waited, so gt may run something else than was allowed. Run it again to ask again.",
        );
      if (asked.answer) {
        logApproval(logged, [answeredYes], guardInput);
        decision = { ...decision, warnings: [...(decision.warnings ?? []), answeredYes] };
      }
    } else if (decision.action === "allow") {
      if (checked && checked !== command) input.command = checked;
      if (decision.approved?.length) logApproval(logged, decision.approved, guardInput);
    } else if (decision.action === "block") {
      return refuse(decision.reason);
    }
    if (message && gitSteps.length && !earlier) gitStepOf.set(message, gitSteps[0]);
    if (webTools.has(event.toolName)) appendLog("guard-web.jsonl", logged, guardInput, { tool: event.toolName });
    const warnings = "warnings" in decision ? (decision.warnings ?? []) : [];
    if (warnings.length) {
      logWarning(event.toolName, logged, "warning", warnings, guardInput);
      warned.set(event.toolCallId, warnings);
    }
  });

  // A warning goes at the top of the tool's result, where the agent reads it.
  pi.on("tool_result", async (event, ctx) => {
    const token = pushed.get(event.toolCallId);
    pushed.delete(event.toolCallId);
    const trust = token ? await policyTrust(pi, token, (ctx as { signal?: AbortSignal } | undefined)?.signal) : [];
    const warnings = [...(warned.get(event.toolCallId) ?? []), ...trust];
    if (!warnings.length) return;
    warned.delete(event.toolCallId);
    const text = warnings.map(warningLine).join("\n");
    return {
      content: [{ type: "text" as const, text }, ...event.content],
      ...(event.structuredContent === undefined ? {} : { structuredContent: event.structuredContent }),
    };
  });
  (globalThis as Record<symbol, unknown>)[registeredKey] = true;
}

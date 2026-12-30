#!/usr/bin/env bash
# shellcheck shell=bash

# The commands, once: bercail help shows them in full, and help_command prints
# one command's entry.
help_commands() {
  cat <<'EOF'
Post-install CLI (bercail); a --help or -h before -- prints the command's usage and runs nothing:
  help          This help
  version       The version and the build it runs (the compiled bercail, in the linux-x64, linux-arm64,
                darwin-arm64 and windows-x64 releases)
  install       Full install from the release mise or packslip unpacked;
                --client MACHINE installs only the Herdr app half, for bercail on MACHINE
  doctor        Check the recorded install source, dependencies, integration, the shell's first pi,
                the optional [bstack] exa_key_ref and op_service_account, leftover scratch, /tmp use,
                heavy work and routines;
                in a repo, also check Entire and the Beads Dolt server when configured
                (with lsof and ps, report missing or stale local PID and port files);
                on a client, the Herdr app half and that the backend runs this version
  bstack        bercail's Pi setup: status | setup
  web           status (the web holder's Exa quota and why) | restart (start afresh and ask 1Password
                once if [bstack] exa_key_ref is set). Run it yourself on the backend. Desks and Shep
                can use web_ask alongside direct search. Doctor and Shep's board show a refusal
  scratch       Each agent's TMPDIR (/var/tmp/bercail-<uid>/<pid>, leased by .<pid>): sweep [--dry-run] [--days N]
                (remove the folders of runs that ended, and your /tmp entries unchanged and unread for N
                days, 2 by default, that nothing holds; each recorded desk's start and end runs it) | run -- CMD | dir PID
  sandbox       sandbox DIR -- CMD: CMD with HOME, the XDG dirs, a 0700 XDG_RUNTIME_DIR and TMPDIR in DIR, so its hc
                calls reach a core of its own, never yours (bercail refuses a scratch HOME that kept your runtime dir)
  heavy         [--name WHAT] -- CMD: run CMD (a test suite, a build) when its turn comes in this machine's queue for
                heavy work: [tests] slots jobs at once, 2 by default, each limited to its share of the cores.
                Above one slot, the last is for checkout lint and known test files totaling at most 20s.
                When the outer job ends, so do processes left in its systemd scope.
                Wait and run times go in the private state log heavy.jsonl, without commands or paths.
                Exits with CMD's status, or 75 when it got no slot in time and ran nothing
  config        A config.toml value as bercail reads it: config get <section> <key> (TOML table name, literal key) |
                set <section> <key> <value> [--dry-run] | unset <section> <key> [--dry-run] (print the diff;
                a write needs your terminal or Shep's card). Put -- before a name or value that looks like a flag;
                set and unset reserve --dry-run and --expect even after --.
                config search prints Pi's Exa reference and checked service-account path as JSON, not their secrets.
  desk          Desk agents: restore [--dry-run] (bring back what a reboot took) |
                agent (a desk's program, for the desk mod: bercail-desk-agent, else plain Pi) |
                restart DESK (refresh bercail's extensions on an idle desk's session;
                  waits up to 6s for another restart or restore to release the lock) |
                model DESK PROVIDER/MODEL[:thinking] (switch at idle, after tool calls or during a quota pause, including in GPT-only mode.
                  Builders and judges require native Pi on Linux. Bad model format: exit 2.
                  No matching reply: exit 1, unknown_outcome.
                  The switch can still happen. Check the bercail.model label with hc get DESK --json) |
                prompt DESK (the guard prompt it waits on, as JSON) |
                answer DESK yes|no --prompt ID [--reason TEXT] [--dry-run] (in this order; no needs a reason)
  sibling       A bstack lead's helper: sibling ROLE --name NAME [--cwd DIR] BRIEF starts the bstack role
                with this desk's space and issue labels and a line asking it to report back here.
                For a staged review add --candidate TREE. If OpenAI blocks that judge, bercail
                starts one paid GLM judge itself, with --after-block.
  update        Re-sync configs, Herdr layout and mod, helper, and skills (a client: the
                Herdr layout, mods and keys, and the CLI; from a clone, only a clean
                checkout of the latest release, or BERCAIL_REF=<tag>|HEAD); then names each
                live Pi still running older bercail code, and how to restart it.
                Stops the web holder only if its key-handling code changed.
                A clone with stale node_modules leaves no compiled bercail. Run npm ci in the clone first.
  tool          update NAME --path FILE [--version X.Y.Z]: install a tool's release (entire) over FILE,
                the copy PATH finds, once its archive matches the release's checksums.txt; the guard asks first
  root          --issue ID --why TEXT -- PROGRAM ARG...: one command as root, once you approve it in
                Omarchy's polkit dialog (5 minutes to answer; no shell, no script)
  reconfigure   Refresh skills from config.toml (not a full redeploy)
  dry-run       Show planned actions without changes
  uninstall     Remove marker block and managed files
  notify        run: the desk follower that feeds Shep's inbox (Shep and the desk mod start it)
  shep          Shep, the orchestrator on Pi: status (default, needs the compiled bercail) | run |
                status shows queued, pending (including uncertain), persisted and quarantined notices,
                the last receipt, the routine loop and live background Sheps.
                Each ISSUE or ID below is a beads id, or trail:N in an Entire repo (bercail job).
                bg --issue ID [--cwd DIR] (waits and reports its finish directly to Shep's inbox;
                  reports interruption if the guard can't load or takes over a minute to resume;
                  bash under the guard, no commit, push or edit) |
                task dispatch [--wait-ready] [--dry-run] (JSON stdin; a first visible desk, or a follow-up into the original desk's session,
                  shown at its next turn even while it works, including on another branch of its checkout;
                  a gone owner's checkout gets a new desk, unasked;
                  if a bare desk outlives its space and blocks a retry, next tells you how to end it;
                  a closed or complete trail takes only a follow-up to its live desk with "successor":"trail:N" (open in this repo and not complete);
                  stackedOn plus stackReason: start a blocked trail on its open parents' work (cut from a committed parent's head) without changing merge order,
                  or cut a beads job's new branch from one task's committed branch (task:ID);
                  --wait-ready: return once a new desk's Pi is up, with the message queued;
                  --dry-run: dispatch's checks, then would-start or would-queue, and nothing created or recorded;
                  for a first desk, read each Decided before: reference from --dry-run, then list them in "decisionsRead":["Q1083@1","app-2"];
                  "model":"PROVIDER/MODEL[:thinking]" overrides the deployed lead for a new desk; a live desk takes bercail desk model;
                  outside GPT-only mode, dispatch warns if the desk would use Shep's model or leave the choice to Pi;
                  a follow-up needs "kind": rebase, ci, review, decision or scope, why it is sent) |
                runtime (source/installed fingerprints and actual startup evidence; read-only) |
                outcomes [--repo DIR] [--limit N] [--json] (per recently closed job: follow-ups by kind, land results,
                  card picks, defaults and reversals, mistakes recorded after its first request, Trial: lines; read-only) |
                discuss TOKEN (a read-only Pi on the question's branch: what Discuss runs) |
                repos [--json] (your known repos) | board (open jobs, orphaned sessions, what waits on you) |
                brief ISSUE [--repo DIR] [--budget CHARS] (desk state, staged change or report check, latest report) |
                hold ISSUE --repo DIR (--reason TEXT BLOCKER... | --clear) (beads IDs or commit:FULL_SHA) |
                queue [--repo DIR] [--json] (bounded status; UNKNOWN is not an empty queue or a dispatch gate) |
                remember "RULE" [--scope SCOPE] [--replaces "NUMBERED LINE FROM LIST"] | list | forget N (Shep's standing rules) |
                mistake KEY "WHAT" [--group ID] [--repo DIR] [--issue ID] | mistake group ID "NAME" --against process|tool|conduct [KEY...] |
                mistake list [--json] (the mistakes ledger, by group) |
                diagram [FILE] (filter click and link statements from a Mermaid file or stdin; needs the compiled bercail) |
                questions [--json [--all]] (pending targeted questions; replies are unverified;
                  --json: the pending cards and the defaults not yet OK'd, and the land cards
                  still landing; --all: the whole ledger) |
                question create|revise|reply|answer|withdraw (JSON on stdin; answer's may be its one argument) | get TOKEN (one revision) |
                advise (JSON on stdin: add advice to a pending guard or land card without picking) |
                check TOKEN (freshness only; rebased means the same patch, moved along the trunk.
                  Only a policy-only push to origin's trunk can follow a replay) | thread TOPIC |
                panel (Decisions JSON; Ask again requests a refresh without answering) | expire (record due defaults and sweep land
                  chains; Shep's runtime runs it) |
                waiting (the board's Decisions block: the cards and defaults waiting on you) |
                discuss TOKEN (make or find its branch) | closed TOKEN OPENING |
                push-approval DIR REMOTE REFSPEC... (the guard's: spends the answer that approves this push) |
                policy-trust TOKEN (after that push: trusts the policy file its card pinned, once it is on the trunk)
  job           A trail job in an Entire repo, trail:N (its trail number) wherever an issue id goes:
                show trail:N [--repo DIR] [--json] (the trail, its changes, and its comments) |
                comment trail:N [--repo DIR] (text on stdin; the comment stays on this machine, where
                desks post their report, since Entire refuses trail comments from an agent) |
                list [--repo DIR] [--json] (the repo's open trails, ready or blocked, with the local job record) |
                id trail:N [--repo DIR] (its Entire id and URL, project-wide: what a question binds to) |
                merge trail:N [--change REPO/N] [--repo DIR] (Shep: merge its open change; once no change
                is open the trail is complete, and its desk is cleaned up where shep_may_run lists cleanup) |
                supersede trail:N --with trail:M|COMMIT [--repo DIR] (add a Superseded by: line and
                close the trail only if it has no changes)
  todo          What only you can do, on one of your todo lists (targets; Basecamp or Fizzy):
                add "TITLE" [--notes TEXT] [--from-doc FILE#STEP] [--due YYYY-MM-DD] [--issue ID|trail:N] [--repo DIR] [--target NAME] |
                step FILE#STEP [--repo DIR] (prints what --from-doc carries) |
                list [--target NAME] [--json] | show ID | done ID |
                supersede ID --by ID|--reason TEXT (the plan changed: off your list, not done).
                Shep adds them; desks propose Todo: "<text>".
                add goes to --target, else the route of the job's repo, else the default.
                --from-doc quotes a runbook step from the main checkout's commit: its section's lead,
                the earlier steps by name, then the step whole (a bold 4.2 runs to the next one or heading).
                target add NAME URL [--backend NAME] [--create "LIST"] [--json] (reads the list first) |
                target list|show NAME [--json] | target rm NAME |
                route REPO TARGET | route --default TARGET | route --rm REPO|--default
  policy        A repo's git policy (.bercail/policy.toml): show [--json] [repo] |
                preview [repo] (what trust would trust: its sha256 and its diff against the version last trusted) |
                trust [repo] (its looser values count until the file changes) | untrust [repo] |
                trust-pinned SHA256 MAIN REPO (a guard card's worker's: only that file, for that repo) |
                init --repo DIR --profile guarded|branch-pr|branch-trail --backend gh|entire [--verify NAME] [--write]
                init previews fixed repo-local files; --write creates absent files, never overwrites.
                guarded supports both backends; branch-pr requires gh, branch-trail requires entire.
                Entire Trail workflow is rules text, not a new policy enum or runtime enforcement.
                All profiles require human review and leave releases to the person. No trust or
                backend configuration is changed. verify-NAME is an INCOMPLETE /validate starter.
  describe      A change's description (.bercail/description.md, written by /validate):
                check [--json] (also its size and stakes, and a moved base) | stamp (record
                the staged tree) | template [--json] | title | body | commit. All take [dir].
                title, body and commit take --out FILE (a refusal removes FILE).
                body and commit take --reviewed-by NAME for the provenance line and
                --checkpoints BASE to keep the Entire-Checkpoint trailers of BASE..HEAD.
                commit refuses a change that waits for your review where the repo commits
                straight to main.
  beads-copy    beads-copy <repo> <owner/name> pushes a repo's beads to one private
                GitHub repo, and prints a routine finding for each copy, that one
                and .beads/backup, that is behind.
  catch-up      catch-up <worktree> fast-forwards a desk to the last fetched trunk
                (local if not fetched), keeping its change staged. On a reused desk,
                start the next slice on the commit you just landed, without a reset
                or switch, and run /validate first if it reworks landed lines.
                Before the desk's first commit, a line trunk cut in another file
                counts as restored only if the files show signs of a move or copy.
                A conflict with trunk leaves the desk as it was. Changes to
                .gitattributes stop checkout except for simple linguist-generated=true
                rules, comments or blank lines in the root file without macros.
                Reports whether the added and removed lines changed.
                In bercail it retraces changed tests. Rerun /validate on the new base.
  land          Shep's landing of a desk's branch: land WORKTREE [--reviewed-by NAME] runs
                describe check, commits the staged tree with its text, and starts a
                background wait for the commit's CI that ends in one land event in Shep's
                inbox (ready, failed, moved or timeout); in an Entire repo no wait, as the
                trail's gates decide; in a repo with no CI no wait, and ready at once.
                It never pushes. Use its printed refspec: a direct
                land goes to CI on a land-only ref, bercail-land/<branch>/<sha>, never the
                work branch, and in bercail's own GitHub repo its land CI must pass there.
                Where every workflow's push trigger surely skips that ref (branches: [main]),
                it is refused before any commit, naming the filter to widen.
                --reviewed-by NAME needs the person's LGTM of the staged tree on record:
                their newest answer on that tree, on a review or action card that commits,
                merges or lands, is "LGTM", "LGTM, commit it", "LGTM, merge to <trunk>" or
                "LGTM, ship it" (a planning pick is not one). An LGTM on the tree before an
                exact replay counts where rebase_keeps_pick carried its card (its check
                fresh, rebased, the same patch), and a later Not yet on the worktree or
                job still takes it back. Else it is refused before
                any commit, and a commit a hook changed is undone, its merge kept.
                --new-branch NAME (gt, PRs only): commit on the desk's HEAD without
                rebasing and track NAME in Graphite. CI runs on NAME. A changed tree or
                a failed gt track leaves the change staged on the desk's branch.
                --ci-branch NAME: the commit goes to CI on origin's NAME, not the work
                branch, which keeps its name. Desks are refused, and so, where the
                policy says integrate = "direct", is a trunk that moved past HEAD, before
                any commit (the desk reruns /validate); a PR branch gets a warning. Where
                direct, a desk's merge of the trunk's tip lands as one commit on that tip.
                land ask WORKTREE [--tag v<version>] puts up one land card where the repo's trusted policy says
                push = "main", integrate = "direct" and names required_ci: the person's pick
                commits, pushes, waits for CI, lands, cleans up, syncs main and closes the job;
                or, on git backend entire with integrate = "pr", for a trail:<n> job: commits,
                pushes the desk's branch, links it, waits for the trail's gates and merges it.
                --tag v<version> (not a trail): once it lands, the same pick makes that
                annotated tag of the landed commit and pushes it, for a release
                land stack WORKTREE..., bottom first, checks all desks before committing
                one chain on the trunk's tip, with CI on its two ends only. High stakes
                need a fresh LGTM to ship the exact patch. Policy edits land alone
                land sweep [--dry-run] CHECKOUT deletes the bercail-land CI refs on the
                checkout's origin whose commit, or the same change, the trunk there has,
                and says why each other one stays (a land still in CI does). --dry-run
                deletes nothing and lists both.
  guard         The guard's worker for an ask it handed from Shep's session to a Decisions card:
                ask ID (only the guard starts it) | check (a guard card's live check, JSON stdin)
                | decide (its decision on a command as Shep, JSON stdin; the land worker's veto)
  review-pr     Intent and decisions for a whole PR stack: review-pr <PR url-or-branch>
                gathers every PR, with one detached sibling worktree and a Stack tab.
                Cards run in parallel; thin PRs wait. enter: select PR, d: parent diff,
                t: tuicr with [AI Agent] drafts. Then: run | card | ui | select | checkout |
                rereview | open | dir | state. card, dir and state take [N] [--stack DIR]
                [--head SHA] to read a saved run. state prints the Stack tab's JSON. When done,
                review-pr close <PR url> removes the worktree, the run dir, and the space.
  routine       Your [routine.<name>] queries (docs/routines.md): list [--json] | show <name> [--run <id>] |
                run <name> [--dry-run] (now, under its locks; new findings or a pause send Shep one event;
                --dry-run still executes the query but prints findings without recording the run) |
                pause <name> | resume <name> | enable <name> [--at <when> [--command <json>]] [--dry-run] |
                disable <name> [--dry-run] (turn a built-in on or off, or add a new routine with --at and
                --command, a one-line JSON array of strings; --dry-run previews the diff;
                a write needs your terminal or Shep's card) |
                ask <name> [<request>] (your request, else on stdin, to Shep's inbox;
                the Routines panel's Ask Shep) | tick (start each one that is due) |
                loop (a tick a minute; the hidden terminal bercail-routines runs it) | start (that terminal)
                The issues built-in offers one ready, labelled issue from beads or a command. Only Start opens a desk.
                The night built-in skips work over the review budget unless review_budget_mode = "advisory".
                The cleanup built-in also finds a desk idle past a timed step its last turn promised; Shep asks before resuming it.
  cleanup       Retire a finished worktree: cleanup <worktree> copies its .bercail/ to
                ~/Work/worktree-archives/<repo>/, ends its desk and what it started,
                parents first, stops your processes still running in it (a detached
                dev server), removes the worktree and closes its space. Deletes the
                local branch only if all its work landed on trunk. Prints the commit
                to restore it or why it stays. Refuses uncommitted work, commits on
                neither trunk nor a remote branch, submodules, a terminal at work,
                and a question Shep asked you about it that still waits. Stops when
                a terminal starts working, is replaced or joins the space meanwhile.
                A desk is working if hc or its running Pi says so.
                Desk scratch sweeps normally run outside the worktree, except when
                they depend on relative paths such as TMPDIR or a PATH entry.
                --check <worktree> makes the same refusals and changes nothing.
                --gone <path>: a checkout removed some other way; records it retired, as
                cleanup does, so dispatch starts its job a new desk. An empty folder
                left at the path is removed. A link is refused (exit 1). If the handoff
                names a repo, an unreadable or incomplete worktree list stops it (exit 2).
EOF
}

# bercail CMD --help: CMD's entry in help_commands, as bercail CMD; 3 for a
# command it does not list. ENVIRON, not -v, so awk takes CMD as written. A
# list that failed to print is 1, whatever its status, so 3 is only a miss.
help_command() {
  help_commands | cmd="$1" awk '
    /^  [a-z]/ { on = ($1 == ENVIRON["cmd"]); if (on) { found = 1; sub(/^  /, "bercail ") } }
    on
    END { exit found ? 0 : 3 }' || {
    local codes=("${PIPESTATUS[@]}")
    return $((codes[0] ? 1 : codes[1]))
  }
}

show_help() {
  cat <<EOF
bercail v${BERCAIL_VERSION}
Build: $(bercail_build_id)

Install (recommended: mise + packslip, signed release):
  mise use -g packslip:github.com/simoncrypta/bercail && bercail install
  packslip install github.com/simoncrypta/bercail && bercail install   (no mise)

Install (curl, still supported):
  curl -fsSL https://bercail.dev/install.sh | bash
  curl -fsSL https://bercail.dev/install.sh | bash -s -- --yes
  curl -fsSL https://raw.githubusercontent.com/simoncrypta/bercail/master/install.sh | BERCAIL_REF=master bash
                 (unreleased trunk; BERCAIL_REF takes a tag, branch, or sha, for bercail update too)

install.sh options:
  -h, --help   Show this help
  -y, --yes    Non-interactive (existing/default config)
  --client MACHINE
               Only the Herdr app half (CLI, layout, mods, keys) and [herdr] backend =
               MACHINE, its name in hc machine ls; later updates stay client-only

EOF
  help_commands
  cat <<EOF

Shell commands:
  dev           Show the Herdr app space for $PWD and start its desk agent
                (a main checkout opens on a plain shell)
  wtc [branch]  Create worktree + its Herdr app space
  wts [branch]  Switch to existing worktree (fzf if no branch)
  wtd [branch]  Remove worktree + close its space

Herdr app layout "bercail" (switch with Ctrl+Shift+L):
  Left: the desk, one Pi agent per space (bstack's lead)
  Center: the space's tabs (Shell; Review runs \`tuicr -w\`, uncommitted only,
          watching, and opens itself when the desk agent finishes)
  Right: files / changes

Keys in the bercail layout:
  Ctrl+Shift+H         Go Home. From Home, open Shep's terminal
  / on Home            Find a desk, job or other space. Esc closes search
  c on Home            Compose in Shep's terminal
  Esc in a terminal    Goes to the program (interrupt Pi, stay in place)
  Ctrl+Space           Go to a space, tab or agent (Herdr's search)
  Ctrl+Shift+A         Focus the space's agent (start it if there is none)
  Ctrl+Shift+R         Review
  Ctrl+Shift+S         Shell tab
  Ctrl+Shift+F / G     Show or hide files / changes
  Ctrl+Alt+Left/Right  Move between panes (left from the leftmost reaches the desk)
  Alt+Up/Down          Previous/next space (repos and other spaces, not worktrees)
                       (Pi moves restore-queued to Alt+Q and model reorder to
                       Shift+Up/Down: ~/.pi/agent/keybindings.json)
  Ctrl+Alt+Up/Down     Previous/next worktree space of this repo (main checkout too)
  Alt+Shift+Up/Down    Previous/next agent (desks too)
  Ctrl+Shift+Q         Close this space
  From Home or Shep, Ctrl+Space through Alt+Shift+Up/Down show the space view
  first, then act there.
  Herdr's own keys: Ctrl+Shift+T/W tab, Ctrl+Shift+O/E split, Ctrl+Shift+X close
  pane, Alt+1-9 tabs, Alt+H/J/K/L panes, Ctrl+Shift+? all keys

Omarchy / Linux:
  Optionally patches Hyprland SUPER+ALT+RETURN to open (or focus) the Herdr app

Install order:
  With mise, the compiled bercail installs lib/deps.json's tools, asking first
  (--yes asks none): mise for each, herdr.dev's installer for the Herdr app
  (which brings hc), git from the system. A tool you decline stays declined.
  Without mise, or a curl install without node, bash does it:
  The Herdr app (herdr-app, with herdr-core hc): herdr.dev's installer if missing
  mise first (install and upgrade worktrunk, beads (bd), fzf, jq, tuicr)
  PATH: mise shims, then ~/.local/bin, then brew (macOS Homebrew stays reachable)
  then omarchy pkg add on Omarchy, then brew / apt / pacman / upstream

  [beads] dolt = true: install a missing dolt via mise on install, update or
  reconfigure. This never switches a repo. See docs/install.md for the move.

Ubuntu / Debian:
  Uses apt for git, fzf, jq, curl when mise is unavailable
  Downloads worktrunk, beads and tuicr from upstream when needed

macOS:
  Brings its own bash 4.4+ (/bin/bash is 3.2) in ~/.local/share/bercail/bash

bstack (Pi, bring your own Claude and ChatGPT subscriptions):
  bercail bstack setup   install Pi and the Claude bridge (models are picked for you)
  bercail bstack status  what is logged in, each model (auto or pinned), each role (needs the compiled bercail)
  Mixed defaults: lead, build, autopilot, review-pr and background Shep on GPT Astra.
  Without a GPT pin or login, lead and build use Pi's default model.
  If Pi lists models but not one you configured, reconfigure and bstack setup stop.
  Update reports the error and continues. All three keep the previous Pi profile.
  GPT leads start an independent OpenAI Sol judge at all stakes.
  In Pi: /validate, /handoff, /bstack-setup, /how, /why, /unslop,
  /autopilot (a PR to green; pushes, never merges), /pr-review (on the current model in
  mixed mode), /statechart. For a Sol pass in GPT-only mode, use review-pr <url>.
  [shep] model sets Shep and Discuss separately: opus, the newest Opus at each launch,
  by default; sonnet:medium or a full model id also works. They refuse models ending in
  -free. doctor shows both the desk lead and Shep.
  [bstack] gpt_only = true overrides all pins and roles, including Shep:
  the newest GPT Astra works, the newest Sol reviews. Both required, no Claude fallback.
  This governs new dispatches, not manual switches or saved session models.
  A pinned Sol judge refuses a different model even when idle.
  Run bercail reconfigure. Set gpt_only = false and reconfigure for mixed defaults.
  After upgrading, quit an idle Shep still reporting 'GPT-only requires' and choose Start Shep.
  In an old review desk, let the turn finish, /quit Pi and reopen the stack.
  statechart = true installs tla-ts (npm),
  Lean 4 (mise) and the statechart skill: TLA+ models of stateful changes,
  checked with tla-ts, proved in Lean, and replayed on the real code.
  Pi >=1.5.1 with pi-claude-bridge@0.13.4. Claude uses claude auth login; GPT
  uses /login openai in pi. bercail update renders
  ~/.local/share/bercail/pi/, roles.json included, and sets a 40k compaction
  reserve per claude-bridge model in Pi's settings.json, so Pi compacts before
  Claude Code refuses a prompt near the window. A desk or a builder compacts at
  [bstack] compact_at (220000 tokens; 0: near the window). Every role loads the
  bridge, the rate-limit extension, pi-emphasis (status pills and icons in
  replies; PI_EMPHASIS_GUIDANCE=0 drops its prompt rules), and bercail's
  guard, which follows each repo's trusted git policy (bercail policy show).
  No role loads your own Pi extensions, only bercail's and a repo's Entire one.
  A commit runs in every repo with a "bercail guard warning:" line in its result
  (the judge, Discuss and background Shep are refused); a push follows the policy.
  For a judge or builder, the guard refuses paths into your bercail state.
  Use a scratch fixture under \$TMPDIR or bercail sandbox. Nested scratch commands
  use the role's own folder. Without a locked folder these roles do not start.
  Direct, unquoted sole --help on recognized
  git builtins and gt create/modify/submit/merge is a read, not a write approval. Graphite help
  needs a known, unmodified alias configuration with no override of that command.
  Wrappers, extra arguments and ambiguous forms keep the existing checks (docs/config.md).
  The guard also blocks op secret reads
  piped into commands or used before an empty-value check, for every role. In a
  repo with [desk_secrets."<repo>"], the lead, builder, autopilot and headless
  runs get an op shim that hands op a service-account token from a private file,
  and the guard keeps that file, the token and the vault's contents off screen.
  Only Shep writes to your todo lists (bercail todo add|done|supersede, basecamp writes) and
  sets where they go (bercail todo target add|rm, route); other roles may read them.
  No role writes todo.json by hand, or runs basecamp's login, logout or token commands.
  On a plan usage limit in mixed mode, desks move from Astra to Opus and the
  judge from Sol to Sonnet to GLM, skipping unavailable models and, for the
  judge, any that did the work. Shep and Discuss stay on Opus, background Shep
  on Astra. Only the web reader uses [bstack] opencode as a fallback.
  All limited: wait for the first reset, shown as blocked; Esc stops waiting.
  The first user message after a reset goes back up. A 402 or a missing Claude login stops
  the role with the fix. Safety blocks take precedence over quota hints: the
  unfinished role stays incomplete. Only an OpenAI-blocked staged judge in mixed mode
  gets one fresh GLM judge on the same tree and brief. No self-approval.
  Pi's native/provider retries run before final settlement and are not suppressed
  by this extension. In an interactive desk, the lead starts roles as hc
  siblings, with a fresh judge for each /validate revision. If none qualifies, review
  stays blocked. Shep reports the gap once, without a decision per retry.

Config:
  ~/.config/bercail/config.toml               review, [bstack], [git], [policy."<repo>"], [tests] slots, [routine.<name>]
  ~/.local/state/bercail/routines/            each routine's state, runs, outputs and locks
  ~/.local/state/bercail/policy-trust.json    repos whose git policy you trusted
  ~/.local/state/bercail/guard-approvals.jsonl  what the guard let through, and why
  ~/.local/state/bercail/guard-warnings.jsonl   what it warned about or refused (bercail doctor counts a week's)
  ~/.local/state/bercail/guard-asks/          Shep's asks it handed to a Decisions card: tickets, start states, run logs
  ~/.config/bercail/todo.json                 todo targets, routes and the default (bercail todo target, route)
  ~/.local/state/bercail/todos.jsonl          the todos bercail added, and the ones Shep marked done or superseded
  ~/.local/state/bercail/todo-adds/           unfinished adds: the same add stops and says how to check Fizzy
  ~/.config/herdr-app/layouts/bercail.json    the layout
  ~/.config/herdr-app/mods/bercail-desk/      the desk mod
  ~/.config/herdr-app/mods/bercail-shep/      Home and the Shep view (bercail shep run)
  ~/.config/herdr-app/keys.json               its "layout:bercail" keys, Herdr's defaults and Ctrl+Shift+C/V (update keeps yours)
  ~/.config/worktrunk/herdr-layout.sh
  ~/.config/worktrunk/config.toml             worktrunk hooks
  ~/.agents/skills/handoff/                   handoff skill (canonical)
  ~/.agents/skills/bstack/                    bstack playbooks
  ~/.agents/skills/{how,why,unslop,autopilot}/  explain, history, cleanup, PR to green
  ~/.agents/skills/desk-restore/              put a desk with no record back by hand
  ~/.agents/skills/unit-testing/              F.I.R.S.T. rules for writing and reviewing tests
  ~/.agents/skills/describe/                  the change description standard: PR body or commit message
  ~/.agents/skills/statechart/                TLA+ statecharts with tla-ts ([bstack] statechart = true)
  ~/.local/share/bercail/statechart/          tla-ts, from bercail's lockfile
  ~/.local/share/bercail/statechart.env       where tla-ts and Lean are, for the statechart skill
  ~/.local/state/bercail/desk-sessions/       which session runs in which desk
  /var/tmp/bercail-<uid>/                     each agent run's TMPDIR, removed when it ends
  ~/.local/share/bercail/pi/                  bstack's Pi profile; roles.json is each role's argv

Agent skills (\`handoff\`, \`bstack\`, \`how\`, \`why\`, \`unslop\`, \`autopilot\`, \`desk-restore\`, \`unit-testing\`, \`describe\`):
  Installed to ~/.agents/skills/<id> (https://agentskills.io), with a link in
  ~/.pi/agent/skills for each. A different link or file there gets a warning
  instead of being replaced. Source: skills/<id>/.
  Turning statechart off keeps the skill and its Pi link if the copy differs
  from the install source or bercail cannot compare them.
  Uninstall asks before removing skills. It keeps current skills that differ
  from the install source or cannot be compared, and Pi links pointing elsewhere.
  Manual: npx skills add simoncrypta/bercail -s handoff -g
  Handoff stages: bstack and autopilot, both Pi. Each works a beads issue; the
  prompt is one line pointing at it. Headless runs (\`pi -p\`) write
  .bercail/handoff-result.json; --branch starts a Pi desk instead.
  --model provider/id[:thinking] runs one of them on another Pi model; the
  rest of the lead, and the sibling roles' models, stay. Headless runs require
  Node.js with built-in TypeScript support (22.19+ recommended); the runtime
  and deployed provider-error helper are checked before Pi starts.
EOF
}

show_summary() {
  log ""
  log "bercail installed (v${BERCAIL_VERSION})"
  log ""
  log "bstack: log in to Claude and ChatGPT with bercail bstack setup"
  log "Desk agent: pi (handoff stages: bstack, autopilot)"
  log "Review command: $(read_layout_review 2>/dev/null || echo tuicr)"
  log "Config: ${BERCAIL_USER_CONFIG}"
  log "Skills: ${AGENTS_SKILLS_DIR}/{handoff,bstack,autopilot,how,why,unslop,desk-restore,unit-testing,describe}"
  log ""
  log "Try: dev"
  log "Help: bercail help"
  log ""
}

# $1: installed or updated.
show_client_summary() {
  log ""
  log "bercail client $1 (v${BERCAIL_VERSION})"
  log ""
  log "Backend: $(toml_value "$BERCAIL_USER_CONFIG" herdr backend "" 2>/dev/null || true) ([herdr] backend in ${BERCAIL_USER_CONFIG})"
  log "Herdr app: the bercail layout, its mods and keys in ${HERDR_APP_CONFIG_DIR}"
  log ""
  log "Check: bercail doctor"
  log ""
}

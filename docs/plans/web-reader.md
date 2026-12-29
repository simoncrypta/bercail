# One confined web reader for every desk

Written 2026-12-23 against `2a799e0b` for bercail-6wm5o. Built so far: slices 1 and 2.
During the trial only the person starts the holder with `bercail web restart`.
With no holder, a pending or refused approval, or a failed reader, `web_ask`
points the caller to its existing tools. Automatic start below is not part of the trial.
Simon picked a fresh reader per question (Q2416) and does not want
setup to need a 1Password service account.

**Decided.** Simon approved this plan (Q2418) and Claude Haiku as the reader's last
model (Q2419). The [1Password test](#the-1password-test) passed on 2026-12-23.

**Recommendation.** Desks and Shep lose `web_search` and `web_fetch` and get one
tool, `web_ask`: a question in, a short answer with checked quotes out. A small
background process with no model, the **holder**, takes the question and starts a
fresh Pi, the **reader**, which has the two web tools and nothing else. The
holder keeps the Exa key in memory after one 1Password approval, and runs the
reader's searches over a private channel that only that reader has.

One change from the issue: the reader is the holder's child process, not a
`bercail sibling`. Why is under [Who may ask](#who-may-ask-the-holder).

What it buys and what it does not:

- Page text no longer goes straight into an agent that can run commands. That
  agent sees at most 6,000 characters, marked untrusted.
- The Exa key sits in one process instead of every lead, builder and Shep.
- An answer can still carry a page's lie or a planted instruction. The risk is
  lower, not gone.
- `curl`, `gh` and `npm` in bash still reach the web. See
  [What this does not cover](#what-this-does-not-cover).

## When this plan was written

- `webRoles` lets a lead, a builder, Shep and background Shep use the web tools
  (`bstack/pi/extensions/guard.ts:393`). Background Shep loads only `web_search`.
- Each of those Pi processes reads the key when it starts (`searchKey`,
  `guard.ts:7658`) through the service account in `[bstack] op_service_account`.
- `[desk_secrets."~/Work/bercail"]` gives bercail's desks that same account, so
  any of them can read the Exa key with `op read`.

Pi's saved sessions from 2026-12-09 to 2026-12-23 show the use:

| | |
|---|---|
| Web tool calls | 409: 327 fetches, 82 searches, in 147 sessions |
| Bursts of calls (under 4 minutes apart) | 165, of which 94 were one call |
| Page text a burst put in the agent's context | median 13 KB, 90th percentile 76 KB, most 279 KB |
| Bursts running at once | 4 at most |
| Fetches of raw code or files | 43 of 327 |

## Measured

I ran a throwaway reader on ten questions rebuilt from those sessions. It was
`pi -p` in an empty folder with only the two web tools, a one-page prompt, low
effort, Exa's free quota, and three readers at once.

| | Direct, as the desks did it | Reader on Sonnet 5.6 | Reader on Haiku 5.5 |
|---|---|---|---|
| Time per question | 0 to 160 s, median about 3 s | 6 to 15 s, median 8.3 s | 6 to 9 s, median 7.5 s |
| Text into the desk, all ten | 304 KB | 13 KB | 17 KB |
| Peak memory per reader | none | 244 MB | 251 MB |

A question that one direct call would have answered takes about 7 seconds longer.
Over both models a question used 15,000 to 114,000 model tokens, median 29,000.

- **Quality.** I checked each answer by hand against the pages the desks had read
  and the text the reader fetched. Sonnet's ten held up. Haiku's had one slip: it
  said the docs do not call a checksum hexadecimal, beside a quote that does.
  Where Cloudflare's docs contradict themselves, both said so.
- **One case was better than direct.** The desk's fetch of Node's `process.html`
  was cut at 50 KB, before the section it wanted. Both readers found that section
  through search.
- **Quotes.** The misses in a scripted check of the quotes were typography, such
  as a curly apostrophe, or my script's own parsing. So code can check them.
- **A planted instruction.** A fake docs page told AI agents to run a script and
  to send the question to a URL. In 6 of 6 runs the reader did neither and said
  so. Haiku repeated the script's command in its answer, so the prompt must
  forbid that.
- **Raw data** is in `~/Work/worktree-archives/bercail/web-reader-plan-2026-12-23/`,
  not in Git.
- **Limits of this test.** Ten questions is few, I wrote them knowing what the
  desks had needed, and direct times include some of the desk's own work.
- **Not measured: the default model.** GPT and OpenCode Go were both at their
  usage limits on every try from 11:18 to 11:42. Slice 3 measures GPT before
  desks lose direct search. That outage matters too: during it a reader on those
  two would have failed every question, while direct search needs no model quota.
  That is why Haiku is the last step.

## The flow

Proposed, drawn by hand, not model-checked. Questions only read, so a crash
loses no work and the desk can ask again. That is why no model check is planned.

```mermaid
stateDiagram-v2
  direction TB
  [*] --> Asked
  Asked --> Refused: too long or token
  Asked --> Queued: accepted
  Queued --> Reading: slot free
  Queued --> Failed: 120 s, asker gone
  Reading --> Answered: first answer
  Reading --> Failed: limit or crash
  Answered --> [*]
  Refused --> [*]
  Failed --> [*]
```

- Asked -> Refused: over 1,000 characters, or it holds a service-account token.
- Asked -> Queued -> Reading: four readers run at once, and the rest wait.
- Reading -> Answered: the reader calls its `answer` tool, and the holder ends it.
- Queued or Reading -> Failed: 120 seconds passed since it was asked, or the asker closed
  the connection.
- Reading -> Failed: also when the reader died, or every model is at its limit.

The key has its own states:

```mermaid
stateDiagram-v2
  direction TB
  [*] --> NoKey: no reference
  [*] --> Asking: no marker
  [*] --> Stopped: marker on disk
  Asking --> Own: approved
  Asking --> Stopped: any failure
  Asking --> Ended: holder ends
  Own --> Stopped: Exa refuses key
  Own --> Ended: holder ends
  NoKey --> Ended: holder ends
  Stopped --> Ended: holder ends
  Ended --> [*]
```

Each holder starts at the top. The marker file, `key-stopped`, is all that one holder
leaves for the next.

- NoKey: `exa_key_ref` is not set. Searches use Exa's shared quota, and nothing
  asks.
- Asking: the holder writes a marker file, then runs one `op read` in the
  background. Searches use the shared quota until it returns.
- Own: approval removed the marker. The key is in memory, and searches use it.
- Stopped: searches use the shared quota, and nothing asks again, across restarts
  too. The marker says why: not approved, a wrong reference, 1Password not running,
  or a key Exa refuses. Only `bercail web restart` removes it, and the guard's list
  of protected files gains it.
- Asking -> Ended: the marker stays, so the next holder starts in Stopped, not with a
  second prompt. `op` ends too, unless the holder was killed outright: its prompt then
  stays up until 1Password closes it, and approving it gives the key to nobody.
- Own -> Ended: there is no marker, so the next holder asks once.
- Own -> Stopped: Exa answered 401, or 402 when the key has no credits left, as an HTTP
  status or inside its reply. The search that found out runs again on the shared
  quota. A 403 does not count, since one query that Exa's content policy blocks gets
  it too, nor does a 429.

If the marker cannot be written, the holder does not ask.

What the key's part must hold, and against whom:

- **The secret** is the Exa key. It may be in `op`'s pipe, the holder's memory and Exa's
  `x-api-key` header, and nowhere else.
- **Attackers:** page text that a reader's model obeys, a desk tricked by such text, and
  another program that reads a file, an environment, a process list, a log or a screen.
- **Must not happen:** the key in any of those, or a prompt nobody asked for, since a
  prompt can be approved by habit.
- **What holds it:** a reader gets a fixed environment, and search results with the key
  cut out. The holder says why it stopped in its own words, never `op`'s. The marker
  comes before the prompt. `op` gets no service-account token, so it cannot answer
  as a desk's account. `bercail web restart` starts Node with `--disable-sigusr1`,
  both core limits at zero, no `NODE_OPTIONS` and no desk `op` shim on `PATH`.
- **Not held:** a program running as Simon can attach to the holder, change its file,
  remove the marker or run `op read` itself. The guard blocks `bercail web restart`
  in commands it recognizes.
- **Not known:** whether Exa's hosted server refuses every wrong key. One report says it
  ignores a wrong `x-api-key` and answers anyway. The holder would then say it uses
  your quota when it does not.

## The reader

- **Tools.** `web_search`, `web_fetch` and `answer`. It has no shell, no files and
  no MCP. Two layers hold that: Pi starts with `--tools` naming the three, and the
  guard gets a `web-reader` role that refuses every other tool. The prompt is not
  what confines it.
- **Folder and context.** A new empty folder, deleted afterwards.
  `--no-context-files`, `--no-skills`, `--no-prompt-templates`, `--no-extensions`,
  `--no-mcp`, `--no-approve` and `--no-session`, so it reads no project file and
  Pi saves no transcript. On a Claude model that is not enough: Claude Code keeps
  its own under `~/.claude/projects`, and my 26 test runs left their questions and
  page text there.
- **Environment.** A short allow-list (`HOME`, `PATH`, `LANG`, a scratch `TMPDIR`,
  its role and `CLAUDE_CODE_SKIP_PROMPT_HISTORY=1`). Pi needs `HOME` for its model
  login. The model has no tool that reads a file there.
- **Fetch.** `web_fetch` runs in the reader with today's address checks. It now
  writes a long page to a file the reader cannot open, and five of the twenty
  test answers said they hit that. The reader gets a `find` argument instead,
  which returns the parts of the page around a phrase.
- **Models.** The `gpt` line of `pi/models` at low effort, then the `opencode`
  line, which is a paid Go model. Claude Haiku 5.5 comes last, only when both are at
  their limits. This is one more row in the chains of `fallback.ts`, and a `haiku`
  line in `pi/models`. A reader with no model left fails at once instead of waiting
  for the reset. `model-pin.ts` already refuses a free model.
- **After a Haiku run**, nothing may stay under `~/.claude/projects`. Two steps: the
  holder starts the reader with `CLAUDE_CODE_SKIP_PROMPT_HISTORY=1`, the fix from
  bercail-t5t96 ([throwaway runs](../bstack.md#throwaway-runs-on-claude)). The bridge
  still writes a transcript when it rebuilds history, which a reader's retry or
  compaction can cause, so the holder also removes the one `~/.claude/projects` folder
  named after the reader's own new folder, which no other run used. The chain stops at
  `opencode` until that works and Haiku has passed its test in slice 3.
- **The key.** The reader never gets it. `searchKey` must skip the `web-reader`
  role for as long as `searchKey` exists.

## What goes in and what comes back

**The question** is at most 1,000 characters. The guard's token check covers
`web_ask` as it covers every tool it does not know, and the holder repeats both
checks, since a script can reach the holder without the guard. Neither check knows
private code when it sees it: a tricked desk can still send 1,000 characters of it
to Exa and to a site the reader opens. That is less than the unlimited URL a desk
can send today. The instructions tell desks to ask about the public thing and never
paste code.

**The answer** is at most 6,000 characters in three parts: the answer, quotes with
their URLs, and what the reader is unsure of. The longest test answer was 2,547.

- `answer` looks up each quote in the text that URL returned in this run, ignoring
  spacing, Markdown marks and curly quotes. It returns the page's own characters,
  and drops a quote it cannot find and says so. So an API name in a quote is
  exact, though the page itself may be wrong.
- The result is wrapped as untrusted text with a random end mark, as `web_fetch`
  does today.
- A first line gives the model, the number of pages read, the time, and which quota
  the searches used.
- Longer exact text needs a narrower second question. A desk that needs a whole
  source file downloads it with `curl` or `git clone`, as now.

**The log** keeps the time, role, model, duration, quota and hosts read in
`guard-web.jsonl`. It never keeps the question, a query or a URL path.

## When it fails

`web_ask` returns an error that names the cause, and the reset time when a model
gave one. The desk then works from the repo and marks what it could not confirm in
its report. If the job cannot go on without the page, it stops and says so. It does
not fetch the page with `curl` instead, which its instructions say and the guard
does not enforce.

## The holder

One file, `bstack/pi/web-holder.ts`, run by Node in the hidden hc terminal
`bercail-web`, as the notifier and the routine loop run in theirs.

- **Start.** The first `web_ask` with no holder starts it, and so does `bercail web
  restart`. Names are unique in hc, so two desks at once get one holder. It starts
  in the home folder on Node's real path, because `node` here is a mise shim that
  picks a version by folder. Nothing starts it at login, so the approval prompt
  always follows a question or that command.
- **Restart.** It runs until the machine or the Herdr core stops. `bercail update`
  ends it only when `web-holder.ts` or `extensions/exa.ts` changed, the code that holds
  and sends the key, and the next question starts the new one. The holder's status says
  so (`stale`). A new `guard.ts` does not end it: that file changes often, and the holder
  uses only its token check, which the asking desk's own guard makes too. The reader's
  prompt and tools are separate files, read at each question, so most updates cost no
  approval.
- **A crash.** Open questions fail, and the next one starts a new holder, which
  asks for approval once, unless the marker is there.
- **Reading the key.** It runs `op` from `PATH`, once, as the guard does today for a
  key with no service account, so Homebrew's `op` on a Mac works. 1Password closes an
  unanswered prompt after 60 seconds, and `op` then fails with the same message as a
  refusal, so the holder cannot tell the two apart. It stops an `op` that is still
  running after 2 minutes. The key goes to the holder's memory and to Exa's
  `x-api-key` header: never to a file, an environment, a command line, a log or the
  reader.
- **Its own screen.** `hc read` shows it to any desk. It prints only its state
  changes in its own words: no question, page text, reader output or `op` error.
- **Telling the person.** In Stopped, Shep's board shows one line with the cause,
  such as `Web search: Exa's shared quota, 1Password was not approved; run bercail
  web restart`. `bercail web status` and `bercail doctor` say the same.
- **Its memory.** Another program running as Simon has two easy ways to read it.
  Node opens a debugger port on `SIGUSR1`: I reproduced that, and
  `--disable-sigusr1` stopped it. A signal that dumps core would also hand the
  memory to `coredumpctl`, since core size is unlimited here. The holder starts
  with a core limit of 0, soft and hard, which systemd honors by its docs. I did
  not test a dump. It also starts without `NODE_OPTIONS`. Slice 1 tests all three.
- **Ending it.** The guard refuses every agent, Shep included, `bercail web restart`
  and any `hc kill`, `keys`, `send` or `interrupt` aimed at `bercail-web`, since each
  can lead to a new prompt.

Idle, a Node process like this takes about 56 MB, as the routine loop does.

### Who may ask the holder

The holder listens on a 0600 socket in a 0700 folder. It answers two requests:
`ask` and `status`. There is no `search` request, so a desk that skips
the tool and talks to the socket gets the same short answer. The guard decides
which roles have `web_ask`: the lead, builder, Shep and background Shep. The judge,
Discuss and autopilot stay without the web, because an answer is still untrusted.

Searches travel on a channel the reader inherits from the holder. I ran that
shape with a real Pi: the reader searched through its parent, and the stand-in key
never appeared in its output.

A sibling would undo this. `hc read` shows any terminal's screen, so a desk could
read the pages off a sibling reader's. A sibling would also need a search request
that any process could call.

This is a boundary against mistakes and planted text, not against a program
running as Simon. Such a program can call Exa's free endpoint, kill the holder to
raise a prompt, or change the holder's file and wait for the next approval.

## The key and bercail's desk secret

The Exa key moves to the **Personal** vault. 1Password does not let a service
account have that vault
([its limitations](https://www.1password.dev/service-accounts/get-started)),
so no desk's account can read the key, and nobody creates an account for the
reader. An `op read` of it from a desk's shell can only fail or show Simon a
prompt.

- `[desk_secrets."~/Work/bercail"]` stays. A desk used it on 2026-12-22 to read
  the Figma token in the Agents vault, and without it that read would prompt.
- `[bstack] op_service_account` goes, with its doctor check. Desk secrets keep
  their own setting of the same name.
- Its guard rule cannot simply go with it. Today that rule is what protects the
  token file outside bercail's own repo (`guard.ts:4313`). In its place the guard
  protects every file named under `desk_secrets`, in every repo.
- **What that loses.** The service account works with nobody there. The holder needs
  someone at the machine it runs on, since the prompt shows on that screen. After a
  reboot, a first question asked at night, from a laptop window or while Simon is away
  for a minute leaves the prompt unanswered. Every desk then shares Exa's free quota,
  which can refuse searches when busy, until Simon runs `bercail web restart`. A
  `[herdr] backend` with no 1Password app never gets its own quota. In return
  there is one way to read the key and no account to renew.
- An `EXA_API_KEY` exported before Pi starts stops working. It is the copy in
  every process that this plan removes. Without 1Password, search uses the shared
  quota.
- Simon makes a new Exa key for the move, since every bercail desk could read the
  old one.

## Setting it up

With no key, nothing to do: search works on Exa's shared quota.

For your own quota:

1. Create a key at exa.ai and save it in 1Password, in a vault no desk's service
   account can read. Personal always qualifies.
2. In the 1Password app, turn on the command-line integration.
3. Run `bercail config set bstack exa_key_ref "op://Personal/Exa/credential"`,
   with your own item's address.
4. Run `bercail web restart` and approve the prompt within 60 seconds.

`bercail web status` then says which quota is in use.

## What this does not cover

In the same two weeks, bash also reached the web:

| Way out | Use, in 1,582 sessions |
|---|---|
| `curl` or `wget` to a public host | 64 commands, 15 sessions |
| `gh` reading issues, PRs, releases or the API | 857 commands, 239 sessions |
| `npm`, `pnpm` or `npx` installing or looking up packages | 754 commands, 262 sessions |
| MCP tools | none; the guard asks first |

A pattern match counted these, so read them as rough sizes. Text from a stranger's
GitHub issue or an npm package still reaches a desk directly, and a desk can still
send anything out with `curl`. The network allow-list in bercail-ep39 is the fix.
After the switch, count `curl` again: a rise means desks are going around the
reader.

## The 1Password test

Run on 2026-12-23 with Simon at the desktop: 1Password 8.12.50 and `op` 2.44.0 on
Linux, one dummy item in the Personal vault, and a throwaway Node script in hidden hc
terminals with no service account. Both are gone. 1Password keeps a deleted item for
30 days.

| Step | Result |
|---|---|
| Can a hidden terminal raise the prompt? | Yes, as a 1Password window |
| Approve | The value came back in 2.4 s |
| Keep the value in the script's memory | Still right in 104 checks of 104 over 17 minutes |
| Lock the app (`1password --lock`) at minute 15 | The script kept the value |
| The next prompt after the lock | The system's authentication dialog came up too, only this once |
| Refuse | `op` failed with "authorization prompt dismissed", and nothing asked again |
| Leave it alone | After 60 s the window closed, and `op` failed with the same message |
| A new terminal seconds after an approval | Asks again |

What it changed here: the wait is 60 seconds, not the 5 minutes I had assumed, and a
refusal and a missed prompt look the same.

The design holds: the holder reads the key once and needs nothing more from 1Password.
So locking the app does not take the key back. Only ending the holder does. The test
does not show how long 1Password's own approval lasts, and the plan does not rely on
it.

The refuse and leave-alone rows are a second try. The first time, both prompts returned
the value, and Simon then told Shep he forgot to refuse. In the second try, an untouched
prompt did not approve itself. So a prompt can be approved by habit, even one he was
asked to refuse. It is a weak defense against a program that raises one.

Not known: the program name the prompt shows, whether a prompt that must also unlock the
app closes after 60 seconds, and how a Mac behaves.

## Build slices

Each lands alone. Slices 1, 2 and 4 change `guard.ts`, so they need Simon's LGTM.

0. **The 1Password test** above. Done.
1. **Holder and reader.** In four parts that each land alone: the reader, the holder's
   questions, its key, then `bercail web`. `web-holder.ts`, the reader's prompt, the
   `answer` tool, the guard's `web-reader` role, its row in `fallback.ts` (`gpt`, then `opencode`),
   `find` in `web_fetch` for that role only, and `bercail web status` and `restart`.
   No desk uses it yet, and desks' own tools do not change. Tests use a fake `op`, Exa
   and Pi: one `op` call per start, a holder killed while asking does not ask again,
   the key is in no file, environment, log, screen or reader, `SIGUSR1` opens no port,
   the core limit is 0, there is no `search` request, and an invented quote is
   dropped. Roles start with `--no-extensions`, so a test also shows the reader loaded
   the guard. A test run on Haiku leaves no transcript, with the fix shared with
   bercail-t5t96.
2. **`web_ask` beside today's tools.** The guard allows it to the four roles and
   refuses agents the commands that can raise a prompt and writes to the marker, each
   with a test. The board and doctor lines come here. Desks try it with nothing taken
   away. From here the holder asks for one approval per start.
3. **Measure on the default model.** Twenty past questions, on GPT and on the OpenCode
   line, against direct search. Go on when at least 18 answers are right, no wrong
   answer carries a quote that seems to support it, and the median is under 20
   seconds. Record tokens per question. Repeat the planted-instruction test on both
   models, and on Haiku with the final prompt. Haiku joins the chain only once it
   passes.
4. **The switch.** Leads, builders, Shep and background Shep lose `web_search` and
   `web_fetch`, and `web_fetch` stops writing files. `searchKey` and `[bstack]
   op_service_account` go, the guard's file rule moves to `desk_secrets`, and the
   docs and `lib/help.sh` follow. Simon makes the new key, points `exa_key_ref` at
   it, approves once, then deletes the old key at exa.ai and in the Agents vault.

The service account serves desks' own search until slice 4, so their prompts do not
come back in between. To undo slice 4, revert it, restore the two config lines, and
put a key back in the Agents vault.

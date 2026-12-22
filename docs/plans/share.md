# Sharing a job with collaborators: `bercail share`

Plan only, 21 Dec 2026, for bercail-eczqf, against bercail `28d22b6e`. Nothing
here installs, enables or authorizes anything.

The job asked whether Pi Roam could be bercail's window for collaborators and
phones, with Herdr staying the core. After reading a first draft (a Roam
plugin), Simon chose to build the missing part in bercail's own TypeScript on
Effect and borrow Roam's ideas instead of its code.

**When.** Not now. The work waits until bercail-vpo1: GPT Astra: finish TS +
Effect on Linux, move tests to vitest, simplify the repo is done, so it's built
on the finished Effect program. The slices are filed as beads issues blocked by
that epic.

## What it is for

The gap is collaborators. Herdr has one person, and a desk's result reaches
someone else today only as pasted text, a PR, or an entire.com trail link.
`bercail share` lets Simon show one job's report to one person on his tailnet,
exactly as he saw it when he shared it. A later slice lets them comment, and
the comment reaches Shep as data.

Out of scope:

- **Collaborators answering cards.** That needs the ledger to record who
  picked and which cards a person may answer. It's a change to bercail's core
  (`shep/pi/questions.ts` is `high_stakes`), and it gets its own plan if it's
  ever wanted.
- **People off the tailnet.** Tailscale Funnel would reach them, but it carries
  no identity ([Serve docs](https://tailscale.com/kb/1312/serve), "Identity
  headers"), so it would bring back invite links and sessions. That's a later
  plan, if it's ever needed.

## Why not Pi Roam

Pi Roam 1.10.0 was read at
[`dadd9504`](https://github.com/earendil-works/pi/tree/dadd95045c6902b9c05c4f19a0e35bd7c788c553/apps/roam).
It's installed on omarchy. Paths below that start with `apps/roam/` are in that
repository at that commit.

- **Roam's agents bypass bercail's guard.** They run on Durable, not the Pi
  CLI, so none of bercail's Pi extensions load there. Roam doesn't depend on
  `pi-coding-agent`, and its prompt plugin doesn't read `~/.pi/agent`
  (`apps/roam/plugins/prompt/README.md`). A Roam session runs bash as Simon
  with no guard, and today it could run `bercail shep question answer` as
  `panel picker` (`shep/pi/question-cli.ts:285-286`). Only the guard stops
  agents from that (`bstack/pi/extensions/guard.ts:2440`). This holds with or
  without any plugin: bercail-5so76.
- **Roam's owner is weak proof of a person.** Any process of Simon's user can
  ask the server for an owner link (`apps/roam/plugins/sign-in/README.md`,
  "Rules"). With Radius remote access on, Simon's Radius sign-in is let in as
  the owner too (`apps/roam/plugins/radius/README.md`, "Remote access").
- **Radius relays every page in the clear.** TLS ends at Earendil's relay,
  `https://<label>.rdtun.com` (`apps/roam/docs/radius-sharing.md`, "The Pi's
  Radius addresses"), which replays each request to the Pi
  (`apps/roam/plugins/radius/remote-http.ts`).
- **Its API is still moving.** It isn't on npm, and its `/v1` API and names are
  decided upstream (`apps/roam/docs/process.md`, "Who decides").
- **Chord alone would mean a second runtime.** Roam's object runtime is MIT
  (1.10.0 at that commit, 1.11.0 on npm). It brings its own schemas, errors,
  cancellation, service wiring, store and long-running process model, next to
  Effect's versions of the same jobs. Effect already has the HTTP server this
  needs (`effect/http`'s `HttpServer` and `HttpRouter`, and
  `@effect/platform-node`'s `NodeHttpServer`, all installed).

**What bercail takes from Roam:**

- **One side decides.** `grants.json` alone says who sees what. Each request
  reads it again, and revoking is leaving it, as Roam's access report is
  ("the Pi decides, Radius mirrors", `apps/roam/docs/radius-sharing.md`).
- **Access to one item.** A grant is one person on one job, like a role on one
  thing in Roam.
- **Identity from the transport.** Roam trusts the identity a relay vouches
  for, and only for that channel (`apps/roam/docs/radius-sharing.md`,
  "Rule 2"). `bercail share` trusts the identity Tailscale Serve vouches for.
- **Check the `Host` header.** A request whose `Host` isn't the configured
  one is refused, as Roam does against DNS rebinding
  (`apps/roam/plugins/public-address/README.md`).

What it doesn't take: a web sign-in for anyone, invite links, live objects,
plugins, and agents in the page. Simon acts only from the CLI.

## The shape

**Identity.** `tailscale serve` puts HTTPS in front of the server's Unix socket
(`tailscale serve unix:<path>`, in `tailscale serve --help` on 1.104.7). It
adds `Tailscale-User-Login` to each request from the tailnet, including from
people the device is shared with, and strips any copy a client sent
([Serve docs](https://tailscale.com/kb/1312/serve), "Identity headers"). The
server takes that login as the person. There are no tokens, cookies or invites
to keep.

**State.** A folder, `~/.local/state/bercail/share/`, mode 0700, which also
holds the server's socket, `serve.sock`:

- `grants.json`: `{"schema": "bercail.share-grants/v1", "grants": [{"id",
  "login", "repo", "job", "at", "snapshot"}]}`, mode 0600.
- `snapshots/<id>.json`: the report as Simon confirmed it, mode 0600.

In slice 1 only the CLI writes them. It takes a waiting lock with `holdFlock`
(`src/platform/flock.ts`, as `src/commands/config.ts` uses it), re-reads the
file inside the lock, and replaces it with an atomic rename. Without the
`flock` program it refuses, where `config set` goes on unlocked
(`src/commands/config.ts:127-134`). The server only
reads, so a request sees the file before a change or after it, never half of
it.

**What a collaborator sees** is a snapshot of `bercail job report <id> --json`
(new, `bercail.job-report/v1`): the title, status, latest desk report and
`.bercail/description.md`. The report uses the same latest-report logic as
`bercail shep brief` (`src/shep/brief.ts`), and it works for beads ids and
`trail:<n>`, next to `bercail job show`. It doesn't include the desk screen,
cards, verify evidence, other jobs, Brain memories or the private archive.

It's a frozen snapshot on purpose. Reading the report live would show the
person every later comment a desk writes on that job, text nobody looked at
before it went out. It would also break once the worktree holding the
description is gone. To share a newer report, run `share job` again. The
snapshot is a selection of agent-written text, not a redaction: a path or a
name in it shows. So `share job` prints it and waits for Simon's `y` before it
saves anything. It prints control characters other than newline and tab as
visible escapes (`\x1b`), C1 controls and DEL included, so agent text can't hide a line from the screen that
the snapshot keeps. `share comments` prints the same way.

**The CLI:**

```bash
bercail share job app-12 ana@example.com   # prints the report, asks y, saves the snapshot and the grant
bercail share revoke ana@example.com       # every grant of that person
bercail share revoke --job app-12          # every grant on that job
bercail share list [--json]                # grants, by person
bercail share serve                        # the server, in a terminal of Simon's
```

`share job` needs a terminal on both ends and refuses with `PI_CODING_AGENT`
or `BERCAIL_ROLE` set, as `bercail shep pick` does
(`shep/pi/question-cli.ts:625-626`). A faked terminal (`script -qec`) gets past
that, so the guard also refuses agents `share job` and `share serve`, writes
under `~/.local/state/bercail/share/` (added to its protected folders, beside
`shep/`), and `tailscale serve` and `tailscale funnel`, which publish a port.
Shep can propose a share on a planning card, and Simon runs it.

**The server.** `bercail share serve` listens on `serve.sock`. Each request needs `Host` equal to `[share] host` and a `Tailscale-User-Login`
header, then reads `grants.json`. `GET /` lists that person's grants, and
`GET /j/<grant id>` shows one snapshot. Anything else gets 404, and a grant of
someone else gets 404 too. Snapshot text goes out HTML-escaped in a `<pre>`,
not rendered as Markdown. Every answer carries `Cache-Control: no-store`,
`Referrer-Policy: no-referrer`, and a `Content-Security-Policy` that allows no
script.

**Why a socket, not a port.** Tailscale strips a forged login from tailnet
requests, but anything that reaches the server directly can send any header.
A port on `127.0.0.1` is open to every user on omarchy and to containers with
host networking. A socket in a 0700 folder is open only to Simon's user and to
root, which runs `tailscaled`. That's the boundary the rest of bercail already
has. A process of Simon's user can still forge a login. In slice 1 it reads at
most a snapshot Simon chose to share. In slice 2 it could post a comment that
shows under a collaborator's name.

**Reach.** Tailscale node sharing gives one person access to omarchy, and
their requests carry their login. By default a shared-in user can reach other
ports on the machine too, so the tailnet policy must limit them to the HTTPS
port `tailscale serve` uses (unverified). Serving a Unix socket may need root
("Serving a file, directory, or Unix socket requires root", in the same
docs). These are bercail-509tx, settled before the server slice.

**Comments to Shep (slice 2).** The page gets a form. A POST with a matching
`Origin` appends one line, at most 4,000 characters, to `comments.jsonl` under
the same lock. That makes the server a writer, so slice 2 tests the lock. Its
guard rules touch `bstack/pi/extensions/guard.ts`, which is `high_stakes`. One
event file, `share_<comment id>.json` with `schema: "bercail.share/v1"`, goes
to Shep's inbox, as routine events do ([desk events](../shep.md#desk-events)).
Shep's inbox reader needs the new kind (`shep/pi/inbox.ts`, beside
`routineLine`). The event names the person and the job, never the text. The
guard refuses agents `share comments`, so the text reaches Simon, not Shep's
context. Shep's prompt says to tell Simon a comment came, and nothing more.

## The flows

```mermaid
flowchart TB
  simon["Simon, CLI in Herdr"] -->|"share job: print, confirm"| report["bercail job report --json"]
  report --> sources["beads, trails, description.md"]
  simon -->|"grant and snapshot"| store["share folder"]
  guest["Collaborator, device shared"] -->|"HTTPS, login header"| serve["tailscale serve"]
  serve --> server["bercail share serve, serve.sock"]
  server -->|"reads only"| store
  server -.->|"comment, slice 2"| comments["comments.jsonl"]
  server -.->|"event, slice 2"| inbox["Shep's inbox"]
```

A grant's life, drawn by hand, not model-checked:

```mermaid
stateDiagram-v2
  direction TB
  [*] --> Shared: share job, y
  Shared --> Shared: share job again
  Shared --> Revoked: share revoke
  Revoked --> [*]
```

- `Shared`: `share job` printed the report, Simon typed `y`, and the CLI wrote
  the snapshot, then the grant, under the lock.
- `Shared -> Shared`: a new `share job` for the same login and job replaces the
  snapshot. The old one is deleted after the grant points to the new one.
- `Shared -> Revoked`: `share revoke` takes the grant out, and the next
  request gets 404. Its snapshot is deleted after the grant.

**No model check planned.** In slices 1a to 1c only the CLI writes, under a
waiting lock with a re-read inside it, and the server only reads a file that
an atomic rename replaces. Slice 2 adds the server as a second writer of its
own file, under the same lock, with a test for it.

## Slices

Each slice is one desk, blocked by the one before. Slice 1a is blocked by
bercail-vpo1.

### 1a: the job report

bercail-7anrh. `bercail job report <id> --json`, with schema, docs and help.
Done looks like: a test with a stand-in `bd` shows the newest desk report and
not a later Shep or judge note. A test with a stand-in `entire` does the same
for `trail:<n>`. A job whose worktree is gone reports the description as
missing, not as an error.

### 1b: the store, the CLI and the guard

bercail-5e6w8. `share job`, `revoke`, `list`, `[share] host`, and the guard
rules. This slice touches `bstack/pi/extensions/guard.ts`, which is
`high_stakes`. Done looks like:

1. `share job` refuses and writes nothing without a terminal, or with
   `PI_CODING_AGENT` or `BERCAIL_ROLE` set. With a terminal and `y`, it writes
   the report it read once and printed, with no second read, and the grant.
   With anything else it writes nothing. A report with an escape sequence
   prints it as `\x1b`.
2. Both files are 0600 and the folder 0700.
3. With the lock held by the test, `share job` waits. The test writes a grant
   once `share job` is waiting on the lock, then releases it, and `share job`
   lands without losing that grant. Without `flock`, it refuses.
4. `revoke <login>` and `revoke --job <id>` leave only the other grants, and
   the revoked snapshots' files are gone.
5. The guard refuses an agent `share job` (also as
   `script -qec 'bercail share job …'`), `share serve`, a write under the
   share folder, `tailscale serve` and `tailscale funnel`, and lets it run
   `share list`.

### 1c: the server

bercail-iage2. Starts once bercail-509tx is settled. Done looks like:

1. Tests through `HttpRouter.toWebHandler` (`effect/http`), with no socket. They
   refuse a wrong `Host`, a missing login, a login without that grant, and a
   grant revoked between two requests.
2. A report holding `<script>` and a `javascript:` link comes back escaped,
   with the headers above.
3. After a new desk comment on the job, the page still shows the snapshot.
4. A drive in a `bercail sandbox` home: `share serve`, then
   `curl --unix-socket` with a login header, and the snapshot comes back. The
   socket is in the 0700 folder.
5. Simon's step, as a todo: `tailscale serve unix:<socket>`, `[share] host`,
   the tailnet policy rule, and one share with someone.

### 2: comments

bercail-jt8kl. The form, `comments.jsonl`, `share comments <id>`, the inbox
kind and the prompt line. Done looks like: a comment with a bad `Origin` or
over 4,000 characters is refused. Two comments at once both land. The event
file holds the person, the job and the read command, and no text. The guard
refuses an agent `share comments`.

## Choices for Simon

1. **Slices 1a to 1c once bercail-vpo1 is done?** Recommended: yes. Slice 2
   comes after a job or two has been shared.
2. **Your own phone.** The desk read your doubt about Roam on a phone as
   "stay on Herdr" (its Inbox and `bercail shep pick`). Keep that
   (recommended), or add your own login to `share` later. You'd see only
   snapshots you made.
3. **Reach:** collaborators on your tailnet through node sharing only
   (recommended). Funnel, for people off the tailnet, would need invites and
   sessions and its own plan.

## Open questions

- bercail-5so76: Pi Roam sessions on omarchy run bash outside bercail's guard.
  This stands whether or not bercail uses Roam.
- bercail-509tx: node sharing with one person. Check that their login reaches
  the server, a login header they send themselves is replaced, the `Host`
  value is what `[share] host` expects, `tailscale serve unix:` works (and
  whether it needs root), and the tailnet policy keeps them to that one port.
  Settle it before slice 1c.

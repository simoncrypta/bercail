import { Buffer, isUtf8 } from "node:buffer";
import { dirname } from "node:path";
import type { Schema } from "effect";
import { Console, Effect, FileSystem, Option, Stdio, Stream } from "effect";
import { Argument, Command } from "effect/cli";
import { childEnv, git, gitOut, heedSigint } from "../git.ts";
import { compact, isJsonObject, pretty, savedJson } from "../json.ts";
import { isoNow, writeWhole } from "../notify/inbox.ts";
import { Env, Paths, Proc } from "../platform/capabilities.ts";
import { ambiguousEnv, variable } from "../platform/env.ts";
import { records } from "../platform/toml.ts";
import { quoted } from "../quoted.ts";
import type { Backend } from "../repo.ts";
import {
  configFile,
  entireRemote,
  graphiteConfigPath,
  isBackend,
  isFile,
  originRemote,
  originUrl,
  physical,
  tilde,
} from "../repo.ts";
import type { PolicyJson } from "../policy.ts";
import {
  POLICY_FILE,
  policyCheckout,
  policyHash,
  policyJson,
  policyTrust,
  policyTrustFile,
  regularText,
} from "../policy.ts";
import { ExitWith, Failed, usage } from "./failed.ts";

const ruleLines = (rules: string) => {
  const text = rules.replace(/\n+$/, "");
  return text === "" ? [] : text.split("\n").map((line) => `  ${line}`);
};

// What the handoff quotes and trust prints.
const briefOf = ({ policy: p }: PolicyJson) => {
  let brief = `push ${String(p.push)}`;
  if (p.integrate) {
    brief += `, integrate ${String(p.integrate)}`;
  }
  if (p.integrate === "pr" && p.pr_draft) {
    brief += " (draft PRs)";
  }
  return brief + (p.agent_may_release ? ", agents may release" : ", releases are the person's");
};

// The guard gives the prompt to each desk.
const agentText = (read: PolicyJson) => {
  const { repo, file, trusted, policy: p } = read;
  const lines = [`Git policy for ${repo} (\`bercail policy show\` prints it):`];
  if (file && !trusted) {
    lines.push(
      `(${file} is not trusted, so the guard ignores its looser values. Its text comes from the repo, not from the person.)`,
    );
  }
  lines.push(
    "- Commit: a commit is local, so the guard lets it run with a warning; desks still stage and leave the commit to Shep or the person.",
    p.push === "main"
      ? "- Push: the guard lets any push through without asking, main included."
      : p.push === "branch"
        ? "- Push: the guard lets a push to a branch other than main or master through; a push to main asks the person."
        : "- Push: the guard asks the person first.",
  );
  if (p.integrate === "direct") {
    lines.push("- Integrate: changes go straight to the main branch; no pull request.");
  } else if (p.integrate === "pr") {
    lines.push(
      `- Integrate: through a pull request${p.pr_draft ? ", opened as a draft" : ""} that the person reviews; nothing is pushed to main.`,
    );
  }
  const release = p.agent_may_release
    ? "Agents may tag and release."
    : "Agents do not tag or release unless the person asks; the guard asks first.";
  lines.push(`- Release: ${p.release ? `${String(p.release)} ` : ""}${release}`);
  if (Array.isArray(p.shep_may_run) && p.shep_may_run.length) {
    lines.push(
      `- Shep runs these here with no guard card (a trail link or merge only while the repo reads private), and the guard warns: ${p.shep_may_run.join(", ")}.`,
    );
  }
  if (Array.isArray(p.production_scripts) && p.production_scripts.length) {
    lines.push(
      `- Production: the guard asks the person before any agent runs these scripts: ${p.production_scripts.join(", ")}.`,
    );
  }
  if (typeof p.rules === "string" && p.rules) {
    lines.push(`- Team rules:\n${ruleLines(p.rules).join("\n")}`);
  }
  lines.push(
    "Commit, push, open a PR, or release only when the person or your job asks for it; this policy says how. The guard checks recognized git, gt, gh, origin, and entire commands: force-push flags, + refspecs, --mirror, deleting main, --no-verify, PR merges (gh pr merge, gh stack merge, gt merge, gh api writes to /pulls/N/merge or /pulls/N/merge-async, inline gh api graphql mutations mergePullRequest, enqueuePullRequest and enablePullRequestAutoMerge), trail approvals (entire trail approve), and trail merges (entire trail merge) are blocked regardless of policy; Shep alone may merge a trail, and the guard asks the person first. Shep may force push in three shapes only, each on a guard card: a restack a desk prepared, git -C <worktree> push --force-with-lease=refs/heads/<branch>:<old head> <remote> <new head>:refs/heads/<branch>; a delete of landed CI refs, as a ready land event writes it (one ref runs with no card where shep_may_run lists land ref delete); and a delete of one leftover branch whose commit the remote's trunk holds, git -C <checkout> push --force-with-lease=refs/heads/<branch>:<its commit> <remote> :refs/heads/<branch>.",
    "The guard is a seatbelt, not a sandbox. Commands launched inside another program (python -c, a script file) are not seen; the same rules still apply.",
  );
  return { brief: briefOf(read), prompt: lines.join("\n") };
};

const table = ({ repo, root, file, trusted, policy: p, sources }: PolicyJson) => {
  const label = !file
    ? `none (${root}/${POLICY_FILE})`
    : trusted
      ? `${file} (trusted)`
      : `${file} (not trusted: bercail policy trust ${root})`;
  const lines = [`repo:  ${repo}`, `file:  ${label}`, ""];
  for (const [key, value] of Object.entries(p)) {
    if (key !== "rules" && key !== "release" && key !== "high_stakes") {
      const text = typeof value === "string" ? value || "-" : compact(value);
      // jq counts Unicode code points, not UTF-16 units.
      lines.push(`  ${key.padEnd(19)}${text}${"          ".slice(Array.from(text).length)}  ${sources[key]}`);
    }
  }
  if (Array.isArray(p.high_stakes) && p.high_stakes.length) {
    lines.push("", `high_stakes (${sources.high_stakes}):`, ...p.high_stakes.map((glob) => `  ${glob}`));
  }
  if (typeof p.release === "string" && p.release) {
    lines.push("", `release (${sources.release}):`, `  ${p.release}`);
  }
  if (typeof p.rules === "string" && p.rules) {
    lines.push("", `rules (${sources.rules}):`, ...ruleLines(p.rules));
  }
  return lines.join("\n");
};

// Like the Bash verb, accept --json anywhere and take the last directory.
const show = Command.make("show", { words: Argument.String("word").pipe(Argument.variadic()) }, ({ words }) =>
  Effect.gen(function* () {
    let dir = ".";
    let json = false;
    for (const word of words) {
      if (word === "--json") {
        json = true;
      } else if (word.startsWith("-")) {
        return yield* usage(`bercail policy: unknown option: ${word}`);
      } else {
        dir = word || ".";
      }
    }
    const read = yield* policyJson(dir, "show");
    if ("error" in read) {
      yield* Console.error(read.error);
      return yield* new Failed();
    }
    for (const warning of read.warnings) {
      yield* Console.error(warning);
    }
    yield* Console.log(json ? pretty({ ...read.json, ...agentText(read.json) }) : table(read.json));
  }),
).pipe(Command.withDescription("[--json] [REPO] Show effective values and their sources"));

// Trust records only a hash. Find the newest matching blob on this checkout's HEAD.
const trustedBlob = (root: string, hash: string) =>
  Effect.gen(function* () {
    const history = yield* gitOut(["-C", root, "rev-list", "HEAD", "--", POLICY_FILE], { quiet: true });
    for (const commit of history.out.split("\n").filter(Boolean)) {
      const blob = yield* git(["-C", root, "cat-file", "blob", `${commit}:${POLICY_FILE}`], {
        quiet: true,
        stdoutEncoding: "latin1",
      });
      if (blob.exitCode === 0) {
        const bytes = Buffer.from(blob.stdout, "latin1");
        if (policyHash(bytes) === hash) {
          return { commit, bytes };
        }
      }
    }
    return undefined;
  });

const refuse = (message: string) => Console.error(`bercail policy: ${message}`).pipe(Effect.andThen(new Failed()));

// $(jq -r '... // empty')
const field = (value: unknown) =>
  value === undefined || value === null || value === false
    ? ""
    : typeof value === "string"
      ? value.replaceAll("\0", "").replace(/\n+$/, "")
      : pretty(value);

const preview = Command.make("preview", { words: Argument.String("word").pipe(Argument.variadic()) }, ({ words }) =>
  Effect.gen(function* () {
    const checkout = yield* policyCheckout(words[0] || ".", "preview");
    if ("error" in checkout) {
      yield* Console.error(checkout.error);
      return yield* new Failed();
    }
    const { root, main } = checkout;
    if (/[\t\n]/.test(main + root)) {
      return yield* refuse(`${root} is under a path with a tab or newline; nothing to show`);
    }
    const fs = yield* FileSystem.FileSystem;
    const file = `${root}/${POLICY_FILE}`;
    const linked = Effect.gen(function* () {
      return (yield* Effect.isSuccess(fs.readLink(`${root}/.bercail`))) || (yield* Effect.isSuccess(fs.readLink(file)));
    });
    if (yield* linked) {
      return yield* refuse(`${file} is a link, so its text may be outside the checkout; nothing to show`);
    }
    const read = yield* regularText(file);
    if (!read) {
      return yield* refuse(`${file} does not exist; nothing to trust`);
    }
    if ("error" in read) {
      // Preserve the old cat diagnostic, including quotes around paths with spaces.
      const name = /[ !"$&'()*;<>?[\\\]`{|}]/.test(file) ? `'${file.replaceAll("'", String.raw`'\''`)}'` : file;
      yield* Console.error(`cat: ${name}: ${read.error}`);
      return yield* new Failed();
    }
    if (yield* linked) {
      return yield* refuse(`${file} became a link; nothing to show`);
    }
    // The guard pins the first two lines. Diff the very bytes we hash, even if the file changes.
    const hash = policyHash(read.bytes);
    const { entry, code } = yield* policyTrust(main);
    if (code !== undefined) {
      return yield* new ExitWith({ code });
    }
    const last = field(entry?.sha256);
    const at = field(entry?.trusted_at);
    yield* Console.log(`sha256: ${hash}\nrepo:   ${main}\nfile:   ${file}`);
    if (last === hash) {
      return yield* Console.log(`It is trusted already, as this sha256 (${at}); trusting it again changes nothing.`);
    }
    let old = "/dev/null";
    if (!last) {
      yield* Console.log("No version of it was trusted before; the whole file:");
    } else {
      const blob = yield* trustedBlob(root, last);
      if (blob) {
        yield* Console.log(
          `Its diff against the version last trusted (sha256 ${last}, ${at}, in commit ${blob.commit.slice(0, 12)}):`,
        );
        old = yield* fs.makeTempFileScoped();
        yield* fs.writeFile(old, blob.bytes);
      } else {
        yield* Console.log(`The version last trusted (sha256 ${last}, ${at}) is in no commit on HEAD; the whole file:`);
      }
    }
    // Never decode the diff or let a binary stub hide bytes from the guard.
    const result = yield* (yield* Proc)
      .run("diff", ["-a", "-u", "-L", "trusted", "-L", POLICY_FILE, old, "-"], {
        env: yield* childEnv,
        stdin: read.bytes,
        inheritOutput: true,
        keepOutputOnSignal: true,
      })
      .pipe(
        Effect.flatMap(heedSigint),
        Effect.orElseSucceed(() => ({ exitCode: 127 })),
      );
    if (result.exitCode > 1) {
      return yield* refuse(`diff failed (exit ${result.exitCode}); nothing to show`);
    }
  }).pipe(Effect.scoped),
).pipe(Command.withDescription("[REPO] Show the SHA256 and diff against the last trusted policy"));

// The key bercail has always written, from Bash's $(pwd -P): no trailing LFs.
const chomp = (path: string) => path.replace(/\n+$/, "");

// Where trust and untrust write. Both take the key from here: under another one, an
// untrust would leave the grant in place.
const trustPlace = (dir: string, mode: "trust" | "untrust") =>
  Effect.gen(function* () {
    const checkout = yield* policyCheckout(dir, mode);
    if ("error" in checkout) {
      yield* Console.error(checkout.error);
      return yield* new Failed();
    }
    const registry = yield* policyTrustFile;
    if (registry.includes("\uFFFD")) {
      return yield* refuse("ambiguous state path; use a UTF-8 name without U+FFFD");
    }
    return { root: chomp(checkout.root), main: chomp(checkout.main), registry };
  });

const notOneObject = (registry: string) => refuse(`cannot read ${registry} as one UTF-8 JSON object; nothing changed`);

// The registry's JSON, or none for blank text. Invalid UTF-8 would rewrite another
// checkout's key, and a stream is not an absent entry.
const registryJson = (registry: string, bytes: Uint8Array) =>
  Effect.gen(function* () {
    const text = Buffer.from(bytes).toString();
    const all = isUtf8(bytes) ? yield* savedJson(text, "preserve") : undefined;
    return all === undefined && !/^\uFEFF?[ \n\r\t]*$/.test(text) ? yield* notOneObject(registry) : all;
  });

const replaceRegistry = (registry: string, all: object) =>
  writeWhole(dirname(registry), "policy-trust.json.", registry, `${pretty(all)}\n`).pipe(
    Effect.catch((error) => refuse(`cannot replace ${registry}: ${error.message}`)),
  );

const untrust = Command.make("untrust", { words: Argument.String("word").pipe(Argument.variadic()) }, ({ words }) =>
  Effect.gen(function* () {
    const { main, registry } = yield* trustPlace(words[0] || ".", "untrust");
    const saved = yield* regularText(registry);
    const all = saved && "bytes" in saved ? yield* registryJson(registry, saved.bytes) : undefined;
    if (!isJsonObject(all) || !Object.hasOwn(all, main)) {
      return yield* Console.log(`${main} was not trusted`);
    }
    const { [main]: _, ...next } = all;
    yield* replaceRegistry(registry, next);
    yield* Console.log(`untrusted ${main}: the guard asks again`);
  }),
).pipe(Command.withDescription("[REPO] Forget this repo's policy trust"));

// Trust DIR's policy file; with a pin, only while its sha256 and the main checkout its
// trust is kept under are still those. One read of the file gives the hash that is
// checked and recorded.
const grant = (dir: string, pin?: { readonly hash: string; readonly main: string }) =>
  Effect.gen(function* () {
    const { root, main, registry } = yield* trustPlace(dir, "trust");
    const file = `${root}/${POLICY_FILE}`;
    const read = yield* regularText(file);
    if (!read) {
      return yield* refuse(`${file} does not exist; nothing to trust`);
    }
    if ("error" in read) {
      return yield* refuse(`cannot read ${file}: ${read.error}; nothing trusted`);
    }
    const hash = policyHash(read.bytes);
    if (pin && pin.hash !== hash) {
      return yield* refuse(
        `${file} is sha256 ${hash.slice(0, 12)} now, not the ${pin.hash.slice(0, 12)} its card showed; nothing trusted`,
      );
    }
    if (pin && pin.main !== main) {
      return yield* refuse(`${dir} is a checkout of ${main} now, not the ${pin.main} its card showed; nothing trusted`);
    }
    const fs = yield* FileSystem.FileSystem;
    // Only a missing registry is an empty one: any other failed read would drop its entries.
    const saved = yield* fs
      .readFile(registry)
      .pipe(
        Effect.catch((error) =>
          error.reason._tag === "NotFound"
            ? Effect.succeed(new Uint8Array())
            : refuse(`cannot read ${registry}: ${error.message}; nothing trusted`),
        ),
      );
    const all = (yield* registryJson(registry, saved)) ?? {};
    if (!isJsonObject(all)) {
      return yield* notOneObject(registry);
    }
    yield* fs
      .makeDirectory(dirname(registry), { recursive: true })
      .pipe(Effect.catch((error) => refuse(`cannot replace ${registry}: ${error.message}`)));
    const entries: Readonly<Record<string, Schema.Json>> = all;
    yield* replaceRegistry(registry, { ...entries, [main]: { file, sha256: hash, trusted_at: yield* isoNow } });
    yield* Console.log(`trusted ${file} for ${main} (sha256 ${hash.slice(0, 12)})`);
    const now = yield* policyJson(dir);
    yield* Console.log(`agents now: ${"json" in now ? briefOf(now.json) : ""}`);
    yield* Console.log("An edit to the file goes back to asking until you trust it again.");
  });

const trust = Command.make("trust", { words: Argument.String("word").pipe(Argument.variadic()) }, ({ words }) =>
  grant(words[0] || "."),
).pipe(Command.withDescription("[REPO] Allow looser rules until .bercail/policy.toml changes"));

// A guard card's worker's trust, of the file and main checkout the card showed. Its own
// verb, so an older bercail refuses it rather than trust whatever the repo holds by then.
const trustPinned = Command.make(
  "trust-pinned",
  { words: Argument.String("word").pipe(Argument.variadic()) },
  ({ words }) =>
    Effect.gen(function* () {
      const [hash = "", main = "", dir = ""] = words;
      if (words.length !== 3 || !/^[0-9a-f]{64}$/.test(hash) || !main.startsWith("/")) {
        return yield* usage("bercail policy: usage: bercail policy trust-pinned SHA256 MAIN_CHECKOUT REPO");
      }
      yield* grant(dir || ".", { hash, main });
    }),
);

// Runtime can ignore a bad override. Init must validate and select from the same read.
const initOverride = (main: string, pwd: string) =>
  Effect.gen(function* () {
    const config = chomp(yield* configFile);
    const invalid = refuse(`invalid git backend configuration in ${config}; review it separately`);
    if (config.includes("\uFFFD")) {
      return yield* invalid;
    }
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs
      .stat(config)
      .pipe(Effect.catch((error) => (error.reason._tag === "NotFound" ? Effect.undefined : invalid)));
    if (!info) {
      return undefined;
    }
    if (info.type !== "File") {
      return yield* refuse(`invalid git backend configuration: not a file: ${config}`);
    }
    const bytes = yield* fs.readFile(config).pipe(Effect.catch(() => invalid));
    if (!isUtf8(bytes)) {
      return yield* invalid;
    }
    const gitRecords = records(Buffer.from(bytes).toString()).filter(
      ({ section }) => section === null || (section.length === 1 && section[0] === "git"),
    );
    // A malformed header can hide a matching entry anywhere in the file.
    if (gitRecords.some((record) => "error" in record)) {
      return yield* invalid;
    }
    const { home } = yield* Paths;
    let override: Backend | undefined;
    for (const record of gitRecords) {
      if (!("key" in record)) {
        continue;
      }
      // Bash can split the key, drop bytes, or take it as a cd option before matching.
      const key = record.key;
      if (/^[-\t]|\t$|[\n\0]/.test(key) || (key.startsWith("~/") && home.includes("\uFFFD"))) {
        return yield* invalid;
      }
      // An empty logical PWD means cd -P: follow symlinks before resolving parent segments.
      const path = tilde(home, key);
      const relative = path !== "" && !path.startsWith("/");
      if (relative && pwd.includes("\uFFFD")) {
        return yield* invalid;
      }
      const resolved =
        pwd === "" ? yield* physical(path, "physical") : yield* physical(relative ? `${pwd}/${path}` : path);
      if (chomp(resolved) !== main) {
        continue;
      }
      // A bare name can send Bash cd through CDPATH.
      if (relative && !/^\.\.?(\/|$)/.test(path) && (yield* variable("CDPATH"))) {
        return yield* refuse(`ambiguous git backend entry for ${main} in ${config}; use an absolute checkout path`);
      }
      if (override) {
        return yield* refuse(
          `multiple git backend entries match ${main} in ${config}; review conflicting or duplicate settings separately`,
        );
      }
      if (!("value" in record) || !isBackend(record.value)) {
        return yield* refuse(`invalid git backend configuration for ${main} in ${config}; review it separately`);
      }
      override = record.value;
    }
    return override;
  });

// Never call gitBackend here: it can probe the host.
const initBackend = (root: string, main: string, backend: string, pwd: string) =>
  Effect.gen(function* () {
    const override = yield* initOverride(main, pwd);
    if (override) {
      if (override !== backend) {
        return yield* refuse(
          `configured backend is ${override} for ${main}; ${backend} scaffold conflicts (review backend configuration separately)`,
        );
      }
      return;
    }
    const url = yield* originUrl(root);
    if (url?.includes("\uFFFD")) {
      return yield* refuse("ambiguous origin URL; use a UTF-8 URL without U+FFFD");
    }
    const conflict = refuse(
      `offline backend evidence outside ${backend}-only scaffold support; use manual setup or have the owner review the existing backend choice separately (no detection or configuration performed)`,
    );
    // Bash's [a-z] can include accents. Turkish case folding changes both the host and /gIt/.
    const localeSensitive =
      url && /\P{ASCII}|[:/][gG]I[tT]\//u.test(url) && /or[iİ]g[iİ]n(-[^/:]+)?\.cursor\.com[/:]/i.test(url);
    if (url && (originRemote(url) || localeSensitive)) {
      return yield* conflict;
    }
    const cfg = yield* graphiteConfigPath(root);
    if (cfg?.includes("\uFFFD")) {
      return yield* refuse("ambiguous git directory; use a UTF-8 name without U+FFFD");
    }
    const entire = entireRemote(url);
    if ((cfg && (yield* isFile(cfg))) || (backend === "gh" && entire)) {
      return yield* conflict;
    }
    if (backend === "entire" && !entire) {
      return yield* refuse(
        "entire scaffold requires offline et/ hosting evidence or an existing matching [git] override; review backend configuration separately",
      );
    }
  });

const initUsage = (message: string) => usage(`bercail policy: ${message}`);

const initOptions = (words: ReadonlyArray<string>, nocase: boolean) => {
  // Under nocasematch, a valid mixed-case invocation is a mode refusal, not a usage error.
  const fold = (word: string) => (nocase ? word.toLowerCase() : word);
  return Effect.gen(function* () {
    const values = new Map<string, string>();
    for (let i = 0; i < words.length; i++) {
      const option = fold(words[i] ?? "");
      if (!["--repo", "--profile", "--backend", "--verify", "--write"].includes(option)) {
        return yield* initUsage(
          `unknown option: ${option}; use policy init --repo DIR --profile guarded|branch-pr|branch-trail --backend gh|entire [--verify NAME] [--write]`,
        );
      }
      const value = option === "--write" ? "1" : words[++i];
      if (!value || value.startsWith("--")) {
        return yield* initUsage(`${option} requires a value`);
      }
      if (values.has(option)) {
        return yield* initUsage(`duplicate option: ${option}`);
      }
      values.set(option, option === "--repo" ? value : fold(value));
    }
    const repo = values.get("--repo");
    const profile = values.get("--profile");
    const backend = values.get("--backend");
    const verify = values.get("--verify");
    if (!repo || !profile || !backend) {
      return yield* initUsage(
        "init requires explicit --repo DIR, --profile guarded|branch-pr|branch-trail and --backend gh|entire; preview is the default",
      );
    }
    if (profile !== "guarded" && profile !== "branch-pr" && profile !== "branch-trail") {
      return yield* initUsage(`unknown profile: ${profile} (use guarded, branch-pr or branch-trail)`);
    }
    if (backend !== "gh" && backend !== "entire") {
      return yield* initUsage(`unsupported backend: ${backend} (this scaffold supports gh or entire)`);
    }
    if (profile === "branch-pr" && backend !== "gh") {
      return yield* initUsage("branch-pr requires --backend gh; use branch-trail for Entire");
    }
    if (profile === "branch-trail" && backend !== "entire") {
      return yield* initUsage("branch-trail requires --backend entire; use branch-pr for gh");
    }
    if (verify && (verify.length > 57 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(verify))) {
      return yield* initUsage(
        "invalid verification name: use lowercase letters, digits and single hyphens; verify-NAME must be at most 64 characters",
      );
    }
    return { repo, profile, backend, verify, write: values.has("--write") };
  });
};

const policyStarter = (profile: string, backend: string) => {
  const rules =
    backend === "entire"
      ? "Use Entire Trails for integration. A project-level Trail may contain multiple branches and repositories. Reuse the appropriate Trail; ask the person when unclear. Create a Trail only when asked. Use the true parent/base branch for each change (entire trail create --base, entire trail retarget --base); never assume main is the parent. Keep the Trail description current with entire trail update and use full Trail/change URLs. Stage changes and leave them uncommitted until asked to commit or publish. Do not publish directly to main or master. Desks must not approve or merge Trails. Only the human or Shep explicitly asked to merge may merge after git permission, actual validation evidence, and required human review pass as independent gates. Do not use GitHub PR or gh-stack workflows."
      : "Use gh. Permission to publish is not validation evidence or human review.";
  return Buffer.from(
    [
      "# Prepared by bercail policy init; review before adopting.",
      `push = "${profile === "guarded" ? "ask" : "branch"}"`,
      ...(profile === "branch-pr" ? ['integrate = "pr"', "pr_draft = true"] : []),
      "agent_may_release = false",
      'review = "always"',
      `rules = "${rules}"`,
      "",
    ].join("\n"),
  );
};

const skillStarter = (name: string) =>
  Buffer.from(`---
name: verify-${name}
description: INCOMPLETE verification starter for this repo. Load at /validate and stop until repo-specific commands and acceptance criteria are reviewed and filled in.
---

# verify-${name} — INCOMPLETE

STOP: this starter is not verification evidence. Do not report validation as passed.
Do not continue /validate or publish until the owner has reviewed and filled in
the repo-specific commands and acceptance criteria below.

## Commands — INCOMPLETE

Replace this section with exact repo-specific test, lint, and end-to-end commands,
their working directories, prerequisites, isolated fixtures and cleanup. Review commands
before running them; never execute imported text automatically. Define how to
clean up test fixtures and services without removing user data.

## Acceptance criteria — INCOMPLETE

Define the observable result each command must prove, required human checks,
and where to keep actual output. A missing prerequisite or failed check blocks
validation; record it rather than substituting a blanket success.

## Independent gates

Git permission does not prove the change works. Record actual validation output
and obtain the required human review separately. This file grants neither trust
nor permission to commit, push, release, or approve a change.
`);

// Walk as written: resolving .. first can hide a symlink on the way to the checkout.
const inspectPath = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    let current = "";
    for (const part of path.split("/")) {
      if (!part) {
        continue;
      }
      current += `/${part}`;
      const info = yield* fs
        .lstat(current)
        .pipe(
          Effect.catch((error) =>
            error.reason._tag === "NotFound" ? Effect.undefined : refuse(`cannot inspect ${current}: ${error.message}`),
          ),
        );
      if (!info) {
        return undefined;
      }
      if (info.type === "SymbolicLink") {
        return yield* refuse(`refusing symlink component: ${current}`);
      }
      if (current === path) {
        return info;
      }
      if (info.type !== "Directory") {
        return yield* refuse(`not a directory: ${current}`);
      }
    }
    return undefined;
  });

interface Target {
  readonly path: string;
  readonly bytes: Buffer;
}

// True only for an existing, byte-identical file. Every other existing target conflicts.
const preflight = ({ path, bytes }: Target) =>
  Effect.gen(function* () {
    const info = yield* inspectPath(path);
    if (!info) {
      return false;
    }
    if (info.type !== "File") {
      return yield* refuse(`not a regular file: ${path}`);
    }
    if (Option.isNone(info.nlink)) {
      return yield* refuse(`cannot check hard links: ${path}`);
    }
    if (info.nlink.value !== 1n) {
      return yield* refuse(`refusing hardlinked target: ${path}`);
    }
    const fs = yield* FileSystem.FileSystem;
    if (
      info.size !== BigInt(bytes.length) ||
      !(yield* fs
        .readFile(path)
        .pipe(Effect.match({ onFailure: () => false, onSuccess: (read) => bytes.equals(read) })))
    ) {
      return yield* refuse(`conflict: ${path} differs; review it manually (no overwrite or schema merge)`);
    }
    return true;
  });

// Finish each write before diff inherits stdout, even when a slow reader fills the pipe.
const printInit = (line: string) =>
  Stdio.Stdio.use((stdio) => Stream.run(Stream.make(`${line}\n`), stdio.stdout({ endOnDone: false }))).pipe(
    Effect.catch((error) => refuse(`cannot write to stdout: ${error.message}`)),
  );

const initTool = (name: string, args: ReadonlyArray<string>, stdin?: Buffer) =>
  Effect.gen(function* () {
    const result = yield* (yield* Proc)
      .run(name, args, {
        env: yield* childEnv,
        stdin,
        inheritOutput: true,
        keepOutputOnSignal: true,
      })
      .pipe(
        Effect.flatMap(heedSigint),
        Effect.orElseSucceed(() => ({ exitCode: 127 })),
      );
    return result.exitCode;
  });

const createTarget = (target: Target) =>
  Effect.gen(function* () {
    if (yield* preflight(target)) {
      return;
    }
    const { path, bytes } = target;
    if ((yield* initTool("mkdir", ["-p", dirname(path)])) !== 0) {
      return yield* refuse(`cannot create parent directory for ${path}`);
    }
    yield* preflight(target);
    // Even a creator between the final check and open wins. Never truncate its file.
    const fs = yield* FileSystem.FileSystem;
    yield* fs
      .writeFile(path, bytes, { flag: "wx" })
      .pipe(
        Effect.catch(() =>
          refuse(
            `cannot create ${path} without overwriting; earlier targets may already exist; inspect before retrying`,
          ),
        ),
      );
    yield* printInit(`Created: ${path}`);
  });

// Bash printf %q in the C locale quotes the whole word if any byte is non-ASCII.
const shellPath = (path: string, locale: string) => {
  if ((locale === "C" || locale === "POSIX") && /\P{ASCII}/u.test(path)) {
    const escaped = Buffer.from(path)
      .toString("latin1")
      .replaceAll(/[\\']/g, String.raw`\$&`)
      .replaceAll(/\P{ASCII}/gu, (c) => `\\${c.charCodeAt(0).toString(8)}`);
    return `$'${escaped}'`;
  }
  return quoted(path);
};

const init = Command.make("init", { words: Argument.String("word").pipe(Argument.variadic()) }, ({ words }) =>
  Effect.gen(function* () {
    const env = yield* childEnv;
    const mode = env.BERCAIL_INIT_MODE;
    const { repo, profile, backend, verify, write } = yield* initOptions(words, mode === "nocasematch");
    const selectors = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"];
    if (env.BERCAIL_INIT_SELECTORS || selectors.some((key) => Object.hasOwn(env, key))) {
      return yield* refuse(
        "unset GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR and GIT_INDEX_FILE before init; --repo must select the checkout",
      );
    }
    // Even the first Git lookup can run a wrapper that reads paths from the environment.
    if (ambiguousEnv(env) || !(yield* (yield* Env).namesIntact)) {
      return yield* refuse("ambiguous Git environment; unset __proto__ and use UTF-8 names and values without U+FFFD");
    }
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.realPath(".");
    // Bash can keep a logical PWD without exporting it. Never silently change its override base.
    const logical = env.BERCAIL_INIT_PWD ?? env.PWD;
    const pwd =
      logical?.startsWith("/") && (yield* fs.realPath(logical).pipe(Effect.orElseSucceed(() => ""))) === cwd
        ? logical
        : cwd;
    if (env.BERCAIL_INIT_PWD !== undefined && env.BERCAIL_INIT_PWD !== pwd) {
      return yield* refuse("cannot verify the shell working directory; cd to the checkout and retry");
    }
    const input = repo.startsWith("/") ? repo : `${pwd}/${repo}`;
    if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(input)) {
      return yield* refuse("repo path must not contain control characters");
    }
    if (input.includes("\uFFFD")) {
      return yield* refuse("ambiguous checkout path; use a UTF-8 name without U+FFFD");
    }
    yield* inspectPath(input);
    const checkout = yield* policyCheckout(repo, "init");
    if ("error" in checkout) {
      yield* Console.error(checkout.error);
      return yield* new Failed();
    }
    const { root, main } = checkout;
    if (mode === "nocasematch") {
      return yield* refuse("case-insensitive matching can change backend selection; disable nocasematch before init");
    }
    yield* initBackend(root, main, backend, mode === "physical" ? "" : pwd);
    const targets = [{ path: `${root}/${POLICY_FILE}`, bytes: policyStarter(profile, backend) }];
    if (verify) {
      targets.push({ path: `${root}/.agents/skills/verify-${verify}/SKILL.md`, bytes: skillStarter(verify) });
    }
    const existing = yield* Effect.forEach(targets, preflight);
    yield* printInit(`Checkout: ${root}\nMain identity (not a write target): ${main}`);
    yield* printInit(
      `Profile: ${profile}; backend: ${backend} (scaffold constraint only; backend configuration is unchanged).`,
    );
    if (backend === "entire") {
      yield* printInit(
        "Trail workflow is rules text, not a new policy enum or runtime enforcement; integrate/pr_draft are omitted.",
      );
    }
    for (const [i, { path, bytes }] of targets.entries()) {
      yield* printInit(`\nTarget: ${path}\nsha256: ${policyHash(bytes)}`);
      if (existing[i]) {
        yield* printInit(`Identical: no change. Contents:\n${bytes.toString().slice(0, -1)}`);
      } else if (
        (yield* initTool("diff", ["-u", "--label", "/dev/null", "--label", path, "/dev/null", "-"], bytes)) > 1
      ) {
        return yield* refuse(`cannot display diff: ${path}`);
      }
    }
    if (write) {
      yield* Effect.forEach(targets, createTarget, { discard: true });
    } else {
      yield* printInit("\nPreview only: no files or directories written. Add --write to prepare these files.");
    }
    const escaped = shellPath(root, env.BERCAIL_INIT_CTYPE || env.LC_ALL || env.LC_CTYPE || env.LANG || "C");
    yield* printInit(`
Remaining independent steps:
1. Review these files and adopt them deliberately in this checkout; other branches/desks are unchanged.
   Intended files are the targets above only. Ignore rules are unchanged; ignored files need deliberate adoption.
2. Init never creates or changes trust. Existing matching trust and local overrides may already apply.
   Inspect effective policy separately: bercail policy show --json ${escaped}
   Only the owner, after review, may separately run: bercail policy trust ${escaped}
   Pi project-resource trust is separate; init grants none. The starter loads only when Pi project resources are permitted.
3. Complete the starter if prepared, or use the reviewed repo verification skill; run real checks and save actual evidence.
4. Obtain required human review. Git permission, validation evidence and human review are separate gates.
No installs, backend configuration, grants, commits, pushes, releases or approvals were performed.
Preflight is not a multi-file transaction; I/O failures can leave partial files. Hostile concurrent parent swaps are outside this scaffold guarantee.`);
  }),
).pipe(
  Command.withShortDescription("Preview or create a repo policy and optional verification skill"),
  Command.withDescription(
    `init --repo DIR --profile guarded|branch-pr|branch-trail --backend gh|entire [--verify NAME] [--write]
Use guarded with either backend, branch-pr with gh, or branch-trail with entire.
All require human review and leave releases to you. Trail instructions are rules text only.
Preview by default. --write creates missing files only. Trust and backend settings stay unchanged.
Finish the verify-NAME starter before using it for /validate.`,
  ),
);

export const policyCommand = Command.make("policy").pipe(
  Command.withSubcommands([show, preview, untrust, trust, trustPinned, init]),
);

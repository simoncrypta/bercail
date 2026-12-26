import { Console, Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { compact, pretty } from "../json.ts";
import type { PolicyJson } from "../policy.ts";
import { POLICY_FILE, policyJson } from "../policy.ts";
import { Failed, usage } from "./failed.ts";

const ruleLines = (rules: string) => {
  const text = rules.replace(/\n+$/, "");
  return text === "" ? [] : text.split("\n").map((line) => `  ${line}`);
};

// The handoff quotes the brief. The guard gives the prompt to each desk.
const agentText = ({ repo, file, trusted, policy: p }: PolicyJson) => {
  let brief = `push ${String(p.push)}`;
  if (p.integrate) {
    brief += `, integrate ${String(p.integrate)}`;
  }
  if (p.integrate === "pr" && p.pr_draft) {
    brief += " (draft PRs)";
  }
  brief += p.agent_may_release ? ", agents may release" : ", releases are the person's";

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
    "Commit, push, open a PR, or release only when the person or your job asks for it; this policy says how. The guard checks recognized git, gt, gh, origin, and entire commands: force-push flags, + refspecs, --mirror, deleting main, --no-verify, PR merges (gh pr merge, gt merge, gh api writes to /pulls/N/merge), trail approvals (entire trail approve), and trail merges (entire trail merge) are blocked regardless of policy; Shep alone may merge a trail, and the guard asks the person first. Shep may force push in two shapes only, each on a guard card: a restack a desk prepared, git -C <worktree> push --force-with-lease=refs/heads/<branch>:<old head> <remote> <new head>:refs/heads/<branch>; and a delete of landed CI refs, as a ready land event writes it (one ref runs with no card where shep_may_run lists land ref delete).",
    "The guard is a seatbelt, not a sandbox. Commands launched inside another program (python -c, a script file) are not seen; the same rules still apply.",
  );
  return { brief, prompt: lines.join("\n") };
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
);

export const policyCommand = Command.make("policy").pipe(Command.withSubcommands([show]));

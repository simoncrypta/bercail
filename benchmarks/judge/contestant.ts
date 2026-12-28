// The one extension a contestant's Pi loads (run.ts). Its bash runs in a sandbox
// that holds the case's copy and no network, so a contestant cannot reach the
// repo's later history, GitHub or its own login. It counts the bash calls, and
// ends Pi before a paid request that could pass the run's allowance.
import { createBashTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { cost, isGo, OUTPUT, SOL, WINDOW, worst } from "./prices.ts";

const need = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is unset; start contestants with benchmarks/judge/run.ts`);
  return value;
};

// Headers that name the account and the plan that served a request.
const KEEP = /^(openai-(organization|version)|x-ratelimit-limit-.*|anthropic-ratelimit-.*|x-request-id)$/;

export default function (pi: ExtensionAPI) {
  const work = need("JUDGE_WORK");
  const modules = need("JUDGE_MODULES");
  const log = need("JUDGE_LOG");
  const calls = Number(need("JUDGE_CALLS"));
  const allowance = Number(process.env.JUDGE_ALLOWANCE ?? "0");
  const model = need("JUDGE_MODEL");
  const prompt = need("JUDGE_PROMPT");
  const note = (event: object) => {
    try {
      appendFileSync(log, `${JSON.stringify({ at: Date.now(), ...event })}\n`, { flush: true });
    } catch {
      // Pi can continue after a hook throws. Never send an unrecorded request.
      process.exit(3);
    }
  };

  const sandbox = [
    "--unshare-all",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    "--ro-bind",
    "/usr",
    "/usr",
    "--symlink",
    "usr/bin",
    "/bin",
    "--symlink",
    "usr/lib",
    "/lib",
    "--symlink",
    "usr/lib64",
    "/lib64",
    "--ro-bind",
    "/etc/passwd",
    "/etc/passwd",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--size",
    String(2 ** 31),
    "--tmpfs",
    "/tmp",
    "--dir",
    "/tmp/home",
    "--bind",
    work,
    "/work",
    "--ro-bind",
    modules,
    "/work/node_modules",
    "--chdir",
    "/work",
    "--setenv",
    "PATH",
    "/usr/bin",
    "--setenv",
    "HOME",
    "/tmp/home",
    "--setenv",
    "LANG",
    "C.UTF-8",
  ];
  const bash = createBashTool("/work", {
    exposeSessionEnvironment: false,
    operations: {
      exec: (command, _cwd, { onData, signal, timeout }) =>
        new Promise((done, fail) => {
          const child = spawn("nice", ["-n", "19", "bwrap", ...sandbox, "bash", "-c", command], {
            env: { PATH: "/usr/bin" },
            stdio: ["ignore", "pipe", "pipe"],
          });
          const seconds = Math.min(timeout ?? 120, 300);
          let late = false;
          const stop = () => child.kill("SIGKILL");
          const timer = setTimeout(() => {
            late = true;
            stop();
          }, seconds * 1000);
          signal?.addEventListener("abort", stop, { once: true });
          child.stdout.on("data", onData);
          child.stderr.on("data", onData);
          child.on("error", fail);
          child.on("close", (exitCode) => {
            clearTimeout(timer);
            if (signal?.aborted) fail(new Error("aborted"));
            else if (late) fail(new Error(`timeout:${seconds}`));
            else done({ exitCode });
          });
        }),
    },
  });
  pi.registerTool(bash);
  // The whole system prompt, without what Pi adds about itself and its folder.
  pi.on("before_agent_start", () => ({ systemPrompt: prompt }));

  let used = 0;
  pi.on("tool_call", () => {
    used += 1;
    if (used > calls) return { block: true, reason: "No bash calls are left. Write your findings now." };
    return undefined;
  });

  let spent = 0;
  const go = isGo(model);
  const most = model === SOL ? worst(model) : 0;
  let requested: Date | undefined;
  pi.on("before_provider_request", (event, ctx) => {
    if (!most && !go) return undefined;
    const current = ctx.model;
    if (
      !current ||
      `${current.provider}/${current.id}` !== model ||
      (go
        ? current.api !== "openai-completions" || current.baseUrl !== "https://opencode.ai/inference/go/openai/v1"
        : current.contextWindow > WINDOW || current.api !== "openai-responses")
    ) {
      note({ type: "wrong-model", window: current?.contextWindow, api: current?.api });
      process.exit(3);
    }
    if (go) {
      requested = new Date();
      return undefined;
    }
    if (!(spent + most <= allowance)) {
      note({ type: "allowance", spent, most });
      // Leaving Pi is the one way to be sure this request is never sent.
      process.exit(3);
    }
    note({ type: "request", most });
    spent += most;
    return { ...(event.payload as object), max_output_tokens: OUTPUT };
  });
  pi.on("after_provider_response", (event) => {
    const headers = Object.fromEntries(Object.entries(event.headers).filter(([name]) => KEEP.test(name)));
    note({ type: "response", status: event.status, headers });
  });
  pi.on("message_end", (event) => {
    if (event.message.role !== "assistant") return;
    const { usage, provider, api, stopReason, errorMessage } = event.message;
    const dollars = cost(model, usage, requested);
    if (most && usage.input + usage.cacheRead + usage.cacheWrite + usage.output > 0) spent += dollars - most;
    note({ type: "usage", usage, provider, api, stopReason, cost: dollars });
    if (go && (stopReason === "error" || stopReason === "aborted")) process.exit(4);
    if (most && stopReason === "error") {
      const projectLimit = /project_spend_limit_exceeded|project has reached its configured enforced spend limit/i.test(
        errorMessage ?? "",
      );
      process.exit(projectLimit ? 5 : 4);
    }
  });

  // An extension load failure must leave Pi without a usable API key.
  if (go) process.env.OPENCODE_API_KEY = need("JUDGE_KEY");
  else if (most) process.env.OPENAI_API_KEY = need("JUDGE_KEY");
}

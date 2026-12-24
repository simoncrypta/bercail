// bercail root (src/commands/root.ts): one command as root, approved in Omarchy's
// polkit dialog. pkexec, pkcheck, pkaction, omarchy-shell and hc are stand-ins that
// log their words: no dialog ever comes up here, and nothing runs as root.
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { eventLine } from "../shep/pi/inbox.ts";
import { isolate, json, ROOT } from "./shell.ts";

const linuxOnly = test.skipIf(process.platform !== "linux");
const DISMISSED = 'echo "Error executing command as another user: Request dismissed" >&2; exit 126';

// A host whose person approves (pkexec runs PKEXEC in place of the command).
function host(pkexec = "echo done") {
  const shell = isolate();
  const { dir, home, env, stub, run } = shell;
  shell.needNode();
  const log = join(dir, "calls");
  // One line per call, each word in brackets, so its bounds show.
  const logged = (name: string, body: string) =>
    stub(name, `{ printf '${name}'; printf ' [%s]' "$@"; echo; } >>'${log}'\n${body}`);
  logged("pkexec", pkexec);
  logged("pkcheck", "exit 2");
  logged("pkaction", "echo org.example");
  logged("omarchy-shell", "echo ok");
  logged("hc", "");
  Object.assign(env, { HC_TERMINAL_ID: "t9", HC_BIN: join(dir, "bin/hc") });
  const inbox = join(home, ".local/state/bercail/shep/inbox");
  mkdirSync(inbox, { recursive: true });
  const calls = (name: string) =>
    (existsSync(log) ? readFileSync(log, "utf8") : "").split("\n").filter((line) => line.startsWith(`${name} `));
  const root = (
    command: string[],
    opts: Record<string, string> = {},
    flags = ["--issue", "app-1", "--why", "test it"],
  ) => run(["node", join(ROOT, "src/main.ts"), "root", ...flags, "--", ...command], { env: opts });
  return { ...shell, logged, inbox, calls, root, asks: join(home, ".local/state/bercail/root-asks") };
}

linuxOnly("a desk's command runs once approved, and the dialog's reason and pkexec get the same words", (ctx) => {
  const { calls, run, needCompiled } = host("echo out; exit 3");
  needCompiled(ctx);
  const words = ["root", "--issue", "app-1", "--why", "add the printer's rule"];
  expect(run([join(ROOT, "bin/bercail"), ...words, "--", "/usr/bin/id", "-u", "--name"])).toEqual({
    status: 3,
    output: "out\n",
  });
  expect(calls("omarchy-shell")).toEqual([
    "omarchy-shell [omarchy.polkit] [expect] [/usr/bin/id -u --name] [Desk t9, for app-1: add the printer's rule]",
  ]);
  expect(calls("pkexec")).toEqual(["pkexec [--disable-internal-agent] [/usr/bin/id] [-u] [--name]"]);
});

linuxOnly("a no is not asked again: no agent gets a new dialog for ten minutes", () => {
  const { calls, root, asks } = host(DISMISSED);
  const first = root(["/usr/bin/id"]);
  expect(first.status).toBe(1);
  expect(first.output).toMatch(/the person refused it; nothing ran/);
  expect(root(["/usr/bin/true"]).output).toMatch(/refused, not answered or cut off at .*no new one before/);
  expect(root(["/usr/bin/true"], { BERCAIL_ROLE: "shep" }).output).toMatch(/refused, not answered or cut off/);
  expect([calls("pkexec").length, calls("hc").length]).toEqual([1, 0]);
  writeFileSync(join(asks, "declined"), "2026-01-01T00:00:00Z\n");
  root(["/usr/bin/true"]);
  expect(calls("pkexec").length).toBe(2);
});

linuxOnly("a dialog nobody answers goes away, and says that nothing ran", () => {
  const { root, asks } = host("exec sleep 60");
  const got = root(["/usr/bin/id"], { BERCAIL_ROOT_WAIT_MS: "300" });
  expect(got.status).toBe(1);
  expect(got.output).toMatch(/nobody answered the dialog, so it is gone; nothing ran/);
  expect(readdirSync(asks).sort()).toEqual(["declined", "lock"]);
});

linuxOnly("what the dialog could not show plainly, or could change under it, never reaches it", () => {
  const { dir, calls, root, stub } = host();
  stub("mine", "true");
  const flags = (issue: string, why: string) => ["--issue", issue, "--why", why];
  for (const [command, why] of [
    [["/usr/bin/bash"], /runs what it is given/],
    [["/usr/bin/sh", "-c", "id"], /runs what it is given/],
    [["/usr/bin/env", "id"], /runs what it is given/],
    [["/usr/bin/setarch", "x86_64", "id"], /runs what it is given/],
    [["/usr/bin/ld.so", join(dir, "bin/mine")], /runs what it is given/],
    [["mine"], /not root's alone/],
    [[join(dir, "bin/mine")], /not root's alone/],
    [["no-such-program"], /no program no-such-program/],
    [["/usr/bin/id", "a b"], /holds a space/],
    [["/usr/bin/id", ""], /a word is empty/],
    [["/usr/bin/id", "‮abc"], /not ASCII/],
    [["/usr/bin/id", "x".repeat(80)], /cuts the middle out/],
    [[], /name the command/],
  ] as const) {
    const got = root([...command]);
    expect([got.status, got.output], command.join(" ")).toEqual([1, expect.stringMatching(why)]);
  }
  expect(root(["/usr/bin/id"], {}, flags("app-1", " ")).output).toMatch(/--why says/);
  expect(root(["/usr/bin/id"], {}, flags("app-1", "one\ntwo")).output).toMatch(/--why says/);
  expect(root(["/usr/bin/id"], {}, flags("the job", "x")).output).toMatch(/--issue is/);
  expect([...calls("omarchy-shell"), ...calls("pkexec")]).toEqual([]);
});

linuxOnly("with no dialog to approve it in, nothing runs", () => {
  const { calls, root, logged } = host();
  logged("omarchy-shell", 'echo "omarchy-shell is not running" >&2; exit 1');
  expect(root(["/usr/bin/id"]).output).toMatch(/no Omarchy polkit agent answers here/);
  logged("omarchy-shell", "echo ok");
  // A rule that makes this user root unasked.
  logged("pkcheck", "exit 0");
  expect(root(["/usr/bin/id"]).output).toMatch(/with no dialog here/);
  logged("pkcheck", "exit 2");
  logged("pkaction", `echo '  annotation:  org.freedesktop.policykit.exec.path -> ${realpathSync("/usr/bin/id")}'`);
  expect(root(["/usr/bin/id"]).output).toMatch(/its own rules for \/usr\//);
  expect(calls("pkexec")).toEqual([]);
});

linuxOnly("Shep's returns at once, and its worker's one event says what came of it", () => {
  const { calls, root, run, inbox, asks, stub, logged } = host();
  const asked = root(["/usr/bin/id", "-u"], { BERCAIL_ROLE: "shep" });
  expect(asked).toEqual({ status: 0, output: expect.stringMatching(/^Asked, not run: /) });
  expect([calls("pkexec"), readdirSync(inbox)]).toEqual([[], []]);
  const words = [...calls("hc")[0]!.matchAll(/\[(.*?)\]/g)].map(([, word]) => word!);
  const id = words[words.indexOf("--worker") + 1]!;
  expect(words.slice(0, 7)).toEqual([
    "run",
    "--bg",
    "--name",
    `root-ask-${id}`,
    "--outlive-parent",
    "--no-notify",
    "--rm",
  ]);

  // The worker, as hc starts it.
  stub("bercail", `exec node '${join(ROOT, "src/main.ts")}' "$@"`);
  const worker = () => run(words.slice(words.indexOf("--") + 1));
  const event = () => {
    const [name, ...rest] = readdirSync(inbox);
    expect([name, rest]).toEqual([`root-${id}.json`, []]);
    const got = json(join(inbox, name!));
    rmSync(join(inbox, name!));
    return got;
  };
  expect(worker()).toEqual({ status: 0, output: "" });
  expect(calls("omarchy-shell")[0]).toContain("[/usr/bin/id -u] [Shep, for app-1: test it]");
  const ran = event();
  expect(ran).toMatchObject({
    kind: "root",
    event_id: `root:${id}`,
    outcome: "ran",
    exit: 0,
    command: "/usr/bin/id -u",
  });
  expect(readFileSync(ran.log, "utf8")).toBe("done\n");
  expect(eventLine(ran)).toBe(
    `- The root command /usr/bin/id -u, for app-1, ran as root once the person approved it, exit 0; its output is in ${ran.log}. Tell the person in one line. [event root:${id}]`,
  );

  rmSync(join(asks, `${id}.log`));
  logged("pkexec", DISMISSED);
  worker();
  expect(eventLine(event())).toMatch(/was refused by the person in the dialog; nothing ran. Do not ask again/);
  // One that never got to the dialog still reports: here, the no above is recent.
  worker();
  expect(event()).toMatchObject({ outcome: "failed", why: expect.stringMatching(/no new one before/) });
});

linuxOnly("a wait that is cut off asks nobody again, and its dialog keeps the lock while it is up", async () => {
  const { calls, root, start, asks } = host("exec sleep 60");
  const words = ["root", "--issue", "app-1", "--why", "test it", "--", "/usr/bin/id"];
  const child = start(["node", join(ROOT, "src/main.ts"), ...words]);
  await vi.waitFor(() => expect(calls("pkexec").length).toBe(1), 20_000);
  // Only bercail dies: the stand-in for pkexec outlives it.
  child.kill("SIGKILL");
  await once(child, "exit");
  for (const role of ["", "shep"])
    expect(root(["/usr/bin/id"], { BERCAIL_ROLE: role }).output).toMatch(/another root command waits for the person/);
  rmSync(join(asks, "lock"));
  expect(root(["/usr/bin/id"]).output).toMatch(/refused, not answered or cut off/);
  expect(calls("pkexec").length).toBe(1);
});

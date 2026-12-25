import { appendFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { fizzyBoard, homeList, json, read, todo, url, writeJson } from "./todo.ts";

function shep(ctx: TestContext) {
  const shell = todo(ctx);
  shell.needCompiled(ctx);
  shell.stub("hc", `[ "$1" = ls ] || exit 5; echo '{"terminals":[]}'`);
  const command = (...args: string[]) => shell.checked([join(ROOT, "bin/bercail"), "shep", ...args]);
  const board = () => command("board");
  function waiting() {
    const lines = board().split("\nDecisions")[0]!.split("\n");
    return lines.slice(lines.indexOf("Waiting on the person:")).join("\n");
  }
  function trackedApp() {
    shell.twoTargets();
    const app = shell.repoWithIssue();
    writeFileSync(join(shell.state, "shep/repos"), `${app}\n`);
    return app;
  }
  return { ...shell, command, board, waiting, trackedApp };
}

it("shep board groups open todos by target under what waits on the person, then the done ones until Shep marks them done", (ctx) => {
  const { trackedApp, board, waiting, ok, todos, bc, targets, log } = shep(ctx);
  const app = trackedApp();
  ok("route", "--default", "home");
  ok("route", app, "lesentiel");
  ok("add", "Create the tailnet login", "--issue", "app-7", "--repo", app);
  ok("add", "Plug in the Zigbee stick", "--due", "2026-11-20");
  const home = `- todo: Plug in the Zigbee stick · due 2026-11-20 · open in home · ${url}/901`;
  expect(waiting()).toBe(`Waiting on the person:
${home}
- todo for app-7: Create the tailnet login · open in lesentiel · ${url}/900`);

  // The person ticks it off in Basecamp. Shep only has to acknowledge it.
  const items = json(todos);
  items[0].completed = true;
  writeJson(todos, items);
  expect(board().split("\n")).toContain(
    "- todo for app-7: Create the tailnet login · done in lesentiel; continue app-7, then bercail todo done 900",
  );
  ok("done", "900");
  expect(board()).not.toContain("Create the tailnet login");
  expect(read(log)).not.toContain("basecamp todos complete");

  writeFileSync(join(bc, "fail-1111111"), "Access denied");
  expect(waiting()).toBe(`Waiting on the person:
${home}
- todos in lesentiel: basecamp todos list failed: Access denied`);
  writeFileSync(join(bc, "list-object"), "");
  const malformed = board();
  expect(malformed.split("\n")).toContain('- todos in home: basecamp todos list did not return a list: {"todos":[]}');
  expect(malformed).not.toContain("done in");
  writeFileSync(targets, "not json");
  expect(board().split("\n")).toContain(
    `- todos: ${targets} is not the JSON bercail todo writes; fix it, or move it away and add the targets again`,
  );
});

it("todo supersede comments why on the todo and trashes it, never completing it; the board and show say superseded", (ctx) => {
  const { trackedApp, ok, calls, log, ledger, entries, waiting, board, todos } = shep(ctx);
  const app = trackedApp();
  const title = "Create the Access app and DNS record";
  const replacement = "Make a scoped Cloudflare token";
  const reason = "Shep makes them once the token is there";
  ok("route", app, "lesentiel");
  ok("add", title, "--issue", "app-7", "--repo", app);
  ok("add", replacement, "--target", "lesentiel");
  expect(ok("supersede", "900", "--by", `${url}/901`, "--reason", reason)).toBe(
    `superseded in lesentiel: ${title} · ${url}/900`,
  );
  expect(calls()).toContain(
    `basecamp comments create 900 bercail: superseded, not done; replaced by "${replacement}" (${url}/901). ${reason} --account 1234567 --json`,
  );
  expect(calls()).toContain("basecamp todos trash 900 --account 1234567 --json");
  expect(read(log)).not.toContain("todos complete");
  expect(entries().at(-1)).toEqual({
    at: expect.any(String),
    target: "lesentiel",
    backend: "basecamp",
    id: "900",
    title,
    superseded: true,
    by: "901",
    reason,
  });
  expect(waiting()).toBe(`Waiting on the person:
- todo: ${replacement} · open in lesentiel · ${url}/901
- todo for app-7: ${title} · superseded in lesentiel by 901, not done; nothing to do`);
  expect(ok("show", "900").split("\n").slice(1, 4)).toEqual([
    "superseded by 901 in lesentiel",
    `${url}/900`,
    `why: ${reason}`,
  ]);

  ok("supersede", "901", "--reason", "The cf CLI has the full login");
  expect(calls()).toContain(
    "basecamp comments create 901 bercail: superseded, not done. The cf CLI has the full login --account 1234567 --json",
  );
  expect(ok("list", "--target", "lesentiel")).toBe("lesentiel:\n- no open todos");

  // The board keeps supersedes for a week: 900 is eight days old, 901 six.
  const rows = entries().map((entry) => {
    if (entry.superseded) {
      const days = entry.id === "900" ? 8 : 6;
      entry.at = new Date(Date.now() - days * 86_400_000).toISOString().replace(/\.\d+Z$/, "Z");
    }
    return JSON.stringify(entry);
  });
  writeFileSync(ledger, `${rows.join("\n")}\n`);
  expect(waiting()).toBe(`Waiting on the person:
- todo: ${replacement} · superseded in lesentiel, not done; nothing to do`);

  const items = json(todos);
  delete items[1].status;
  writeJson(todos, items);
  expect(waiting()).toBe(`Waiting on the person:
- todo: ${replacement} · open in lesentiel · ${url}/901`);
  ok("done", "901");
  expect(board()).not.toContain(replacement);
  expect(ok("show", "901").split("\n")[1]).toBe("done in lesentiel");
});

it("todo supersede needs a why, refuses a todo the person did, and records nothing when Basecamp fails", (ctx) => {
  const { twoTargets, ok, fail, usage, log, bc, entries, todos } = todo(ctx);
  twoTargets();
  ok("add", "Plug in the Zigbee stick", "--target", "home");
  writeFileSync(log, "");
  for (const args of [
    [],
    ["--reason", "Not-needed", "--by"],
    ["--reason", "--target=lesentiel"],
    ["--by=", "--reason", "Not-needed"],
    ["--reason="],
    ["--reason", "Not-needed", "--target="],
  ]) {
    expect(usage("supersede", "900", ...args)).toBe(
      "bercail todo: usage: bercail todo supersede ID (--by ID | --reason TEXT | both) [--target NAME]",
    );
  }
  expect(read(log)).toBe("");
  expect(fail("supersede", "900", "--by", `${url}/900`)).toBe(
    "bercail todo: --by names the todo itself (900): name the one that replaces it, or give --reason alone",
  );
  expect(read(log)).not.toMatch(/comments create|todos trash/);

  const denyTrash = join(bc, "fail-trash");
  writeFileSync(denyTrash, "");
  expect(fail("supersede", "900", "--reason", "Not needed")).toBe(
    "bercail todo: basecamp todos trash failed: Forbidden",
  );
  expect(entries().filter((entry) => entry.superseded)).toEqual([]);
  unlinkSync(denyTrash);
  writeJson(todos, [{ ...json(todos)[0], completed: true }]);
  writeFileSync(log, "");
  expect(fail("supersede", "900", "--reason", "Not needed")).toBe(
    'bercail todo: "Plug in the Zigbee stick" is done in home: the person did it, so run bercail todo done 900',
  );
  expect(read(log)).not.toMatch(/comments create|todos trash/);
});

it("--target before the todo's id is the target show and supersede use, not the ledger's", (ctx) => {
  const { twoTargets, ok, log } = todo(ctx);
  twoTargets();
  ok("add", "Plug in the Zigbee stick", "--target", "home");
  expect(ok("show", "--target", "lesentiel", "900").split("\n")[1]).toBe("open in lesentiel");
  ok("supersede", "--target", "lesentiel", "900", "--reason", "Not needed");
  expect(read(log)).toMatch(/^basecamp todos trash 900 --account 1234567 /m);
});

it("shep board still lists the open todos over a ledger of thousands of closed ones", (ctx) => {
  const { twoTargets, ok, ledger, board } = shep(ctx);
  twoTargets();
  ok("add", "Plug in the Zigbee stick", "--target", "home");
  const rows = Array.from({ length: 2000 }, (_, i) =>
    JSON.stringify({
      at: "2026-01-01T00:00:00Z",
      target: "home",
      backend: "basecamp",
      id: String(5000 + i),
      done: true,
    }),
  );
  appendFileSync(ledger, `${rows.join("\n")}\n`);
  expect(board().split("\n")).toContain(`- todo: Plug in the Zigbee stick · open in home · ${url}/900`);
});

it("shep board drops a target's todos from its old backend once the target names a Fizzy board", (ctx) => {
  const { board, waiting, ok, basecamp, fizzy } = shep(ctx);
  basecamp();
  fizzy();
  ok("target", "add", "home", homeList);
  ok("add", "Renew the domain", "--target", "home");
  ok("target", "add", "home", fizzyBoard);
  // Basecamp's todo 900 cannot be read or closed on the Fizzy board: no done line that cannot succeed.
  expect(board()).not.toContain("Renew the domain");
  expect(waiting()).toBe("Waiting on the person:\n- nothing");
});

it("shep board reads the lists beside the repos, so a slow bd takes none of a list's time", (ctx) => {
  const { trackedApp, stub, board, dir } = shep(ctx);
  trackedApp();
  stub("basecamp", `touch "${dir}/asked"; echo '{"data":[{"id":1,"title":"Plug it in"}]}'`);
  // bd answers once a list is asked, and else fails.
  stub(
    "bd",
    `[ "$1" = list ] || exit 1
for i in $(seq 100); do [ -e "${dir}/asked" ] && break; sleep 0.05; done
[ -e "${dir}/asked" ] && cat "$PWD/.beads/fake/list.json"`,
  );
  const lines = board().split("\n");
  expect(lines).toContain("- todo: Plug it in · open in home");
  expect(lines).toContainEqual(expect.stringMatching(/^- app-7: Put the HA box on the tailnet/));
});

it("shep board says nothing of todos without a target", (ctx) => {
  const { board, log } = shep(ctx);
  expect(board().split("\nDecisions")[0]).toBe("Waiting on the person:\n- nothing");
  expect(read(log)).not.toMatch(/^basecamp/m);
});

it("shep brief shows a todo comment on its own line, not as the desk's report", (ctx) => {
  const { command, repoWithIssue } = shep(ctx);
  const app = repoWithIssue();
  const link = `todo: "Create the tailnet login" waits on the person in basecamp (home): ${url}/900`;
  writeJson(join(app, ".beads/fake/app-7.comments.json"), [
    { author: "Desk", created_at: "2026-11-15T10:00:00Z", text: "Staged: the tailnet config." },
    { author: "bercail", created_at: "2026-11-15T11:00:00Z", text: `bercail ${link}` },
  ]);
  const brief = command("brief", "app-7", "--repo", app);
  expect(brief.split("\n")).toContain(link);
  expect(brief).toMatch(/^latest report: comment 1 of 2, Desk/m);
});

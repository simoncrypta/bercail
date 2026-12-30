import { appendFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { fizzyBoard, fizzyCard, json, read, todo, writeJson } from "./todo.ts";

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
    const { cards, dir: fz } = shell.twoTargets();
    const app = shell.repoWithIssue();
    writeFileSync(join(shell.state, "shep/repos"), `${app}\n`);
    return { app, cards, fz };
  }
  return { ...shell, command, board, waiting, trackedApp };
}

it("shep board groups open todos by target under what waits on the person, then the done ones until Shep marks them done", (ctx) => {
  const { trackedApp, board, waiting, ok, stub, targets, log } = shep(ctx);
  const { app, cards, fz } = trackedApp();
  ok("route", "--default", "home");
  ok("route", app, "lesentiel");
  ok("add", "Create the tailnet login", "--issue", "app-7", "--repo", app);
  ok("add", "Plug in the Zigbee stick", "--due", "2026-11-20");
  const home = `- todo: Plug in the Zigbee stick · due 2026-11-20 · open in home · ${fizzyCard}/41`;
  expect(waiting()).toBe(`Waiting on the person:
${home}
- todo for app-7: Create the tailnet login · open in lesentiel · ${fizzyCard}/40`);

  // The person closes it in Fizzy. Shep only has to acknowledge it.
  const items = json(cards);
  items[0].closed = true;
  writeJson(cards, items);
  expect(board().split("\n")).toContain(
    "- todo for app-7: Create the tailnet login · done in lesentiel; continue app-7, then bercail todo done 40",
  );
  ok("done", "40");
  expect(board()).not.toContain("Create the tailnet login");
  expect(read(log)).not.toContain("fizzy card close");

  writeFileSync(join(fz, "fail-03fboard2"), "Access denied");
  expect(waiting()).toBe(`Waiting on the person:
${home}
- todos in lesentiel: fizzy card list failed: Access denied`);
  stub("fizzy", `echo '{"ok":true,"data":{"todos":[]}}'`);
  const malformed = board();
  expect(malformed.split("\n")).toContain("- todos in home: fizzy card list did not return a list");
  expect(malformed).not.toContain("done in");
  writeFileSync(targets, "not json");
  expect(board().split("\n")).toContain(
    `- todos: ${targets} is not the JSON bercail todo writes; fix it, or move it away and add the targets again`,
  );
});

it("the board and show say a todo is superseded, for a week, and open again once its card is", (ctx) => {
  const { trackedApp, ok, calls, ledger, entries, waiting, board } = shep(ctx);
  const { app, cards } = trackedApp();
  const title = "Create the Access app and DNS record";
  const replacement = "Make a scoped Cloudflare token";
  const reason = "Shep makes them once the token is there";
  ok("route", app, "lesentiel");
  ok("add", title, "--issue", "app-7", "--repo", app);
  ok("add", replacement, "--target", "lesentiel");
  expect(ok("supersede", "40", "--by", `${fizzyCard}/41`, "--reason", reason)).toBe(
    `superseded in lesentiel: ${title} · ${fizzyCard}/40`,
  );
  expect(entries().at(-1)).toEqual({
    at: expect.any(String),
    target: "lesentiel",
    backend: "fizzy",
    id: "40",
    title,
    superseded: true,
    by: "41",
    reason,
  });
  expect(waiting()).toBe(`Waiting on the person:
- todo: ${replacement} · open in lesentiel · ${fizzyCard}/41
- todo for app-7: ${title} · superseded in lesentiel by 41, not done; nothing to do`);
  expect(ok("show", "40").split("\n").slice(1, 4)).toEqual([
    "superseded by 41 in lesentiel",
    `${fizzyCard}/40`,
    `why: ${reason}`,
  ]);

  ok("supersede", "41", "--reason", "The cf CLI has the full login");
  expect(calls()).toContain(
    "fizzy comment create --card 41 --body=bercail: superseded, not done. The cf CLI has the full login --profile 6102600 --json",
  );
  expect(ok("list", "--target", "lesentiel")).toBe("lesentiel:\n- no open todos");

  // The board keeps supersedes for a week: 40 is eight days old, 41 six.
  const rows = entries().map((entry) => {
    if (entry.superseded) {
      const days = entry.id === "40" ? 8 : 6;
      entry.at = new Date(Date.now() - days * 86_400_000).toISOString().replace(/\.\d+Z$/, "Z");
    }
    return JSON.stringify(entry);
  });
  writeFileSync(ledger, `${rows.join("\n")}\n`);
  expect(waiting()).toBe(`Waiting on the person:
- todo: ${replacement} · superseded in lesentiel, not done; nothing to do`);

  const items = json(cards);
  items[1].closed = false;
  writeJson(cards, items);
  expect(waiting()).toBe(`Waiting on the person:
- todo: ${replacement} · open in lesentiel · ${fizzyCard}/41`);
  ok("done", "41");
  expect(board()).not.toContain(replacement);
  expect(ok("show", "41").split("\n")[1]).toBe("done in lesentiel");
});

it("todo supersede needs a why, refuses a todo the person did, and records nothing when Fizzy fails to close it", (ctx) => {
  const { twoTargets, ok, fail, usage, log, entries } = todo(ctx);
  const { cards, dir } = twoTargets();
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
    expect(usage("supersede", "40", ...args)).toBe(
      "bercail todo: usage: bercail todo supersede ID (--by ID | --reason TEXT | both) [--target NAME]",
    );
  }
  expect(read(log)).toBe("");
  expect(fail("supersede", "40", "--by", `${fizzyCard}/40`)).toBe(
    "bercail todo: --by names the todo itself (40): name the one that replaces it, or give --reason alone",
  );
  expect(read(log)).not.toMatch(/comment create|card close/);

  const denyClose = join(dir, "fail-close");
  writeFileSync(denyClose, "");
  expect(fail("supersede", "40", "--reason", "Not needed")).toBe("bercail todo: fizzy card close failed: Forbidden");
  expect(entries().filter((entry) => entry.superseded)).toEqual([]);
  unlinkSync(denyClose);
  writeJson(cards, [{ ...json(cards)[0], closed: true }]);
  writeFileSync(log, "");
  expect(fail("supersede", "40", "--reason", "Not needed")).toBe(
    'bercail todo: "Plug in the Zigbee stick" is done in home: the person did it, so run bercail todo done 40',
  );
  expect(read(log)).not.toMatch(/comment create|card close/);
});

it("--target before the todo's id is the target show and supersede use, not the ledger's", (ctx) => {
  const { twoTargets, ok } = todo(ctx);
  twoTargets();
  // Another name of home's board, which has the card too.
  ok("target", "add", "work", fizzyBoard);
  ok("add", "Plug in the Zigbee stick", "--target", "home");
  expect(ok("show", "--target", "work", "40").split("\n")[1]).toBe("open in work");
  expect(ok("supersede", "--target", "work", "40", "--reason", "Not needed")).toMatch(/^superseded in work: /);
});

it("shep board still lists the open todos over a ledger of thousands of closed ones", (ctx) => {
  const { twoTargets, ok, ledger, board } = shep(ctx);
  twoTargets();
  ok("add", "Plug in the Zigbee stick", "--target", "home");
  const rows = Array.from({ length: 2000 }, (_, i) =>
    JSON.stringify({
      at: "2026-01-01T00:00:00Z",
      target: "home",
      backend: "fizzy",
      id: String(5000 + i),
      done: true,
    }),
  );
  appendFileSync(ledger, `${rows.join("\n")}\n`);
  expect(board().split("\n")).toContain(`- todo: Plug in the Zigbee stick · open in home · ${fizzyCard}/40`);
});

it("shep board drops a target's todos from its old backend once the target names a Fizzy board", (ctx) => {
  const { board, waiting, ok, ledger, fizzy } = shep(ctx);
  fizzy();
  ok("target", "add", "home", fizzyBoard);
  writeFileSync(ledger, '{"target":"home","backend":"basecamp","id":"900","title":"Renew the domain"}\n');
  // Basecamp's todo 900 cannot be read or closed on the Fizzy board: no done line that cannot succeed.
  expect(board()).not.toContain("Renew the domain");
  expect(waiting()).toBe("Waiting on the person:\n- nothing");
});

it("shep board reads the lists beside the repos, so a slow bd takes none of a list's time", (ctx) => {
  const { trackedApp, stub, board, dir } = shep(ctx);
  trackedApp();
  stub("fizzy", `touch "${dir}/asked"; echo '{"data":[{"number":1,"title":"Plug it in"}]}'`);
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

it("shep board keeps decisions and names the slow review queue when a todo list hangs", (ctx) => {
  const { bercailBoard, repoWithIssue, state, dir, checked, env, stub, calls } = shep(ctx);
  bercailBoard();
  writeFileSync(join(state, "shep/repos"), `${repoWithIssue()}\n`);
  // Neither read can finish before the board stops it. No one opens the FIFO for writing.
  checked(["mkfifo", "home/hold"]);
  stub("fizzy", 'echo "fizzy $*" >>"$LOG"; read -r line <"$HOME/hold"');
  env.REAL_GIT = checked(["sh", "-c", "command -v git"]);
  stub(
    "git",
    `if [ "$3 $4" = "remote -v" ]; then echo "git remote -v" >>"$LOG"; read -r line <"$HOME/hold"; fi
exec "$REAL_GIT" "$@"`,
  );

  const stderr = checked(["bash", "-c", 'exec "$ROOT/bin/bercail" shep board >board'], 124);
  const stdout = read(join(dir, "board"));
  expect(calls()).toContainEqual(expect.stringMatching(/^fizzy card list /));
  expect(calls()).toContain("git remote -v");
  expect(stdout, stderr).toContain("- todos in bercail: fizzy did not answer within 7s");
  expect.soft(stdout, stderr).toContain("\nDecisions:\n- nothing\n");
  expect.soft(stdout, stderr).toMatch(/^Review queue: UNKNOWN .*exceeded 10s/m);
});

it("shep board says nothing of todos without a target", (ctx) => {
  const { waiting, log } = shep(ctx);
  expect(waiting()).toBe("Waiting on the person:\n- nothing");
  expect(read(log)).not.toMatch(/^fizzy/m);
});

it("shep brief shows a todo comment on its own line, not as the desk's report", (ctx) => {
  const { command, repoWithIssue } = shep(ctx);
  const app = repoWithIssue();
  const link = `todo: "Create the tailnet login" waits on the person in fizzy (home): ${fizzyCard}/40`;
  writeJson(join(app, ".beads/fake/app-7.comments.json"), [
    { author: "Desk", created_at: "2026-11-15T10:00:00Z", text: "Staged: the tailnet config." },
    { author: "bercail", created_at: "2026-11-15T11:00:00Z", text: `bercail ${link}` },
  ]);
  const brief = command("brief", "app-7", "--repo", app);
  expect(brief.split("\n")).toContain(link);
  expect(brief).toMatch(/^latest report: comment 1 of 2, Desk/m);
});

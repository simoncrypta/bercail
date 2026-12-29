import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { cli, fizzyBoard, fizzyCard, json, read, todo, url, writeJson } from "./todo.ts";

it("a Fizzy board is a target: add makes a card with the due date on top, list reads open and Not Now cards, done closes it", (ctx) => {
  const { fizzy, targets, calls, entries, ok } = todo(ctx);
  const { cards } = fizzy();
  expect(ok("target", "add", "bercail", `${fizzyBoard}?filter=all`)).toBe(
    `added bercail: fizzy, board "bercail" · ${fizzyBoard}`,
  );
  expect(calls()).toContain("fizzy board show 03fboard1 --profile 6102600 --json");
  expect(json(targets).targets.bercail).toEqual({
    backend: "fizzy",
    account: "6102600",
    board: "03fboard1",
    url: fizzyBoard,
    label: 'board "bercail"',
  });
  ok("route", "--default", "bercail");

  const title = "--create the tailnet login";
  const line = `${title} · due 2026-11-20 · ${fizzyCard}/40`;
  expect(ok("add", "--notes", "Log in at the admin page", "--due", "2026-11-20", "--", title)).toBe(
    `added to bercail: ${line}`,
  );
  expect(calls()).toContain(`fizzy card create --board 03fboard1 --title=${title} --description=Due 2026-11-20`);
  expect(json(cards)[0].description).toBe("Due 2026-11-20\n\nLog in at the admin page");
  ok("add", "Plug in the Zigbee stick");
  // Fizzy moves a card nobody touched to Not Now; it is still not done.
  writeJson(
    cards,
    json(cards).map((card: { number: number }) => (card.number === 41 ? { ...card, lane: "not_now" } : card)),
  );
  expect(ok("list")).toBe(`bercail:
- 40: ${line}
- 41: Plug in the Zigbee stick · ${fizzyCard}/41`);
  expect(calls()).toContain("fizzy card list --board 03fboard1 --indexed-by not_now --all --profile 6102600 --json");
  expect(ok("show", `${fizzyCard}/40`)).toBe(
    `${title}\nopen in bercail · due 2026-11-20\n${fizzyCard}/40\n\nLog in at the admin page`,
  );

  expect(ok("done", "40")).toBe(`done in bercail: ${line}`);
  expect(calls()).toContain("fizzy card close 40 --profile 6102600 --json");
  expect(ok("list")).toBe(`bercail:\n- 41: Plug in the Zigbee stick · ${fizzyCard}/41`);
  expect(ok("done", "41")).toBe(`done in bercail: Plug in the Zigbee stick · ${fizzyCard}/41`);
  expect(ok("list")).toBe("bercail:\n- no open todos");
  expect(entries().map(({ target, backend, id, done }) => [target, backend, id, done])).toEqual([
    ["bercail", "fizzy", "40", undefined],
    ["bercail", "fizzy", "41", undefined],
    ["bercail", "fizzy", "40", true],
    ["bercail", "fizzy", "41", true],
  ]);
});

it.for(["list", "add"])("todo %s from outside home runs Fizzy in HOME", (op, ctx) => {
  const { bercailBoard, env, fizzy, home, stub, ok } = todo(ctx);
  bercailBoard();
  fizzy();
  stub(
    "fizzy",
    `[ . -ef "$HOME" ] || { echo '{"ok":false,"error":"No API token configured"}'; exit 3; }
    exec bash "$ROOT/tests/fixtures/fizzy.sh" "$@"`,
  );
  if (op === "list") {
    env.PATH = `.:${env.PATH}`;
    writeFileSync(join(home, "fizzy"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    expect(ok("list")).toBe("bercail:\n- no open todos");
  } else {
    env.FIZZY_BIN = "./bin/fizzy";
    expect(ok("add", "New step")).toBe(`added to bercail: New step · ${fizzyCard}/40`);
  }
});

it("a bare Fizzy name searches the caller on an empty PATH but not a missing one", (ctx) => {
  const { bercailBoard, checked, dir, env } = todo(ctx);
  bercailBoard();
  env.FIZZY_BIN = "test-fizzy-in-caller";
  writeFileSync(join(dir, env.FIZZY_BIN), `#!/bin/sh\necho '{"data":[]}'\n`, { mode: 0o755 });
  const list = [process.execPath, join(env.ROOT!, "src/main.ts"), "todo", "list", "--", "15"];
  expect(checked(["env", "PATH=", ...list])).toBe("bercail:\n- no open todos");
  expect(checked(["env", "-u", "PATH", ...list], 1)).toBe(
    "bercail todo: fizzy card list failed: cannot run test-fizzy-in-caller",
  );
});

it("a note that only starts with Due and a date keeps its text and sets no due date", (ctx) => {
  const { fizzy, ok } = todo(ctx);
  fizzy();
  ok("target", "add", "bercail", fizzyBoard);
  const notes = "Due 2026-11-20 is the old date; ignore it.";
  ok("add", "Unscheduled", "--target", "bercail", "--notes", notes);
  expect(ok("show", "40")).toBe(`Unscheduled\nopen in bercail\n${fizzyCard}/40\n\n${notes}`);
});

it("supersede on Fizzy comments why on the card, then closes it, and the ledger says superseded, not done", (ctx) => {
  const { fizzy, calls, entries, ok, fail } = todo(ctx);
  const { cards } = fizzy();
  ok("target", "add", "bercail", fizzyBoard);
  ok("route", "--default", "bercail");
  ok("add", "Old step");
  ok("add", "New step");
  expect(ok("supersede", "40", "--by", "41", "--reason", "the plan changed")).toBe(
    `superseded in bercail: Old step · ${fizzyCard}/40`,
  );
  const note = `bercail: superseded, not done; replaced by "New step" (${fizzyCard}/41). the plan changed`;
  const at = calls().indexOf(`fizzy comment create --card 40 --body=${note} --profile 6102600 --json`);
  expect(at).toBeGreaterThan(-1);
  expect(calls().indexOf("fizzy card close 40 --profile 6102600 --json")).toBeGreaterThan(at);
  expect(json(cards)[0]).toMatchObject({ closed: true, comments: [note] });
  expect(ok("show", "40").split("\n").slice(1, 2)).toEqual(["superseded by 41 in bercail"]);
  expect(entries().at(-1)).toMatchObject({ id: "40", superseded: true, by: "41", reason: "the plan changed" });
  // Closed by the supersede, not by the person.
  expect(fail("supersede", "40", "--reason", "again")).toBe(
    'bercail todo: "Old step" is already superseded in bercail',
  );
});

function lostReply(ctx: TestContext, command: string, reply = `printf '%.12s' "$reply"`) {
  const t = todo(ctx);
  t.bercailBoard();
  const { cards } = t.fizzy();
  const url = `${fizzyCard}/7`;
  const added = { target: "bercail", backend: "fizzy", id: "7", url, issue: "app-1" };
  writeFileSync(t.ledger, `${JSON.stringify(added)}\n`);
  writeJson(cards, [{ number: 7, title: "Old step", closed: false, board: { id: "03fboard1" }, url }]);
  t.stub(
    "fizzy",
    `reply=$(bash "$ROOT/tests/fixtures/fizzy.sh" "$@") || exit $?
    if [ "$1 $2" = "${command}" ]; then ${reply}; else printf '%s' "$reply"; fi`,
  );
  return { ...t, cards, added };
}

it.for([0, 6, 7])("a lost Fizzy reply (exit %s) stops a second add of the same card", (status, ctx) => {
  const { cards, added, calls, entries, fail } = lostReply(
    ctx,
    "card create",
    status === 0 ? undefined : `echo '{"ok":false,"error":"EOF"}'; exit ${status}`,
  );
  const message = fail("add", "New step");
  const retry = fail("add", "New step");
  expect(json(cards).map(({ title }: { title: string }) => title)).toEqual(["Old step", "New step"]);
  expect(calls().filter((call) => call.startsWith("fizzy card create "))).toHaveLength(1);
  expect(entries()).toEqual([added]);
  expect(message).toMatch(/card may exist.*check/i);
  expect(retry).toContain(fizzyBoard);
  expect(retry).toContain('bercail todo show ID --target NAME (NAME is "bercail")');
  expect(retry).toMatch(/wait.*only if.*move .*\/todo-adds\/[a-f0-9]+ aside/i);
});

it("a pending Fizzy write can finish after the caller dies and a retry sees an empty board", async (ctx) => {
  const { dir, targets, fizzy, stub, start, fail, calls } = todo(ctx);
  const { cards } = fizzy();
  writeJson(targets, { targets: { "two words": { backend: "fizzy", account: "6102600", board: "03fboard1" } } });
  const args = ["add", "New step", "--target", "two words"];
  stub(
    "fizzy",
    `if mkdir "${dir}/started" 2>/dev/null; then
      while [ -d "${dir}" ] && [ ! -f "${dir}/release" ]; do sleep 0.02; done
    fi
    exec bash "$ROOT/tests/fixtures/fizzy.sh" "$@" > /dev/null`,
  );
  const child = start([...cli, ...args]);
  const exited = once(child, "exit");
  await expect.poll(() => existsSync(join(dir, "started")), { timeout: 20000 }).toBe(true);
  child.kill("SIGKILL");
  expect(await exited).toEqual([null, "SIGKILL"]);
  const retry = fail(...args);
  expect(json(cards)).toEqual([]);
  writeFileSync(join(dir, "release"), "");
  await expect.poll(() => json(cards), { timeout: 20000 }).toHaveLength(1);
  expect(fail(...args)).toContain(fizzyBoard);
  expect(calls().filter((line) => line.startsWith("fizzy card create"))).toHaveLength(1);
  expect(retry).toMatch(/can still finish.*keep the marker/i);
  expect(retry).toContain('bercail todo show ID --target NAME (NAME is "two words")');
});

it("an unclear add follows the board and final description, not the target name or title alone", (ctx) => {
  const { fail, ok, targets, cards, stub } = lostReply(ctx, "card create");
  const board = json(targets).targets.bercail;
  writeJson(targets, { targets: { one: board, alias: board, other: { ...board, board: "03fboard2" } } });
  fail("add", "New step", "--target", "one", "--due", "2027-01-01");
  stub("fizzy", 'exec bash "$ROOT/tests/fixtures/fizzy.sh" "$@"');
  expect(fail("add", "New step", "--notes", "Due 2027-01-01", "--target", "alias")).toContain(fizzyBoard);
  ok("add", "New step", "--target", "other", "--due", "2027-01-01");
  ok("add", "New step", "--target", "one");
  expect(json(cards)).toHaveLength(4);
});

it("add records a successful card reply even when Fizzy omits ok", (ctx) => {
  const { bercailBoard, stub, ok, entries } = todo(ctx);
  bercailBoard();
  stub("fizzy", `echo '{"data":{"number":41,"title":"New step"}}'`);
  expect(ok("add", "New step")).toBe("added to bercail: New step");
  expect(entries()).toMatchObject([{ id: "41", title: "New step" }]);
});

it.for([null, "", "unknown", {}, 1.5])("add never records a missing or unusable card number (%j)", (number, ctx) => {
  const { bercailBoard, stub, ledger, fail } = todo(ctx);
  bercailBoard();
  stub("fizzy", `echo '{"ok":true,"data":{"number":${JSON.stringify(number)}}}'`);
  expect(fail("add", "New step")).toContain("card may exist");
  expect(existsSync(ledger)).toBe(false);
});

it("add keeps the digits of numeric card fields in the ledger, output and issue link", (ctx) => {
  const { bercailBoard, repoWithIssue, stub, ok, calls, ledger } = todo(ctx);
  bercailBoard();
  const repo = repoWithIssue();
  const title = "12345678901234567891";
  const link = "12345678901234567892";
  stub("fizzy", `echo '{"ok":true,"data":{"number":41,"title":${title},"url":${link}}}'`);
  expect(ok("add", "Example", "--repo", repo, "--issue=app-7")).toBe(
    `added to bercail: ${title} · ${link}\nlinked on app-7`,
  );
  expect(read(ledger)).toContain(`"url":${link},"title":${title}`);
  expect(calls().join("\n")).toContain(`"${title}" waits on the person in fizzy (bercail): ${link}`);
});

it("add does not copy invalid UTF-8 from a Fizzy reply to the ledger", (ctx) => {
  const { bercailBoard, stub, fail, ledger } = todo(ctx);
  bercailBoard();
  stub("fizzy", `printf '{"ok":true,"data":{"number":41,"title":"\\377"}}'`);
  expect(fail("add", "Example")).toContain("card may exist");
  expect(existsSync(ledger)).toBe(false);
});

it("add names the confirmed card when the ledger write fails and does not link the issue", (ctx) => {
  const { bercailBoard, repoWithIssue, stub, ledger, fail, calls } = todo(ctx);
  bercailBoard();
  const repo = repoWithIssue();
  stub("fizzy", `mkdir "${ledger}" && echo '{"ok":true,"data":{"number":7,"title":"New step"}}'`);
  expect(fail("add", "New step", "--issue=app-7", "--repo", repo)).toMatch(/card 7 .*bercail.*could not update/);
  expect(calls().join("\n")).not.toContain("bd comment");
});

it("done retries a cut-off Fizzy close reply without closing or creating another card", (ctx) => {
  const { cards, added, calls, entries, fail, ok } = lostReply(ctx, "card close");
  const message = fail("done", "7");
  expect(json(cards)[0].closed).toBe(true);
  expect(entries()).toEqual([added]);

  expect(ok("done", "7")).toBe(`done in bercail: Old step · ${added.url}`);
  expect(calls().filter((call) => /^fizzy card (close|create) /.test(call))).toEqual([
    "fizzy card close 7 --profile 6102600 --json",
  ]);
  expect(entries()).toEqual([
    added,
    {
      at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/),
      target: "bercail",
      backend: "fizzy",
      id: "7",
      done: true,
    },
  ]);
  expect(ok("show", "7")).toBe(`Old step\ndone in bercail\n${added.url}`);
  expect(message).toContain("outcome unknown");
});

it.for([0, 6, 7])(
  "supersede stops on a lost Fizzy comment reply (exit %s) before closing the card or changing the ledger",
  (status, ctx) => {
    const { cards, added, calls, entries, fail } = lostReply(
      ctx,
      "comment create",
      status === 0
        ? undefined
        : `echo '{"ok":false,"code":"api_error","error":"EOF reading response"}'; exit ${status}`,
    );
    const message = fail("supersede", "7", "--reason", "plan changed");
    expect(json(cards)[0]).toMatchObject({ closed: false, comments: ["bercail: superseded, not done. plan changed"] });
    expect(calls().join("\n")).not.toContain("card close");
    expect(entries()).toEqual([added]);
    expect(message).toContain("outcome unknown");
  },
);

it("a lost supersede close reports the posted comment and warns against marking the card done", (ctx) => {
  const { cards, added, entries, fail } = lostReply(ctx, "card close");
  const message = fail("supersede", "7", "--reason", "changed");
  expect(json(cards)[0]).toMatchObject({ closed: true, comments: ["bercail: superseded, not done. changed"] });
  expect(entries()).toEqual([added]);
  expect(message).toMatch(/comment posted.*outcome unknown.*do not .*done/);
});

it("a ledger failure after a confirmed close says the card is closed", (ctx) => {
  const { stub, bercailBoard, fail, ledger } = todo(ctx);
  bercailBoard();
  stub(
    "fizzy",
    `case "$2" in
    show) echo '{"ok":true,"data":{"number":7,"board":{"id":"03fboard1"}}}' ;;
    close) mkdir "${ledger}" && echo '{"ok":true,"data":{}}' ;;
  esac`,
  );
  expect(fail("done", "7")).toContain(`card 7 is closed in bercail, but could not update ${ledger}`);
});

it.for(["add", "done"])(
  "stopping the public todo PID during %s reports uncertainty and leaves no ledger row",
  async (op, ctx) => {
    const { dir, stub, bercailBoard, start, ledger } = todo(ctx);
    bercailBoard();
    stub(
      "fizzy",
      `if [ "$2" = show ]; then echo '{"ok":true,"data":{"number":7,"board":{"id":"03fboard1"}}}'; exit; fi
    : >"${dir}/ready"
    until [ -f "${dir}/release" ]; do sleep 0.02; done
    echo '{"ok":true,"data":{}}'`,
    );
    const child = start([...cli, op, "7"]);
    let output = "";
    child.stdout.on("data", (data: Buffer) => {
      output += data.toString();
    });
    const closed = once(child, "close");
    child.once("exit", () => writeFileSync(join(dir, "release"), ""));
    await expect.poll(() => existsSync(join(dir, "ready")), { timeout: 20_000 }).toBe(true);
    child.kill("SIGTERM");
    const status = await closed;
    expect(existsSync(ledger)).toBe(false);
    expect(output).toContain(op === "add" ? "card may exist" : "outcome unknown");
    expect(status).toEqual([null, "SIGTERM"]);
  },
);

it("a supersede whose comment Fizzy refuses leaves the card open and the ledger unchanged", (ctx) => {
  const { fizzy, calls, entries, ok, fail } = todo(ctx);
  const { cards, dir } = fizzy();
  ok("target", "add", "bercail", fizzyBoard);
  ok("add", "Old step", "--target", "bercail");
  writeFileSync(join(dir, "fail-comment"), "");
  expect(fail("supersede", "40", "--reason", "the plan changed")).toBe(
    "bercail todo: fizzy comment create failed: Forbidden",
  );
  expect(calls().join("\n")).not.toContain("card close");
  expect(json(cards)[0].closed).toBe(false);
  expect(entries()).toHaveLength(1);
});

it("a Fizzy card on another board of the account is refused, so done never closes it", (ctx) => {
  const { fizzy, calls, ok, fail } = todo(ctx);
  const { cards } = fizzy();
  ok("target", "add", "bercail", fizzyBoard);
  writeJson(cards, [
    {
      id: "c7",
      number: 7,
      title: "Ship the product",
      description: "",
      closed: false,
      board: { id: "03fboard2", name: "Product" },
      url: `${fizzyCard}/7`,
    },
  ]);
  expect(fail("done", "7", "--target", "bercail")).toBe(
    'bercail todo: card 7 is on board "Product", not bercail\'s; pass --target with the target of its board',
  );
  expect(calls().join("\n")).not.toContain("card close");
  expect(json(cards)[0].closed).toBe(false);
});

it("a Fizzy card URL from another account is refused, so done never closes this account's card of that number", (ctx) => {
  const { fizzy, calls, ok, fail } = todo(ctx);
  const { cards } = fizzy();
  ok("target", "add", "bercail", fizzyBoard);
  ok("add", "Plug in the Zigbee stick", "--target", "bercail");
  const foreign = "https://app.fizzy.do/9999999/cards/40";
  expect(fail("done", foreign, "--target", "bercail")).toBe(
    `bercail todo: ${foreign} is a card in account 9999999, not in bercail's (6102600); pass --target with the target of its board`,
  );
  expect(fail("supersede", "40", "--by", foreign, "--target", "bercail")).toMatch(/is a card in account 9999999/);
  expect(calls().join("\n")).not.toMatch(/card close|comment create/);
  expect(json(cards)[0].closed).toBe(false);
  // With no default, a card URL as the browser copies it finds the target bercail added it to.
  expect(ok("show", `${fizzyCard}/40?source=copy#comments`).split("\n")[0]).toBe("Plug in the Zigbee stick");
});

it("a todo id bercail added more than once needs --target, so the ledger never picks one", (ctx) => {
  const { fizzy, ledger, calls, ok, fail } = todo(ctx);
  fizzy();
  ok("target", "add", "bercail", fizzyBoard);
  ok("target", "add", "other", "https://app.fizzy.do/6102600/boards/03fboard2");
  ok("add", "Plug in the Zigbee stick", "--target", "bercail");
  // Another account's card 40, which bercail added to that account's target.
  const theirs = "https://app.fizzy.do/7000000/cards/40";
  appendFileSync(
    ledger,
    `{"at":"2026-12-01T00:00:00Z","target":"other","backend":"fizzy","id":"40","url":"${theirs}"}\n`,
  );
  expect(fail("done", "40")).toBe(
    `bercail todo: bercail added several todos with id 40 (bercail: ${fizzyCard}/40, other: ${theirs}): pass --target to act on the one that target holds now`,
  );
  expect(calls().join("\n")).not.toContain("card close");
  expect(ok("done", "40", "--target", "bercail")).toMatch(/^done in bercail: Plug in the Zigbee stick/);
});

it("a target moved from Basecamp to Fizzy does not close the Fizzy card that has the old todo's id", (ctx) => {
  const { fizzy, ledger, calls, ok, fail } = todo(ctx);
  const { cards } = fizzy();
  writeFileSync(ledger, `{"target":"work","backend":"basecamp","id":"900","url":"${url}/900"}\n`);
  ok("target", "add", "work", fizzyBoard);
  writeJson(cards, [
    {
      id: "c900",
      number: 900,
      title: "Ship the release",
      description: "",
      closed: false,
      board: { id: "03fboard1", name: "bercail" },
      url: `${fizzyCard}/900`,
    },
  ]);
  expect(fail("done", "900")).toBe(
    `bercail todo: 900 in work is not the todo bercail added there (${url}/900): work names another list now; pass --target`,
  );
  // bercail added the Fizzy card 900 to work too: two todos, one name.
  appendFileSync(
    ledger,
    `{"at":"2026-12-02T00:00:00Z","target":"work","backend":"fizzy","id":"900","url":"${fizzyCard}/900"}\n`,
  );
  expect(fail("supersede", "900", "--reason", "moved")).toMatch(
    /^bercail todo: bercail added several todos with id 900 \(work: /,
  );
  expect(calls().join("\n")).not.toMatch(/card close|comment create/);
  expect(json(cards)[0].closed).toBe(false);
});

it("done refuses a superseded Fizzy card without closing it again", (ctx) => {
  const { fizzy, calls, entries, ok, fail } = todo(ctx);
  fizzy();
  ok("target", "add", "work", fizzyBoard);
  ok("add", "Old step", "--target", "work");
  ok("supersede", "40", "--reason", "removed from the plan");
  expect(fail("done", "40")).toBe('bercail todo: "Old step" was superseded in work, not done; nothing to do');
  expect(ok("show", "40").split("\n")[1]).toBe("superseded in work");
  expect(entries().filter((entry) => entry.done)).toEqual([]);
  expect(calls().filter((call) => call.startsWith("fizzy card close"))).toHaveLength(1);
});

it("an old Basecamp supersede does not mark a Fizzy card with the same target and id as superseded", (ctx) => {
  const { fizzy, ledger, bercailBoard, ok } = todo(ctx);
  fizzy();
  bercailBoard();
  writeFileSync(ledger, '{"target":"bercail","backend":"basecamp","id":"40","superseded":true}\n');
  ok("add", "Renew the domain");
  expect(ok("show", "40").split("\n")[1]).toBe("open in bercail");
});

it("a ledger bercail cannot read stops show and done before they touch the todo", (ctx) => {
  const { fizzy, ledger, calls, ok, fail } = todo(ctx);
  fizzy();
  ok("target", "add", "work", fizzyBoard);
  ok("route", "--default", "work");
  ok("add", "Old step");
  rmSync(ledger);
  mkdirSync(ledger);
  expect(fail("done", "40").split("\n").at(-1)).toBe(`bercail todo: could not read ${ledger}`);
  expect(calls().join("\n")).not.toContain("card close");
});

it("todo target add keeps no Fizzy target when the name or URL is not one it takes, --create is given, or the board does not answer", (ctx) => {
  const { fizzy, targets, calls, ok, fail, usage } = todo(ctx);
  const { dir } = fizzy();
  const account = "https://app.fizzy.do/6102600";
  expect(fail("target", "add", "bercail", account)).toBe(
    `bercail todo: ${account} is not a Fizzy board: open the board and copy its URL, https://app.fizzy.do/<account>/boards/<board>`,
  );
  expect(fail("target", "add", "bercail", "https://example.com/lists/1")).toBe(
    "bercail todo: no backend knows https://example.com/lists/1; name one with --backend (bercail has: fizzy)",
  );
  expect(fail("target", "add", "config", fizzyBoard)).toBe(
    'bercail todo: "config" is the list [todo] in config.toml names; pick another name',
  );
  expect(fail("target", "add", "Home List", fizzyBoard)).toMatch(/^bercail todo: a target name is 1-32 of a-z 0-9 - _/);
  const message = "bercail todo: --create is no longer supported: pass the URL of an existing list or board";
  expect(usage("target", "add", "bercail", fizzyBoard, "--create", "New")).toBe(message);
  expect(usage("target", "add", "bercail", fizzyBoard, "--create=")).toBe(message);
  expect(usage("target", "add", "bercail", fizzyBoard, "--create=bercail")).toContain(
    "--create is no longer supported",
  );
  expect(calls().join("\n")).not.toMatch(/^fizzy/m);
  expect(fail("target", "add", "bercail", "https://app.fizzy.do/6102600/boards/03fnone")).toBe(
    "bercail todo: fizzy board show failed: Board not found",
  );
  writeFileSync(join(dir, "fail"), 'profile "6102600" not found');
  expect(fail("target", "add", "bercail", fizzyBoard)).toBe(
    'bercail todo: fizzy board show failed: profile "6102600" not found',
  );
  expect(
    calls()
      .filter((call) => call.startsWith("fizzy"))
      .every((call) => call.startsWith("fizzy board show")),
  ).toBe(true);
  expect(ok("target", "list")).toMatch(/^no todo targets yet/);
  expect(() => json(targets)).toThrow();
});

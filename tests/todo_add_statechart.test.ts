// Walk every edge of TodoAdd.tla on the public CLI. Pause the fake on either
// side of its write so a second process can race the first, or survive it.
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { cli, json, read, todo } from "./todo.ts";

const model = join(import.meta.dirname, "statechart/todo-add");
const graph = json(join(model, "graph.json"));
const steps: [number, string, number][] = graph.steps;

it("todo add stops a second writer through a crash and distinguishes an already recorded card", async (ctx) => {
  for (const key of ["spec", "config"]) {
    const hash = createHash("sha256")
      .update(read(join(model, graph[key])))
      .digest("hex");
    expect(hash, "rerun tests/statechart/todo-add/check.sh").toBe(graph[`${key}_sha256`]);
  }
  const unseen = new Set(steps);
  for (const path of ["Refuse", "Stop", "Create Stop", "Create Lost", "Create Finish", "Create Recover"]) {
    const { fizzy, bercailBoard, state, ledger, stub, start, fail, ok, dir, entries } = todo(ctx);
    const { cards } = fizzy();
    bercailBoard();
    const markers = join(state, "todo-adds");
    const files = () => (existsSync(markers) ? readdirSync(markers) : []);
    let at = graph.states.findIndex((s: { start: boolean }) => s.start);
    function step(...actions: string[]) {
      for (const action of actions) {
        const edge = steps.find(([from, name]) => from === at && name === action)!;
        unseen.delete(edge);
        at = edge[2];
      }
      const { marker, recorded, cards: count } = graph.states[at].vars;
      expect(files(), `${path}: ${actions}`).toHaveLength(Number(marker));
      expect(json(cards)).toHaveLength(count);
      expect(existsSync(ledger) ? entries().map((row: { id: string }) => row.id) : []).toEqual(recorded ? ["40"] : []);
    }
    const add = ["add", "New step"];
    const ready = join(dir, "ready");
    const release = join(dir, "release");
    stub(
      "fizzy",
      `
      [ ! -f '${ready}' ] || { touch '${dir}/duplicate'; exit 99; }
      ${path.startsWith("Create") ? 'reply=$(bash "$ROOT/tests/fixtures/fizzy.sh" "$@") || exit $?' : ""}
      : > '${ready}'
      while [ -d '${dir}' ] && [ ! -f '${release}' ]; do sleep 0.02; done
      ${path === "Refuse" ? `echo '{"ok":false,"error":"Forbidden"}'; exit 4` : ""}
      ${path === "Create Lost" ? "exit 6" : `echo "$reply"`}`,
    );
    const child = start([...cli, ...add]);
    const closed = once(child, "close");
    const exited = once(child, "exit");
    let file: string, attempt: string;
    try {
      await expect.poll(() => existsSync(ready), { timeout: 20000 }).toBe(true);
      if (path.startsWith("Create")) step("Claim", "Create");
      else step("Claim");
      file = join(markers, files()[0]!);
      attempt = read(file);
      if (path.endsWith("Stop")) {
        expect(fail(...add)).toMatch(/check/i);
        step("Busy");
        child.kill("SIGKILL");
        await exited;
      }
    } finally {
      writeFileSync(release, "");
    }
    const [code, signal] = await closed;
    if (path === "Refuse") {
      expect(code).toBe(1);
      step("Refuse");
      continue;
    }
    if (path.endsWith("Stop") || path === "Create Lost") {
      if (path === "Create Lost") expect(code).toBe(1);
      else expect(signal).toBe("SIGKILL");
      step("Stop");
      expect(fail(...add)).toMatch(/check/i);
      step("Retry");
    } else {
      expect(code).toBe(0);
      expect(files()).toEqual([]);
      if (path.endsWith("Recover")) {
        // Recreate the crash window with this invocation's actual marker and ledger.
        writeFileSync(file, attempt);
        step("Record");
        expect(fail(...add)).toMatch(/recorded.*40|40.*recorded/i);
        step("Recover");
      } else step("Record", "Finish");
    }
    step("End");
    expect(existsSync(join(dir, "duplicate"))).toBe(false);
    if (path.endsWith("Finish")) {
      stub("fizzy", 'exec bash "$ROOT/tests/fixtures/fizzy.sh" "$@"');
      expect(ok(...add)).toContain("/41");
    }
  }
  expect([...unseen]).toEqual([]);
});

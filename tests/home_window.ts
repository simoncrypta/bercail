import { setImmediate } from "node:timers/promises";
import { vi } from "vite-plus/test";
import layout from "../bercail/layouts/bercail.json" with { type: "json" };
import { all, byId, elementRecord, setHerdr, text } from "./herdr-stub.ts";

// Home and nav share a module within a window, but two windows can answer independently.
export async function homeWindow(cards: () => any[], role: "home" | "decisions" = "home") {
  vi.resetModules();
  // @ts-expect-error Herdr loads this mod as plain JavaScript.
  const { default: Shep, loadDecisions } = await import("../bercail/mods/bercail-shep/main.js");
  vi.stubGlobal("window", { is_window_active: () => true, viewport_size: () => ({ width: 1280, height: 10000 }) });
  vi.stubGlobal("bercailShep", { launched: true });
  type Reply = { accepted: boolean; reason?: string };
  let pending: { request: any; reply: (answer?: Reply) => void } | undefined;
  let sends = 0;
  const result = (data?: unknown) => ({ code: 0, stdout: JSON.stringify(data) ?? "", stderr: "" });
  const herdr = setHerdr({
    layout: structuredClone(layout),
    terminals: [{ address: "t9", state: "live", labels: { "bercail.role": "shep" } }],
    list: { y: 0, view: 1000, laid: [] },
    async exec(cmd, args) {
      const argv = cmd === "hc" && args[0] === "exec" ? args.slice(args.indexOf("--") + 1) : [];
      const op = argv.slice(0, 4).join(" ");
      if (op === "bercail shep question panel") return result({ cards: cards() });
      if (op !== "bercail shep question answer") return result();
      sends++;
      const answer = await new Promise<Reply | undefined>((reply) => {
        pending = { request: JSON.parse(argv[4]), reply };
      });
      pending = undefined;
      return result(answer);
    },
  });
  const cx: any = {
    spawn: (f: any) => f(cx),
    notify: () => {},
    stop_propagation: () => {},
    timer: { every: () => {}, after: (_ms: number, f: () => void) => queueMicrotask(f) },
    focus_handle: () => ({ focus: () => {}, is_focused: () => true }),
  };
  const nav = new Shep();
  nav.init({}, cx);
  herdr.props = { role };
  const view = new Shep();
  view.init({}, cx);
  await setImmediate();

  function draw() {
    herdr.els.length = 0;
    const root = view.render(cx);
    if (role === "decisions") return root; // Clicks don't need the keyboard's visibility check.
    const body = byId(root, "home-body");
    herdr.list.laid = body.kids.map(() => 100);
    for (const child of body.kids) elementRecord(child).on.on_size_change?.({ width: 316, height: 100 }, cx);
    for (const el of all(root)) {
      if (el.id?.startsWith("home-answer-")) el.on.on_size_change?.({ width: 282, height: 32 }, cx);
    }
    return root;
  }
  function press(key: string) {
    vi.setSystemTime(Date.now() + 50);
    elementRecord(nav.render(cx)).on.on_key_down({ key, keystroke: key, is_held: false }, cx);
    vi.setSystemTime(Date.now() + 50);
    elementRecord(nav.render(cx)).on.on_key_up({ key, keystroke: key }, cx);
  }
  draw();
  if (role === "home") press("shift"); // Settle keyboard focus before the first action.
  return {
    async step(input: string | Reply) {
      vi.stubGlobal("herdr", herdr);
      const before = draw();
      if (input === "draw") await loadDecisions();
      else if (input === "disconnect") pending!.reply();
      else if (typeof input !== "string") pending!.reply(input);
      else if (role === "decisions") {
        const id = input === "enter" ? "decision-accept-Q1@1" : `decision-choice-Q1@1-${Number(input) - 1}`;
        const button = byId(before, id);
        const panel = byId(before, "decisions-root");
        button.on["on_mouse_down:left"]?.({}, cx);
        panel.on["on_mouse_down:left"]?.({}, cx);
        button.on.on_click(null, cx);
        panel.on.on_window_mouse_up?.({}, cx);
      } else if (input === "pick") {
        const choice = byId(before, "home-choice-Q1@1-1");
        choice.on["on_mouse_down:left"]({}, cx);
        choice.on.on_click(null, cx);
        elementRecord(before).on.on_window_mouse_up({}, cx);
      } else press(input);
      await setImmediate();
      if (sends > 1) throw Error("more than one request from a single Home window");
      const root = draw();
      const ids: string[] = all(root).flatMap((e) => e.id ?? []);
      return { request: pending?.request, screen: text(root).join(" "), ids };
    },
  };
}

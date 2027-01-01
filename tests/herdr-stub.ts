// The "herdr", "gpui-kit" and "gpui-base" modules a Herdr mod imports, for the mod
// tests (vite.config.ts picks each module's exports). Stateless: every export reads or
// records on globalThis.herdr, which setHerdr stubs for one test, so a mod module
// reloaded by vi.resetModules still meets the test's state.
import { vi } from "vite-plus/test";

type Result = { code: number; stdout: string; stderr: string };

export interface HerdrState {
  // What the herdr exports answer.
  layout?: any;
  spaces?: any;
  focused?: any;
  terminals?: any;
  panes?: any;
  agents?: any;
  machines?: any;
  machineList?: any; // hc machine ls
  props?: any;
  checking?: boolean;
  settings?: any;
  theme?: any; // default: each key reads as its own name
  home?: string;
  window?: any; // herdr's window(); gpui's global window is the test's to stub
  files?: Record<string, string>; // readTextFile by path; absent: null
  shared?: any; // an object makes setShared keep values
  keys?: any; // nextCommand answers these first
  lose?: number; // layout.sets the app takes and never applies
  list?: any; // a ScrollHandle's list, as Herdr lays it out
  // Hooks that replace an export's default answer.
  exec?: (cmd: string, args: string[], opts?: any) => Result | Promise<Result>;
  hc?: (...args: any[]) => Result | Promise<Result>;
  readTextFile?: (path: string) => any;
  nextCommand?: () => Promise<any>;
  openOverlay?: (spec: any) => string;
  // What the mod did.
  calls: [string, any][]; // run, openOverlay, closeOverlay
  execs: any[]; // argv; .on: the machine it ran on (null: here)
  notes: any[];
  els: any[]; // every element record (El), in the order made
  toasts?: string[]; // what Herdr says of a layout command it cannot apply
  order?: any; // setAgentOrder
  watches?: any; // { path, pending }, pending.fire(paths) and .cancel()
  scrolls?: any; // the items scroll_to_item was asked for
  send?: any; // answers a waiting nextCommand
  [key: string]: any;
}

type Watch = Promise<any> & { fire: (paths?: any) => void; cancel: () => void; canceled: boolean };

const h = (): HerdrState => (globalThis as any).herdr;

export function setHerdr(state: Partial<HerdrState> = {}): HerdrState {
  const s: HerdrState = { calls: [], execs: [], notes: [], els: [], ...state };
  vi.stubGlobal("herdr", s);
  return s;
}

// --- herdr ------------------------------------------------------------------

// A layout node by id, depth first.
export function findNode(node: any, id: string): any {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

export const layout = () => structuredClone(h().layout ?? {});
export const run = (name: string, args?: any) => {
  const s = h();
  s.calls.push([name, args]);
  if (name === "layout.set") {
    if ((s.lose ?? 0) > 0) return void s.lose!--;
    s.layout = structuredClone(args.layout);
  }
  if (name === "layout.show" || name === "layout.hide") {
    const node = findNode(s.layout, args.id);
    if (!node) (s.toasts ??= []).push(`${name} failed: no node "${args.id}"`);
    else node.hidden = name === "layout.hide";
  }
  if (name === "layout.select") {
    const stack = findNode(s.layout, args.stack);
    if (stack?.children?.some((c: any) => c.id === args.child)) stack.active = args.child;
    else (s.toasts ??= []).push(`layout.select failed: no child "${args.child}" in "${args.stack}"`);
  }
};
export const spaces = () => h().spaces ?? [];
export const focused = () => h().focused ?? null;
export const terminals = () => h().terminals ?? [];
export const panes = () => h().panes ?? [];
export const agents = () => h().agents ?? [];
export const machines = () => h().machines ?? [];
export const notify = (n: any) => h().notes.push(n);
export const theme = () => h().theme ?? new Proxy({}, { get: (_t, k) => String(k) });
export const props = () => h().props ?? {};
export const checking = () => h().checking ?? false;
export const settings = () => h().settings ?? {};
export const home = () => h().home ?? "/home/me";
export const window = () => h().window ?? { platform: "linux", active: true };
export const shared = (key: string) => h().shared?.[key] ?? null;
export const setShared = (key: string, value: any) => {
  const store = h().shared;
  if (store) store[key] = value;
};
export const setAgentOrder = (order: string[]) => {
  h().order = order;
};
export const openOverlay = (spec: any) => {
  h().calls.push(["openOverlay", spec]);
  return h().openOverlay?.(spec) ?? "o1";
};
export const closeOverlay = (id: string) => {
  h().calls.push(["closeOverlay", id]);
};
export const exec = async (cmd: string, args: string[] = [], opts?: any) => {
  const s = h();
  s.execs.push(Object.defineProperty([cmd, ...args], "on", { value: opts?.on ?? null }));
  return (await s.exec?.(cmd, args, opts)) ?? { code: 1, stdout: "", stderr: "" };
};
export const hc = async (...args: any[]) =>
  (await h().hc?.(...args)) ?? { code: 0, stdout: JSON.stringify({ machines: h().machineList ?? [] }), stderr: "" };
export const readTextFile = async (path: string) => {
  const s = h();
  return s.readTextFile ? s.readTextFile(path) : (s.files?.[path] ?? null);
};
export const watchFolder = (path: string) => {
  let fire!: (paths?: any) => void;
  const pending: Watch = Object.assign(new Promise((resolve) => (fire = resolve)), {
    fire: (paths?: any) => fire(paths),
    canceled: false,
    cancel() {
      pending.canceled = true;
      fire();
    },
  });
  (h().watches ??= []).push({ path, pending });
  return pending;
};
export const nextCommand = () => {
  const s = h();
  if (s.nextCommand) return s.nextCommand();
  if (s.keys?.length) return Promise.resolve(s.keys.shift());
  return new Promise((resolve) => (s.send = resolve));
};

// --- gpui-kit and gpui-base -------------------------------------------------

// An element: what it is, its id and children, its handlers by method (on_mouse_down
// with a button also as on_mouse_down:left) and the arguments of every other method.
export interface El {
  kind: string;
  id?: string;
  kids: any[];
  on: Record<string, any>;
  styles: Record<string, any>;
  input?: any;
}

// Shared by name: a test that reloads a mod (vi.resetModules) gets a second copy of this module.
const RECORD = Symbol.for("bercail.test.gpui.element");

function element(kind: string) {
  const record: El = { kind, kids: [], on: {}, styles: {} };
  h().els.push(record);
  const self: any = new Proxy(record, {
    get(_t, k) {
      if (k === RECORD) return record;
      if (typeof k !== "string" || k === "then") return undefined;
      return (...a: any[]) => {
        if (k === "id") record.id = a[0];
        else if (k === "child") record.kids.push(a[0]);
        else if (k === "children") record.kids.push(...(a[0] ?? []));
        else if (k === "when") {
          if (a[0]) a[1](self);
        } else if (k.startsWith("on_")) {
          record.on[k] = a.at(-1);
          if (typeof a[0] === "string" && a.length > 1) record.on[`${k}:${a[0]}`] = a.at(-1);
        } else record.styles[k] = a;
        return self;
      };
    },
  });
  return self;
}

// The record behind an element, or the value itself (text, null).
export const elementRecord = (node: any): El => node?.[RECORD] ?? node;

export class View {}
export const div = () => element("div");
export const svg = () => element("svg");
export const image = () => element("image");
export const h_flex = () => element("h_flex");
export const v_flex = () => element("v_flex");

// A list as Herdr lays it out (state.list): where it is scrolled (y), its height (view),
// its items' heights in order (laid) and their top margins (mt). scroll_to_item scrolls
// the least that shows the item, and one taller than the list to its top, as Herdr does.
const list = () => (h().list ??= { y: 0, view: 1000, heights: {}, laid: [] });
export const ScrollHandle = {
  new: () => {
    const revealed: number[] = [];
    return {
      revealed,
      offset: () => ({ x: 0, y: list().y }),
      viewport_size: () => ({ width: 300, height: list().view }),
      scroll_to_item: (i: number) => {
        revealed.push(i);
        (h().scrolls ??= []).push(i);
        const L = list();
        const { laid, view, mt = [] } = L;
        const top = laid
          .slice(0, i)
          .reduce((sum: number, x: number, j: number) => sum + (mt[j] ?? 0) + x + 8, mt[i] ?? 0);
        if (top < L.y || laid[i] > view) L.y = top;
        else if (top + laid[i] > L.y + view) L.y = top + laid[i] - view;
      },
    };
  },
};
// A text field's state: its value, its handlers by event, and whether it was focused.
export const InputState = {
  new: (o: { value?: string; placeholder?: string } = {}) => {
    const s: any = { text: o.value ?? "", placeholder: o.placeholder, handlers: {}, focused: false, released: false };
    Object.assign(s, {
      value: () => s.text,
      set_value: (v: string) => (s.text = v),
      focus: () => (s.focused = true),
      release: () => (s.released = true),
      on: (ev: string, f: any) => ((s.handlers[ev] = f), true),
    });
    return s;
  },
};
export const Input = {
  new: (state: any) => {
    const self = element("input");
    elementRecord(self).input = state;
    return self;
  },
};

// --- reading a render -------------------------------------------------------

// Every element under a node, itself first.
export function all(node: any, out: any[] = []): any[] {
  const e = elementRecord(node);
  if (!e || typeof e !== "object") return out;
  out.push(e);
  for (const k of e.kids) all(k, out);
  return out;
}
// The text under a node, depth first: one string per element that holds text.
export function text(node: any, out: string[] = []): string[] {
  const e = elementRecord(node);
  if (e == null || typeof e !== "object") {
    if (e != null) out.push(String(e));
    return out;
  }
  const own = e.kids.filter((k) => typeof k !== "object").join("");
  if (own) out.push(own);
  for (const k of e.kids) if (k && typeof k === "object") text(k, out);
  return out;
}
// The element with this id under a node.
export const byId = (node: any, id: string) => all(node).find((e) => e.id === id);

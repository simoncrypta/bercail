import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
// @ts-expect-error Herdr loads this mod as plain JavaScript.
import Pane, { followsMouse, tomlLines } from "../bercail/mods/bercail-pane/main.js";
// @ts-expect-error Herdr loads this mod as plain JavaScript.
import { tomlLines as deskTomlLines } from "../bercail/mods/bercail-desk/main.js";
// @ts-expect-error Herdr loads this mod as plain JavaScript.
import { followsMouse as shepFollowsMouse, tomlLines as shepTomlLines } from "../bercail/mods/bercail-shep/main.js";
import { byId, elementRecord, setHerdr, text } from "./herdr-stub.ts";

const root = join(import.meta.dirname, "..");
const mod = join(root, "bercail/mods/bercail-pane");
const fixtures = join(import.meta.dirname, "fixtures/focus-follows-mouse");
const configs = readdirSync(fixtures)
  .sort()
  .map((file) => [file, readFileSync(join(fixtures, file), "utf8")] as const);
const enabled = "[layout]\nfocus_follows_mouse = true\n";

async function header(config: string | null, { active = true, focused = false, details = {} } = {}) {
  vi.stubGlobal("window", { is_window_active: () => active });
  const state = setHerdr({
    props: { pane: "p1" },
    panes: [
      { pane: "p1", terminal: "t1", tab: "a", focused, program: null, status: null, ...details },
      { pane: "p2", terminal: "t2", tab: "a" },
      { pane: "p3", terminal: "t3", tab: "b" },
    ],
    files: config === null ? {} : { "/home/me/.config/bercail/config.toml": config },
  });
  const pane = new Pane();
  const tasks: Promise<unknown>[] = [];
  pane.init({}, { spawn: (fn: (cx: { notify: () => void }) => Promise<unknown>) => tasks.push(fn({ notify() {} })) });
  await Promise.all(tasks);
  return { tree: elementRecord(pane.render()), calls: state.calls };
}

it.skipIf(process.platform === "win32")("pane focus config agrees with the shell TOML reader for LF and CRLF", () => {
  for (const eol of ["\n", "\r\n"]) {
    const expected = new Set<boolean>();
    for (const [name, fixture] of configs) {
      const config = fixture.replaceAll("\n", eol);
      const path = join(process.env.HOME!, "focus.toml");
      writeFileSync(path, config);
      const raw = execFileSync(
        "bash",
        ["-c", 'source lib/toml.sh; toml_get "$1" layout focus_follows_mouse || :', "_", path],
        {
          cwd: root,
          encoding: "utf8",
        },
      );
      const cli = raw.trim() === "true";
      expected.add(cli);
      expect(followsMouse(config), name).toBe(cli);
    }
    expect(expected).toEqual(new Set([true, false]));
  }
});

it("the pane, desk and Shep readers agree on layout config", () => {
  for (const [name, config] of configs) {
    expect(deskTomlLines(config), name).toEqual(tomlLines(config));
    expect(shepTomlLines(config), name).toEqual(tomlLines(config));
    expect(shepFollowsMouse(config), name).toBe(followsMouse(config));
  }
});

it("the sheet header shows the branch and lets a zoomed pane return to its tab with pointer focus on", async () => {
  const { tree, calls } = await header(enabled, {
    details: { title: "t1", cwd: "/home/me/work", branch: "topic", zoomed: true, status: "blocked" },
  });
  expect(text(tree)).toEqual(["terminal", "Zoomed · 2 panes", "~/work · topic", "Needs you"]);
  const stop = vi.fn();
  byId(tree, "ph-zoomed-p1").on.on_click({}, { stop_propagation: stop });
  expect(stop).toHaveBeenCalledOnce();
  expect(calls).toEqual([["pane.zoom", { pane: "p1" }]]);
});

it("the sheet header leaves the program background visible and contrasts its title without pointer focus", async () => {
  for (const [background, ink] of [
    ["#ffffff", "#000000"],
    ["#000000", "#ffffff"],
  ]) {
    const { tree } = await header(null, { details: { title: "editor", program_background: background } });
    expect(tree.styles.bg).toBeUndefined();
    const title = elementRecord(tree.kids[0]);
    expect(text(title)).toEqual(["editor"]);
    expect(title.styles.text_color).toEqual([ink]);
  }
});

it("the header does not listen for pointer movement when focus follows mouse is off", async () => {
  for (const config of [null, "[layout]\nfocus_follows_mouse = false\n"]) {
    const { tree, calls } = await header(config);
    expect(tree.kind).toBe("h_flex");
    expect(tree.kids.some((child) => typeof child !== "string" && elementRecord(child).on.on_mouse_move)).toBe(false);
    expect(calls).toEqual([]);
  }
});

it("a move focuses only an unfocused pane in the active window", async () => {
  for (const [options, expected] of [
    [{}, [["pane.focus", { pane: "p1" }]]],
    [{ focused: true }, []],
    [{ active: false }, []],
  ] as const) {
    const { tree, calls } = await header(enabled, options);
    const children = tree.kids.filter((child) => typeof child !== "string").map(elementRecord);
    const layer = children.find((child) => child.on.on_mouse_move);
    expect(children.some((child) => child.kind === "h_flex")).toBe(true);
    expect(layer).toBeDefined();
    const after = vi.fn();
    layer!.on.on_hover(true);
    layer!.on.on_mouse_move({}, { timer: { after } });
    expect(after).not.toHaveBeenCalled();
    expect(calls).toEqual(expected);
  }
});

it("the vendored follow.js matches its commit record and ships both licenses", () => {
  const upstream = readFileSync(join(mod, "UPSTREAM.md"), "utf8");
  const deps: { name: string; known: string }[] = JSON.parse(readFileSync(join(root, "lib/deps.json"), "utf8"));
  const known = deps.find(({ name }) => name === "herdr-focus-to-hover")?.known;
  const sha = createHash("sha256")
    .update(readFileSync(join(mod, "follow.js")))
    .digest("hex");

  expect(known).toMatch(/^[0-9a-f]{40}$/);
  expect(upstream.match(/^- Commit: (\S+)/m)?.[1]).toBe(known);
  expect(upstream.match(/^- follow\.js sha256: (\S+)/m)?.[1]).toBe(sha);
  expect(readFileSync(join(mod, "LICENSE"), "utf8")).toMatch(/^MIT License\s+Copyright \(c\) 2026 Jankees van Woezik/m);
  expect(readFileSync(join(mod, "LICENSE-APACHE"))).toEqual(readFileSync(join(root, "bercail/herdr-keys/LICENSE")));
});

it("the vendored follow.js only imports UI and pane APIs and runs pane.focus", () => {
  const source = readFileSync(join(mod, "follow.js"), "utf8");
  expect(source.match(/^\s*import\b.+$/gm)).toEqual([
    'import { div } from "gpui-kit";',
    'import { panes, run } from "herdr";',
  ]);
  expect(new Set(source.match(/\brun\([^,)]*/g))).toEqual(new Set(['run("pane.focus"']));
  expect(source).not.toMatch(/\b(exec|hc|fetch|readTextFile|writeTextFile|openOverlay|send)\b|\bimport\(/);
});

it("the shipped layout frames its active tab with the bercail-pane header", () => {
  const layout = JSON.parse(readFileSync(join(root, "bercail/layouts/bercail.json"), "utf8"));
  const headers: string[] = [];
  JSON.stringify(layout, (_key, value) => {
    if (value?.content?.tab === "active") headers.push(value.content.pane.header.content.mod);
    return value;
  });
  expect(headers).toEqual(["bercail-pane"]);
});

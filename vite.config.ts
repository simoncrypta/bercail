import { fileURLToPath } from "node:url";
import { defineConfig, normalizePath } from "vite-plus";

// Vendored byte for byte, kept diffable against upstream: pstack's statechart skill
// (skills/statechart/UPSTREAM.md), pi-emphasis (bstack/pi/extensions/pi-emphasis/UPSTREAM.md)
// and mdream (bstack/pi/extensions/mdream/UPSTREAM.md).
// bercail's own scripts beside them are checked.
const UPSTREAM_COPIES = [
  "skills/statechart/scripts/backends/**",
  "skills/statechart/scripts/frontends/**",
  "skills/statechart/scripts/passes/**",
  "skills/statechart/scripts/lean/**",
  "skills/statechart/scripts/{ir,janitor,kill,pipeline,run,statechart,worker}.ts",
  "bstack/pi/extensions/pi-emphasis/**",
  "bstack/pi/extensions/mdream/dist/**",
];

const PLATFORM_ONLY =
  "only src/platform/ may branch on the OS or start a process: use a capability (src/platform/capabilities.ts)";

// One implementation, but a mod still has to import each API from the right module.
const herdrExports: Record<string, string> = {
  herdr:
    "agents, checking, closeOverlay, exec, focused, hc, home, layout, machines, nextCommand, notify, openOverlay, panes, props, readTextFile, run, setAgentOrder, setShared, settings, shared, spaces, terminals, theme, watchFolder, window",
  "gpui-kit": "View, div, image, svg",
  "gpui-base": "Input, InputState, ScrollHandle, h_flex, v_flex",
};
const herdrTestPrefix = "\0bercail-test:";
const herdrStub = normalizePath(fileURLToPath(new URL("tests/herdr-stub.ts", import.meta.url)));

export default defineConfig({
  plugins: [
    {
      name: "bercail-herdr-test-stubs",
      apply: (_config, { mode }) => mode === "test",
      resolveId: (id) => (Object.hasOwn(herdrExports, id) ? herdrTestPrefix + id : null),
      load: (id) =>
        id.startsWith(herdrTestPrefix)
          ? `export { ${herdrExports[id.slice(herdrTestPrefix.length)]} } from ${JSON.stringify(herdrStub)};`
          : null,
    },
  ],
  fmt: {
    printWidth: 120,
    ignorePatterns: [
      // TS and JS only: prose, data and CI files keep their hand layout.
      "**/*.astro",
      "**/*.md",
      "**/*.json",
      "**/*.jsonc",
      "**/*.yaml",
      "**/*.yml",
      "**/*.toml",
      // Copies of Herdr's own mods (mod.json `cloned_from`): kept diffable against upstream.
      "bercail/mods/bercail-agents/**",
      "bercail/mods/bercail-spaces/**",
      "bercail/mods/bercail-pane/**",
      // Written by `entire enable --agent pi` and overwritten on each install: not ours to format.
      ".pi/extensions/entire/**",
      // The tracker's GNU fixtures: excerpts of ftp.gnu.org's listings, kept in the server's layout.
      "tests/fixtures/deps/ftp.gnu.org/**",
      ...UPSTREAM_COPIES,
    ],
  },
  lint: {
    // The Herdr mods get their own pass (tests/lint.sh): the jsconfig.json that
    // `herdr-app check` writes beside a mod would type-check it here and not in CI.
    // Entire's generated Pi extension is overwritten on each install, so it is not ours to lint.
    // The site's cf configs import cf and wrangler from site/'s own package, which CI's lint does
    // not install; cf build checks them.
    ignorePatterns: [
      "bercail/mods/**",
      ".pi/extensions/entire/**",
      "site/cloudflare.config.ts",
      "site/wrangler.config.ts",
      ...UPSTREAM_COPIES,
    ],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    // The compiled bercail asks src/platform/ for anything that differs by OS.
    overrides: [
      {
        files: ["src/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              paths: [
                { name: "child_process", message: PLATFORM_ONLY },
                { name: "node:child_process", message: PLATFORM_ONLY },
                { name: "effect/process", message: PLATFORM_ONLY },
                { name: "os", importNames: ["platform"], message: PLATFORM_ONLY },
                { name: "node:os", importNames: ["platform"], message: PLATFORM_ONLY },
                { name: "process", importNames: ["platform"], message: PLATFORM_ONLY },
                { name: "node:process", importNames: ["platform"], message: PLATFORM_ONLY },
              ],
            },
          ],
          "no-restricted-properties": [
            "error",
            { object: "process", property: "platform", message: PLATFORM_ONLY },
            { object: "os", property: "platform", message: PLATFORM_ONLY },
          ],
        },
      },
      { files: ["src/platform/**"], rules: { "no-restricted-imports": "off", "no-restricted-properties": "off" } },
    ],
    options: { typeAware: true, typeCheck: true },
  },
  // The TypeScript unit tests. The shell tests and the live proofs are bats (tests/run.sh).
  test: {
    // Flat: tests/plan.sh deals these files to CI's shards by the same glob.
    include: ["tests/*.test.ts"],
    globalSetup: ["tests/queue.ts"],
    setupFiles: ["tests/setup.ts"],
    // A guard against a hung test, not a speed check: a test that took 5 s on
    // one CI run took 30 s on another, on a shard crowded by the land card files.
    testTimeout: 120_000,
    unstubEnvs: true,
    unstubGlobals: true,
  },
});

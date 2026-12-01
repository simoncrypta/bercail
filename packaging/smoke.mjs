// The release smoke (release.yml), the same on every OS: the bercail on PATH
// answers `version` when spawned directly, as a Herdr mod's exec does, and
// when hc run starts it, as a desk does. On Windows, where bercail.exe is
// all there is, `doctor` too: it reads this host's folders, PATH and
// config.toml, and with no Herdr on the runner it may fail, but it must print
// its whole report, through the line that ends it. Elsewhere bin/bercail runs
// bash's doctor, which CI tests. On macOS, first: the bash both find is
// macOS's own 3.2, so bercail ran on the bash it brings.
//   node packaging/smoke.mjs "bercail <version> windows-x64"
import { spawnSync } from "node:child_process";

const expected = process.argv[2];
const header = `bercail doctor (v${expected.split(" ")[1]})`;
const bash = ["/bin/sh", "-c", 'command -v bash && bash -c "echo \\$BASH_VERSION"'];
const oldBash = (status, out) => status === 0 && /(^|\n)\/bin\/bash\r?\n3\.2\./.test(out);
const runs = [
  ...(/ darwin-(arm64|x64)$/.test(expected)
    ? [
        [bash, oldBash],
        [["hc", "run", "--", ...bash], oldBash],
      ]
    : []),
  [["bercail", "version"], (status, out) => status === 0 && out.includes(expected)],
  // No --rm: hc 0.1.22 prints nothing for a run it removes at once.
  [["hc", "run", "--", "bercail", "version"], (status, out) => status === 0 && out.includes(expected)],
  ...(expected.endsWith(" windows-x64")
    ? [
        [
          ["bercail", "doctor"],
          (status, out) =>
            (status === 0 || status === 1) && out.startsWith(header) && out.endsWith("not in this build yet"),
        ],
      ]
    : []),
];
let failed = false;
for (const [[command, ...args], passes] of runs) {
  const run = spawnSync(command, args, { encoding: "utf8", timeout: 120_000 });
  const out = `${run.stdout ?? ""}${run.stderr ?? ""}`.trim() || String(run.error ?? "(no output)");
  const ok = passes(run.status, out);
  console.log(`${ok ? "ok" : "FAILED"}  ${command} ${args.join(" ")}\n${out}`);
  failed ||= !ok;
}
process.exitCode = failed ? 1 : 0;

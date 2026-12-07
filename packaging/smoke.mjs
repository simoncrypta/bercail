// The release smoke (release.yml), the same on every OS: the bercail on PATH
// answers `version` when spawned directly, as a Herdr mod's exec does, and
// when hc run starts it, as a desk does. On Windows and Linux, where `bercail
// doctor` is the compiled bercail the release brings, `doctor` too: it reads
// this host's folders, PATH and config.toml, and with no Herdr on the runner it
// may fail, but it must print its whole report, from its header through the
// line that ends it. On Windows that line says what the build lacks; on Linux
// it is the Temp dir section's sweep line, as nothing on the runner makes test
// slots or routines. On macOS bin/bercail runs bash's doctor. There, first:
// the bash both find is macOS's own 3.2, so bercail ran on the bash it brings.
//   node packaging/smoke.mjs "bercail <version> windows-x64"
import { spawnSync } from "node:child_process";

const expected = process.argv[2];
const [, version, target] = expected.split(" ");
const header = `bercail doctor (v${version})`;
const sweep = "\n  none  no sweep yet (each desk's start runs one; so does bercail scratch sweep)";
const last = { "windows-x64": "not in this build yet", "linux-x64": sweep, "linux-arm64": sweep }[target];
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
  ...(last
    ? [
        [
          ["bercail", "doctor"],
          (status, out) => (status === 0 || status === 1) && out.startsWith(header) && out.endsWith(last),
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

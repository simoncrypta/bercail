import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, vi } from "@effect/vitest";
import { descState } from "../src/describe.ts";
import type { Fixture } from "./parity_harness.ts";
import { compiledDescribe, native, sh } from "./parity_harness.ts";
import { expectChange, expectTemplate, fixture, posixOnly } from "./describe_parity_fixture.ts";

let f: Fixture;

posixOnly("parity: a long beads list is no argument", async () => {
  f = fixture();
  sh("change; evidence; plain_body | description 'file: add a line'; stamp", f.repo);
  // 9,000 beads ids, none in the body: past bash's old argument limit.
  mkdirSync(join(f.repo, ".beads"));
  writeFileSync(join(f.dir, "bin/bd"), `#!/bin/sh\nseq -f 'repo-task-%05g' 0 8999 | jq -Rn '[inputs | {id: .}]'\n`, {
    mode: 0o755,
  });
  expect((await compiledDescribe("body", f.repo)).status, "a long beads list").toBe(0);
});

posixOnly("parity: a body past 128 KiB is checked and printed whole", async () => {
  f = fixture();
  sh(
    "change; evidence; { plain_body; printf '%132000s\\n' '' | tr ' ' a; } | description 'file: add a line'; stamp",
    f.repo,
  );
  const body = await compiledDescribe("body", f.repo);
  expect(body.status).toBe(0);
  expect(body.stdout).toContain(`\n${"a".repeat(132_000)}\n`);
});

posixOnly("parity: a high_stakes glob holding a line break is two pathspecs, as bash read them", async () => {
  f = fixture();
  sh(
    String.raw`committed_policy 'high_stakes = ["api/**\\nsecret.txt"]\n'
      printf 'x\n' >secret.txt; git add secret.txt; evidence; plain_body | description 'secret: add'; stamp`,
    f.repo,
  );
  await expectChange(f.repo, { stakes: "high", high_stakes: ["secret.txt"], review: "required" });
  const state = await native(descState(f.repo));
  expect("state" in state ? [state.state.change.stakes, state.state.change.review] : state).toEqual([
    "high",
    "required",
  ]);
});

posixOnly("parity: a staged name that is U+FEFF, or starts with it, is high stakes under that very name", async () => {
  f = fixture();
  sh(`git config core.quotePath false; committed_policy 'integrate = "direct"\\nhigh_stakes = ["**"]\\n'`, f.repo);
  for (const name of ["\uFEFF", "\uFEFFfile"]) {
    // The only staged path.
    vi.stubEnv("NAME", name);
    sh(
      `git reset -q; printf 'hi\\n' >"$NAME"; git add -- "$NAME"; evidence; plain_body | description 'x: add'; stamp`,
      f.repo,
    );
    await expectChange(f.repo, { stakes: "high", high_stakes: [name], review: "required" });
    const state = await native(descState(f.repo));
    expect(
      "state" in state ? [state.state.change.high_stakes, state.state.change.review] : state,
      JSON.stringify(name),
    ).toEqual([[name], "required"]);
  }
});

posixOnly("parity: a high_stakes line is trimmed of jq's white space, not JavaScript's", async () => {
  // U+0085 is white space to jq, not to JavaScript; U+FEFF the other way round.
  f = fixture();
  for (const [pad, stakes] of [
    [String.raw`\xc2\x85`, "high"],
    [String.raw`\xef\xbb\xbf`, "low"],
  ] as const) {
    sh(
      String.raw`git reset -q; committed_policy 'high_stakes = """\n${pad}file.txt${pad}\n"""\n'
        change; evidence; plain_body | description 'file: add'; stamp`,
      f.repo,
    );
    await expectChange(
      f.repo,
      stakes === "high" ? { stakes, high_stakes: ["file.txt"], review: "required" } : { lines: 2 },
    );
    const state = await native(descState(f.repo));
    expect("state" in state ? state.state.change.stakes : state, pad).toBe(stakes);
  }
});

posixOnly("parity: a pr_template whose value ends in a line break names the file without it", async () => {
  f = fixture();
  sh(
    String.raw`printf '# Summary\n' >tpl.md; git add tpl.md; git commit -qm tpl
      committed_policy 'pr_template = """\ntpl.md\n"""\n'
      change; evidence; printf '# Summary\n\nAdds a line.\n' | description 'file: add'; stamp`,
    f.repo,
  );
  await expectTemplate(f.repo, "tpl.md");
  expect(await compiledDescribe("check", "--json", f.repo)).toMatchObject({ status: 0 });
});

posixOnly("parity: stamp names the model of the desk record written last, to the nanosecond", async () => {
  f = fixture();
  const sessions = join(f.home, ".local/state/bercail/desk-sessions");
  mkdirSync(sessions, { recursive: true });
  const repo = sh("pwd -P", f.repo).trim();
  writeFileSync(join(sessions, "t1.json"), JSON.stringify({ cwd: repo, harness: "pi", args: ["--model", "a/old"] }));
  writeFileSync(join(sessions, "t2.json"), JSON.stringify({ cwd: repo, harness: "pi", args: ["--model", "a/new"] }));
  // 300 microseconds apart, within one millisecond.
  sh(
    `touch -d @1234567890.123100000 "${sessions}/t1.json"; touch -d @1234567890.123400000 "${sessions}/t2.json"`,
    f.repo,
  );
  sh("change; evidence; plain_body | description 'file: add'", f.repo);
  sh("stamp", f.repo);
  expect(readFileSync(join(f.repo, ".bercail/description.md"), "utf8")).toContain("agent: Pi, new\n");
});

posixOnly("parity: a template's label line is measured in characters, as jq measures it", async () => {
  f = fixture();
  sh(
    String.raw`printf '# Summary\n\nScreenshots of the desktop and mobile 🖥📱:\n' >PULL_REQUEST_TEMPLATE.md
      git add PULL_REQUEST_TEMPLATE.md; git commit -qm tpl
      change; evidence
      printf '# Summary\n\nAdds a line.\n\nScreenshots of the desktop and mobile 🖥📱:\n' | description 'file: add'; stamp`,
    f.repo,
  );
  await expectTemplate(f.repo, "PULL_REQUEST_TEMPLATE.md");
  const state = await native(descState(f.repo));
  expect("state" in state ? state.state.fails : state).toEqual([
    'the line "Screenshots of the desktop and mobile 🖥📱:" is empty: fill it or remove it',
  ]);
});

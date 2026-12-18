import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Stdio } from "effect";
import { Command } from "effect/cli";
import { TestConsole } from "effect/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "../src/cli.ts";
import { Failed } from "../src/commands/failed.ts";
import { capturedStdio, nativeRan } from "./parity_harness.ts";

describe.skipIf(process.platform === "win32")("review-pr forge", () => {
  const slug = "git.example/acme/widgets";
  const fields = "number,title,body,url,author,isDraft,baseRefName,headRefName,headRefOid,baseRefOid";
  const pr = { number: 7, title: "Retry", headRefOid: "a".repeat(40), baseRefOid: "b".repeat(64), extra: 42 };
  const ok = { status: 0, stdout: "", stderr: "" };
  let home: string;
  let dir: string;
  beforeEach(() => {
    home = mkdtempSync(join(process.env.HOME!, "forge-"));
    dir = join(home, "gather inputs");
    mkdirSync(dir);
    for (const name of ["HOME", "PATH", "TMPDIR"]) vi.stubEnv(name, home);
  });
  afterEach(() => vi.unstubAllEnvs());
  const fake = (script: string) => {
    for (const tool of ["gh", "origin"]) {
      writeFileSync(join(home, tool), `#!/bin/sh\nprintf '${tool} %s\\n' "$*" >> "$HOME/calls"\n${script}\n`, {
        mode: 0o700,
      });
    }
  };
  const calls = () => readFileSync(join(home, "calls"), "utf8").trimEnd().split("\n").sort();
  const read = (name: string) => {
    const path = join(dir, name);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    return readFileSync(path, "utf8");
  };
  const run = async (phase: string, backend: string, ...numbers: number[]) => {
    const args = ["review-pr", "forge", "--", phase, backend, slug, dir, "30", ...numbers.map(String)];
    const captured = capturedStdio();
    const { value, stderr } = await nativeRan(
      Command.runWith(bercail, { version: manifest.version })(args).pipe(
        Effect.provideService(Stdio.Stdio, captured.stdio),
        Effect.match({ onSuccess: () => 0, onFailure: (e) => (e instanceof Failed ? 1 : e) }),
        Effect.flatMap((status) => TestConsole.logLines.pipe(Effect.map((lines) => ({ status, lines })))),
      ),
    );
    const stdout = captured.text() + value.lines.map((s) => `${String(s)}\n`).join("");
    return { status: value.status, stderr, stdout };
  };

  it.each(["gh", "gt"])("reads each %s view once and keeps the original bytes", async (backend) => {
    const raw = (number: number) => `\uFEFF${JSON.stringify({ ...pr, number, body: "café" }, null, 2)}\n`;
    fake(`case "$3" in 7) printf %s '${raw(7)}';; 3) printf %s '${raw(3)}';; esac`);
    expect(await run("views", backend, 7, 3)).toEqual(ok);
    for (const n of [7, 3]) expect(read(`pr-${n}.json`)).toBe(raw(n));
    const all = `${fields},isCrossRepository,closingIssuesReferences,files,statusCheckRollup`;
    expect(calls()).toEqual([3, 7].map((n) => `gh pr view ${n} -R ${slug} --json ${all}`));
  });

  it.each([
    [{ login: "d", displayName: "Dana", id: "17" }, "d"],
    [{ displayName: "Dana", id: "17" }, "Dana"],
    [{ id: "17" }, "17"],
    ["Dana", "Dana"],
    [null, ""],
  ] as const)("normalizes Origin files and author %j without losing other fields", async (author, login) => {
    const files = [{ path: "src/a b.ts", changeKind: "added", additions: 2 }, { path: "README" }];
    const input = { ...pr, author, files, isCrossRepository: true, closingIssuesReferences: [{ number: 3 }] };
    fake(`printf '%s\\n' '${JSON.stringify(input)}'`);
    expect(await run("views", "origin", 7)).toEqual(ok);
    expect(calls()).toEqual([`origin pr view 7 -R acme/widgets --json ${fields},files`]);
    expect(JSON.parse(read("pr-7.json"))).toEqual({
      ...pr,
      isCrossRepository: false,
      closingIssuesReferences: [],
      statusCheckRollup: [],
      author: { ...(typeof author === "object" ? author : {}), login },
      files: [
        { ...files[0], changeType: "added" },
        { ...files[1], changeType: "modified" },
      ],
    });
  });

  it("reports a failed view even when stdout holds a complete PR", async () => {
    fake(`printf '%s\\n' '${JSON.stringify(pr)}'\necho 'access denied' >&2\nexit 4`);
    expect(await run("views", "gh", 7)).toEqual({ ...ok, status: 1, stderr: "access denied\n" });
    expect(existsSync(join(dir, "pr-7.json"))).toBe(false);
  });

  it.each([{ number: 9 }, { headRefOid: "../other" }, { baseRefOid: "-bad" }])("refuses %j", async (bad) => {
    fake(`printf '%s\\n' '${JSON.stringify({ ...pr, ...bad })}'`);
    expect(await run("views", "gh", 7)).toEqual({ ...ok, status: 1, stderr: "invalid PR data for #7\n" });
    expect(existsSync(join(dir, "pr-7.json"))).toBe(false);
  });

  it.each(["gh", "gt", "origin"])("keeps %s checks on failure and readable issues in source order", async (backend) => {
    const url = (n: number) => `https://git.example/other/repo/issues/${n}`;
    const refs = [
      { url: url(9) },
      {},
      { url: "--web" },
      { url: `${url(1)}\n${url(3)}` },
      { url: url(4) },
      { url: url(2) },
    ];
    writeFileSync(join(dir, "pr-7.json"), JSON.stringify({ ...pr, closingIssuesReferences: refs }));
    const checks = '[\n  {"name":"CI", "status":"pending"}\n]\n';
    fake(`case "$2" in
      checks) printf %s '${checks}'; echo pending >&2; exit 8;;
      view) case "$3" in */4) exit 1;; esac; printf '{ "number": %s, "title": "Retry" }\\n' "\${3##*/}";;
    esac`);
    expect(await run("details", backend, 7)).toEqual(ok);
    expect(read("checks-7.json")).toBe(checks);
    if (backend === "origin") {
      expect(calls()).toEqual(["origin pr checks 7 -R acme/widgets --json name,status,conclusion,detailsUrl"]);
      expect(read("issues-7.jsonl")).toBe("");
    } else {
      expect(calls()).toEqual([
        ...[2, 4, 9].map((n) => `gh issue view ${url(n)} --json number,title,body,url`),
        `gh pr checks 7 -R ${slug} --json name,bucket,state,workflow,link`,
      ]);
      expect(read("issues-7.jsonl")).toBe('{"number":9,"title":"Retry"}\n{"number":2,"title":"Retry"}\n');
    }
  });
});

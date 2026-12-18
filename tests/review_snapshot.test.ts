import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { Command } from "effect/cli";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import manifest from "../manifest.json" with { type: "json" };
import { bercail } from "../src/cli.ts";
import { Failed } from "../src/commands/failed.ts";
import { cleanup, fixture, nativeRan, ROOT, sh, type Fixture } from "./parity_harness.ts";

describe.skipIf(process.platform === "win32")("review-pr gather-git", () => {
  const tools = join(process.env.HOME!, "tools");
  let f: Fixture;
  let dir: string;
  let dest: string;
  let source: string;
  let base: string | undefined;
  let backend: string;

  beforeAll(() => {
    execFileSync("bash", ["-c", 'source tests/tool_path.sh; tool_path "$1" bash git cat hc mise', "bash", tools], {
      cwd: ROOT,
    });
  });
  beforeEach(() => {
    vi.stubEnv("PATH", tools);
    f = fixture();
    dir = join(f.dir, "review inputs");
    mkdirSync(dir);
    dest = join(dir, "snapshot-7");
    source = join(dest, "source");
    base = sh("git rev-parse HEAD", f.repo).trim();
    backend = "gh";
  });
  afterEach(() => {
    cleanup(f);
    vi.unstubAllEnvs();
  });

  const commit = () => sh("git add .; git commit -qm change; git rev-parse HEAD", f.repo).trim();
  const snapshot = (...heads: string[]) => {
    const numbers = heads.map((headRefOid, i) => {
      const number = 7 - i;
      const pr = { number, title: "test", baseRefOid: base, headRefOid };
      writeFileSync(join(dir, `pr-${number}.json`), JSON.stringify(pr));
      return number;
    });
    writeFileSync(join(dir, "order.json"), JSON.stringify({ via: backend, trunk: "main", numbers }));
    const args = ["review-pr", "gather-git", "--", f.repo, dir, backend];
    return nativeRan(
      Command.runWith(bercail, { version: manifest.version })(args).pipe(
        Effect.match({ onSuccess: () => 0, onFailure: (error) => (error instanceof Failed ? 1 : error) }),
      ),
    );
  };

  it("falls back to trunk, then pins each private patch and log to its parent head in stack order", async () => {
    const trunk = base;
    base = undefined;
    sh("git switch -qc topic", f.repo);
    writeFileSync(join(f.repo, "file.txt"), Buffer.from([0xff, 0x0a]));
    const parent = commit();
    writeFileSync(join(f.repo, "child.txt"), "child");
    const child = commit();

    expect(await snapshot(parent, child)).toEqual({ value: 0, stderr: "" });
    expect(readdirSync(source)).toEqual(["file.txt"]);
    expect(readdirSync(join(dir, "snapshot-6/source"))).toEqual(["child.txt"]);
    for (const [n, from, to] of [
      [7, trunk, parent],
      [6, parent, child],
    ] as const) {
      const expected = {
        base: Buffer.from(`${from}\n`),
        diff: execFileSync("git", ["diff", "--no-ext-diff", `${from}...${to}`], { cwd: f.repo }),
        commits: execFileSync("git", ["log", "--format=commit %H%n%B", `${from}..${to}`, "--"], { cwd: f.repo }),
      };
      for (const [name, bytes] of Object.entries(expected)) {
        const file = join(dir, `${name}-${n}`);
        expect(readFileSync(file)).toEqual(bytes);
        expect(lstatSync(file).mode & 0o777).toBe(0o600);
      }
    }
  });

  it("rejects a revision expression even when it resolves to the real base", async () => {
    writeFileSync(join(f.repo, "file.txt"), "changed");
    base = "HEAD~1";
    const out = await snapshot(commit());
    expect(out.value).toBe(1);
    expect(out.stderr).toContain("PR #7 has no base sha");
  });

  const cloneOrigin = () => {
    sh("git clone -q . ../origin; git remote add origin ../origin", f.repo);
    return join(f.dir, "origin");
  };

  it("fetches an Origin head and a base no longer on trunk by object ID", async () => {
    backend = "origin";
    const remote = cloneOrigin();
    const branch = (name: string) =>
      sh(`git switch -qc ${name} main; git commit -q --allow-empty -m ${name}; git rev-parse HEAD`, remote).trim();
    base = branch("former-base");
    const head = branch("topic");
    expect(await snapshot(head)).toEqual({ value: 0, stderr: "" });
    expect(sh(`git cat-file -t ${base}; git cat-file -t ${head}`, f.repo)).toBe("commit\ncommit\n");
  });

  it("refuses a moved pull head after fetching its objects without writing FETCH_HEAD", async () => {
    const remote = cloneOrigin();
    sh("git commit -q --allow-empty -m moved; git update-ref refs/pull/7/head HEAD", remote);
    const moved = sh("git rev-parse HEAD", remote).trim();
    const out = await snapshot("a".repeat(40));
    expect(out.value).toBe(1);
    expect(out.stderr).toContain("run review-pr again");
    expect(sh(`git cat-file -t ${moved}`, f.repo)).toBe("commit\n");
    expect(existsSync(join(f.repo, ".git/FETCH_HEAD"))).toBe(false);
  });

  it("takes only head changes since the fork and ranks templates at the pinned base", async () => {
    sh("git branch topic", f.repo);
    writeFileSync(join(f.repo, "file.txt"), "changed on main only");
    mkdirSync(join(f.repo, ".github"));
    writeFileSync(join(f.repo, ".github/Pull_Request_Template.MD"), "\uFEFFbase\r\n");
    writeFileSync(join(f.repo, "pull_request_template.md"), "lower priority");
    base = commit();
    sh("git switch -q topic", f.repo);
    const name = "\uFEFFa [literal]\t*.txt";
    writeFileSync(join(f.repo, name), "pinned");
    symlinkSync(name, join(f.repo, "link"));
    const head = commit();
    writeFileSync(join(f.repo, name), "later commit");
    commit();
    writeFileSync(join(f.repo, name), "worktree");

    expect(await snapshot(head)).toEqual({ value: 0, stderr: "" });
    expect(readdirSync(source).sort()).toEqual(["link", name]);
    expect(readFileSync(join(source, name), "utf8")).toBe("pinned");
    const link = join(source, "link");
    expect(lstatSync(link).isFile()).toBe(true);
    expect(lstatSync(link).mode & 0o777).toBe(0o600);
    expect(readFileSync(link, "utf8")).toBe(name);
    expect(readFileSync(join(dest, "template.md"), "utf8")).toBe("\uFEFFbase\r\n");
  });

  it("checks exactly 8192 bytes for NUL and copies the rest without decoding or stripping a BOM", async () => {
    const bytes = Buffer.alloc(8194, 0x61);
    bytes.set([0xef, 0xbb, 0xbf, 0xff]);
    bytes[8192] = 0;
    writeFileSync(join(f.repo, "keep.txt"), bytes);
    writeFileSync(join(f.repo, "binary.txt"), bytes.subarray(1));
    writeFileSync(join(f.repo, "client.generated.ts"), "generated");
    writeFileSync(join(f.repo, "yarn.lock"), "lock");

    expect(await snapshot(commit())).toEqual({ value: 0, stderr: "" });
    expect(readdirSync(source)).toEqual(["keep.txt"]);
    expect(readFileSync(join(source, "keep.txt"))).toEqual(bytes);
  });

  it("warns and skips unsafe names without losing the next changed path", async () => {
    for (const name of ["-option", "a:b", "line\nbreak", "safe"]) {
      writeFileSync(join(f.repo, name), "changed");
    }
    expect(await snapshot(commit())).toEqual({
      value: 0,
      stderr: "skipping unsafe path -option\nskipping unsafe path a:b\nskipping unsafe path line\nbreak\n",
    });
    expect(readdirSync(source)).toEqual(["safe"]);
  });

  it("does not promote a template choice or a head-only default when the base has no default", async () => {
    mkdirSync(join(f.repo, "PULL_REQUEST_TEMPLATE"));
    writeFileSync(join(f.repo, "PULL_REQUEST_TEMPLATE/feature.md"), "choice");
    base = commit();
    writeFileSync(join(f.repo, "pull_request_template.md"), "head only");

    expect(await snapshot(commit())).toEqual({ value: 0, stderr: "" });
    expect(existsSync(join(dest, "template.md"))).toBe(false);
    expect(readFileSync(join(source, "pull_request_template.md"), "utf8")).toBe("head only");
  });

  it.each(["diff-tree", "ls-tree", "diff", "log"])("rejects partial output from a failed %s", async (listing) => {
    writeFileSync(join(f.repo, "file.txt"), "changed");
    commit();
    writeFileSync(join(f.repo, "second.txt"), "second");
    const head = commit();
    vi.stubEnv("REAL_GIT", join(tools, "git"));
    writeFileSync(
      join(f.dir, "bin/git"),
      `#!/bin/sh
for arg do
  if [ "$arg" = ${listing} ]; then
    "$REAL_GIT" "$@" file.txt >"$HOME/partial" || exit 2
    cat "$HOME/partial"
    exit 42
  fi
done
exec "$REAL_GIT" "$@"
`,
      { mode: 0o755 },
    );

    const out = await snapshot(head);
    expect(existsSync(join(f.home, "partial")), out.stderr).toBe(true);
    expect(readFileSync(join(f.home, "partial")).length).toBeGreaterThan(0);
    expect(out.value).toBe(1);
  });
});

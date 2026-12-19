import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolateCli, ROOT } from "./shell.ts";

const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

function packaging(ctx: TestContext) {
  const { dir, env, need, run, stub } = isolateCli(ctx);
  need(ctx, "zip", "unzip", "xz");
  const repo = join(dir, "repo");
  const recipe = join(repo, "packaging/build-bash.sh");
  const macs = join(dir, "macs");
  const dist = join(repo, "dist");
  env.FIXTURE = dir;
  stub(
    "curl",
    `for a; do case "$a" in https://*) url=$a ;; esac; done
    echo "$url" >>"$FIXTURE/fetched"
    exec cp "$FIXTURE/serve/\${url##*/}" "$4"`,
  );
  stub(
    "node",
    `[ "$1" = --version ] && { echo v26.0.0; exit 0; }
    echo "node $*" >>"$FIXTURE/built"
    [ "$1" = --build-sea ] || exit 1
    : >"$(jq -r .output "$2")"`,
  );
  stub(
    "npm",
    `[ "$1 $2 $3 $4" = "exec -- vp pack" ] || exit 1
    mkdir -p dist/bundle && : >dist/bundle/main.mjs`,
  );
  stub("rcodesign", 'echo "rcodesign $*" >>"$FIXTURE/built"; [ "$1" = sign ]');
  function sh(script: string) {
    const result = run(["bash", "-eo", "pipefail", "-c", script]);
    expect(result.status, result.output).toBe(0);
    return result.output;
  }

  // Pin each stand-in source file in the copy of the recipe the build reads.
  sh(`mkdir -p repo/{packaging,bin} bash-source bash-5.3
    cp "$ROOT/packaging/build.sh" repo/packaging/
    cp "$ROOT/build-id" "$ROOT/.gitattributes" repo/
    touch repo/bin/bercail repo/install.sh
    echo 'GNU GENERAL PUBLIC LICENSE' >bash-5.3/COPYING
    tar -czf bash-source/bash-5.3.tar.gz bash-5.3`);
  const original = readFileSync(join(ROOT, "packaging/build-bash.sh"), "utf8");
  writeFileSync(
    recipe,
    original.replaceAll(/[0-9a-f]{64}  (bash[^'\n]+)/g, (_, name: string) => {
      const file = join(dir, "bash-source", name);
      if (!name.endsWith(".tar.gz")) writeFileSync(file, `patch ${name}\n`);
      return `${sha256(file)}  ${name}`;
    }),
  );
  sh(`git -C repo init -q
    git -C repo add -A
    git -C repo -c user.name=t -c user.email=t@t commit -q -m tree
    # The Macs' artifact upload drops the executable bit.
    for target in darwin-arm64 darwin-x64; do
      mkdir -p "macs/$target/bin"
      echo "bash for $target" >"macs/$target/bin/bash"
      echo "built on $target" >"macs/build-$target.txt"
    done
    tar -cf macs/source.tar bash-source
    echo 'how to rebuild' >macs/README
    mkdir serve
    for name in node-v26.0.0-{linux-x64,linux-arm64,darwin-arm64}; do
      mkdir -p "node/$name/bin"
      touch "node/$name/bin/node"
      tar -cJf "serve/$name.tar.xz" -C node "$name"
    done
    mkdir node/node-v26.0.0-win-x64
    touch node/node-v26.0.0-win-x64/node.exe
    (cd node && zip -qr ../serve/node-v26.0.0-win-x64.zip node-v26.0.0-win-x64)
    (cd serve && sha256sum node-* >SHASUMS256.txt)`);
  const build = () => run(["bash", join(repo, "packaging/build.sh"), macs]);
  return { dir, recipe, macs, dist, run, sh, stub, build };
}

it("a Node archive whose checksum is not in SHASUMS256.txt stops the build before it is built into", (ctx) => {
  const { dir, build } = packaging(ctx);
  writeFileSync(join(dir, "serve/SHASUMS256.txt"), `${"0".repeat(64)}  node-v26.0.0-linux-x64.tar.xz\n`);
  const { status, output } = build();
  expect(status, output).not.toBe(0);
  expect(output).toContain("node-v26.0.0-linux-x64.tar.xz: FAILED");
  expect(existsSync(join(dir, "built"))).toBe(false);
});

it("a Mac's bash missing stops the build before anything is downloaded", (ctx) => {
  const { dir, macs, dist, build } = packaging(ctx);
  rmSync(join(macs, "darwin-x64/bin/bash"));
  const { status, output } = build();
  expect(status, output).not.toBe(0);
  expect(output).toContain(`${macs} has no darwin-x64/bin/bash; build it on that Mac with packaging/build-bash.sh`);
  expect(existsSync(join(dir, "fetched"))).toBe(false);
  expect(existsSync(dist)).toBe(false);
});

it("bash source with a file whose SHA-256 is not the pinned one stops the build", (ctx) => {
  const { dir, macs, dist, sh, build } = packaging(ctx);
  const patch = join(dir, "bash-source/bash53-020");
  appendFileSync(patch, "changed\n");
  sh("tar -cf macs/source.tar bash-source");
  const { status, output } = build();
  expect(status, output).not.toBe(0);
  expect(output).toContain(`${sha256(patch)}  ./bash-source/bash53-020`);
  expect(output).toContain(`${macs}/source.tar is not the bash source packaging/build-bash.sh pins by SHA-256`);
  expect(existsSync(dist)).toBe(false);
});

it("bash source with a file build-bash.sh does not pin stops the build, hidden or beside it", (ctx) => {
  const { dist, sh, build } = packaging(ctx);
  sh(`echo extra >bash-source/._bash53-001
    echo extra >NOTES
    tar -cf macs/source.tar bash-source NOTES`);
  const { status, output } = build();
  expect(status, output).not.toBe(0);
  expect(output).toContain("./bash-source/._bash53-001");
  expect(output).toContain("./NOTES");
  expect(output).toContain("source.tar is not the bash source packaging/build-bash.sh pins by SHA-256");
  expect(existsSync(dist)).toBe(false);
});

it("build-bash.sh stops when version= is not the release and patches its SHA-256 list pins", (ctx) => {
  const { run, stub, recipe } = packaging(ctx);
  stub("uname", "echo Linux");
  const build = () => run(["sh", recipe, "out"]);
  expect(build()).toEqual({
    status: 1,
    output: "packaging/build-bash.sh: builds the macOS bash, so it runs on macOS\n",
  });
  writeFileSync(recipe, readFileSync(recipe, "utf8").replace(/^version=.*/m, "version=9.9.9"));
  expect(readFileSync(recipe, "utf8")).toMatch(/^version=9\.9\.9$/m);
  const { status, output } = build();
  expect(status, output).toBe(1);
  expect(output).toContain("the SHA-256 list is not bash-9.9.tar.gz and its patches 001 to 009");
});

it("the portable and darwin archives carry the Macs' bash with its source and license, the others none", (ctx) => {
  const { build, sh } = packaging(ctx);
  const { status, output } = build();
  expect(status, output).toBe(0);
  const portable = sh("tar -tvzf repo/dist/bercail.tar.gz");
  const common = ["darwin-arm64/bin/bash", "source.tar.xz", "COPYING", "README", "build-bash.sh"];
  for (const file of [...common, "darwin-x64/bin/bash", "build-darwin-arm64.txt", "build-darwin-x64.txt"])
    expect(portable).toContain(` libexec/bash/${file}`);
  expect(portable).toMatch(/^-rwxr-xr-x .* libexec\/bash\/darwin-x64\/bin\/bash$/m);
  sh(`mkdir portable
    tar -xzf repo/dist/bercail.tar.gz -C portable
    xz -dc portable/libexec/bash/source.tar.xz | cmp - macs/source.tar
    cmp bash-5.3/COPYING portable/libexec/bash/COPYING
    cmp repo/packaging/build-bash.sh portable/libexec/bash/build-bash.sh`);
  const darwin = sh("tar -tJf repo/dist/bercail-darwin-arm64.tar.xz");
  for (const file of common) expect(darwin.split("\n")).toContain(`libexec/bash/${file}`);
  expect(darwin).not.toMatch(/libexec\/bash\/.*darwin-x64/);
  expect(sh("tar -tJf repo/dist/bercail-linux-x64.tar.xz")).not.toMatch(/^libexec\/bash/m);
});

it("the release tarballs carry the commit they were built from in build-id, written by git archive", (ctx) => {
  const { build, sh } = packaging(ctx);
  const { status, output } = build();
  expect(status, output).toBe(0);
  const sha = sh("git -C repo rev-parse HEAD");
  expect(sh("tar -xzOf repo/dist/bercail.tar.gz build-id")).toBe(sha);
  expect(sh("tar -xJOf repo/dist/bercail-linux-x64.tar.xz build-id")).toBe(sha);
});

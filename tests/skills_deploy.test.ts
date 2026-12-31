// Skill recipes, their Pi links, and the libraries installed from handoff.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture() {
  const { dir, env, source } = shellChild();
  env.BATS_TEST_TMPDIR = dir;
  // deploy_lib bundles with Node. Leave the case bin (including its failing
  // node) off PATH, and use the runner's binary rather than a version shim.
  const guards = env.PATH!.split(":")[0]!;
  writeFileSync(join(guards, "node"), `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`, {
    mode: 0o777,
  });
  const { direct, predicate } = await source(`{
    for tool in curl mise brew wget op; do
      command -v "$tool" >/dev/null 2>&1 || continue
      printf '#!/bin/sh\\necho "%s $*" >>"$BATS_TEST_TMPDIR/blocked"\\nexit 127\\n' "$tool" >"\${PATH%%:*}/$tool"
      chmod +x "\${PATH%%:*}/$tool"
    done
    mkdir -p "$XDG_CONFIG_HOME"
    source "$ROOT/lib/common.sh"
    source "$ROOT/lib/config.sh"
    source "$ROOT/lib/skills.sh"
    export INSTALL_SRC="$ROOT"
    export BERCAIL_CONFIG_DIR="$XDG_CONFIG_HOME/bercail"
    export BERCAIL_USER_CONFIG="$BERCAIL_CONFIG_DIR/config.toml"
    export AGENTS_SKILLS_DIR="$HOME/.agents/skills"
    YES=1 DRY_RUN=0

    need_tag() {
      git -C "$ROOT" rev-parse -q --verify "refs/tags/$1" >/dev/null || {
        echo "release tag $1 is missing: git -C $ROOT fetch --tags" >&2
        return 1
      }
    }
    old_skill() {
      need_tag "$1"
      mkdir -p "$AGENTS_SKILLS_DIR/$2" "$PI_SKILLS_DIR"
      git -C "$ROOT" archive "$1" "skills/$2" | tar -x --strip-components=2 -C "$AGENTS_SKILLS_DIR/$2"
      ln -s "$AGENTS_SKILLS_DIR/$2" "$PI_SKILLS_DIR/$2"
    }
    review_releases() {
      local tag
      git -C "$ROOT" tag -l 'v*' | while IFS= read -r tag; do
        git -C "$ROOT" cat-file -e "$tag:skills/review/SKILL.md" 2>/dev/null && printf '%s\\n' "$tag"
      done
    }
  }`);
  const deploy = () => direct("deploy_skills >/dev/null");
  const quietDeploy = () => direct("deploy_skills >/dev/null 2>&1");
  const uninstall = () => direct("remove_managed_skills >/dev/null");
  const council = () => direct("old_skill v0.14.0 council");
  const review = () => direct("old_skill v0.17.4 review");
  return { dir, direct, predicate, deploy, quietDeploy, uninstall, council, review };
}

const judgmentSkills = ["code-review", "design-principles", "project-goals", "empirical-research"];

it("deploy_skills installs canonical skills and links them for pi", async () => {
  const { direct, deploy, predicate } = await fixture();
  await direct(`rm -rf "$HOME/.agents" "$HOME/.pi"
    mkdir -p "$AGENTS_SKILLS_DIR/handoff"
    : >"$AGENTS_SKILLS_DIR/handoff/MANIFEST"`);
  await deploy();
  const failure = await direct(`for id in "\${BERCAIL_SKILL_IDS[@]}"; do
    diff -r "$ROOT/skills/$id" "$AGENTS_SKILLS_DIR/$id" || { _sc_out="skill $id is not its source"; break; }
    [[ -L "$HOME/.pi/agent/skills/$id" ]] || { _sc_out="pi link for $id missing"; break; }
  done`);
  expect(failure).toBe("");
  for (const id of judgmentSkills) {
    expect(await predicate(`[[ -f "$PI_SKILLS_DIR/${id}/SKILL.md" ]]`), id).toBe(true);
  }
  expect(await predicate(`[[ -z "$(find "$AGENTS_SKILLS_DIR" -path '*/scripts/*' -type f ! -perm -u+x)" ]]`)).toBe(
    true,
  );
  expect(await predicate('[[ ! -e "$AGENTS_SKILLS_DIR/handoff/MANIFEST" ]]')).toBe(true);
});

it.skipIf(process.platform !== "linux")(
  "the Linux probe selects skills for deployment, with statechart last",
  async () => {
    const { direct, deploy, predicate } = await fixture();
    await direct(String.raw`mkdir -p "$BERCAIL_CONFIG_DIR"
    printf '%s\n' '[bstack]' 'statechart = false' 'statechart = "true\n"' >"$BERCAIL_USER_CONFIG"
    selected="$(run_compiled install skill-ids)" || selected=failed`);
    expect(await predicate(`[[ "$selected" == "$(printf '%s\\n' "\${BERCAIL_SKILL_IDS[@]}" statechart)" ]]`)).toBe(
      true,
    );
    expect(await predicate('[[ ! -e "$AGENTS_SKILLS_DIR" && ! -e "$PI_SKILLS_DIR" ]]')).toBe(true);
    await deploy();
    expect(await predicate('[[ "$PI_SKILLS_DIR/statechart" -ef "$AGENTS_SKILLS_DIR/statechart" ]]')).toBe(true);
    expect(await predicate('[[ -x "$AGENTS_SKILLS_DIR/statechart/scripts/statechart-bstack" ]]')).toBe(true);
  },
);

// Source common.sh next to a stand-in executable, as in a deployed lib/.
const fakeCli = (script: string) => `mkdir -p "$HOME/lib/libexec"
  cp "$ROOT/lib/common.sh" "$HOME/lib/"
  source "$HOME/lib/common.sh"
  printf '%s\\n' "\${BERCAIL_SKILL_IDS[@]}" >"$HOME/base"
  cat >"$HOME/lib/libexec/bercail" <<'CLI'
#!/bin/bash
echo "$*" >>"$HOME/calls"
${script}
CLI
  chmod +x "$HOME/lib/libexec/bercail"`;

const probeCli = (script: string) => fakeCli(`[[ "$*" == 'install skill-ids' ]] || exit 1\n${script}`);

for (const [reason, probe] of [
  ["incomplete list", "printf 'handoff\\n../foreign\\n'"],
  ["nonzero exit after a complete list", 'cat "$HOME/base"; exit 23'],
] as const) {
  it.skipIf(process.platform !== "linux")(`deploy falls back to Bash: ${reason}`, async () => {
    const { direct, deploy, predicate } = await fixture();
    await direct(probeCli(probe));
    await deploy();
    expect(await direct('_sc_out="$(cat "$HOME/calls")"')).toBe("install skill-ids");
    expect(await predicate('[[ "$PI_SKILLS_DIR/describe" -ef "$AGENTS_SKILLS_DIR/describe" ]]')).toBe(true);
    expect(await predicate('[[ ! -e "$AGENTS_SKILLS_DIR/../foreign" && ! -L "$PI_SKILLS_DIR/../foreign" ]]')).toBe(
      true,
    );
  });
}

it.skipIf(process.platform !== "linux")("deploy respects a config path outside the compiled default", async () => {
  const { direct, deploy, predicate } = await fixture();
  await direct(probeCli('cat "$HOME/base"'));
  await direct(String.raw`BERCAIL_USER_CONFIG="$HOME/other.toml"
    printf '[bstack]\nstatechart = true\n' >"$BERCAIL_USER_CONFIG"`);
  await deploy();
  expect(await predicate('[[ ! -e "$HOME/calls" ]]')).toBe(true);
  expect(await predicate('[[ "$PI_SKILLS_DIR/statechart" -ef "$AGENTS_SKILLS_DIR/statechart" ]]')).toBe(true);
});

it.skipIf(process.platform !== "linux")(
  "nocasematch cannot redirect selection from Config.toml to config.toml",
  async () => {
    const { direct, deploy, predicate } = await fixture();
    await direct(String.raw`shopt -s nocasematch
    mkdir -p "$BERCAIL_CONFIG_DIR"
    BERCAIL_USER_CONFIG="$BERCAIL_CONFIG_DIR/Config.toml"
    printf '[bstack]\nstatechart = true\n' >"$BERCAIL_USER_CONFIG"`);
    await deploy();
    expect(await predicate('[[ "$PI_SKILLS_DIR/statechart" -ef "$AGENTS_SKILLS_DIR/statechart" ]]')).toBe(true);
  },
);

const ownedStatechart = `dest="$AGENTS_SKILLS_DIR/statechart" link="$PI_SKILLS_DIR/statechart"
  mkdir -p "$dest/scripts" "$PI_SKILLS_DIR"
  cp -R "$ROOT/skills/statechart/." "$dest"
  ln -s "$dest" "$link"`;

for (const action of ["deploy", "uninstall"] as const) {
  it(`disabled statechart during ${action} leaves a Pi link to a different name ending in a newline`, async () => {
    const { direct, predicate, [action]: run } = await fixture();
    await direct(ownedStatechart);
    await direct(String.raw`other="$dest"$'\n'
      mkdir "$other"
      ln -sfn "$other" "$link"`);
    await run();
    expect(await predicate('[[ ! -e "$dest" && "$link" -ef "$other" ]]')).toBe(true);
  });

  for (const path of ["statechart", "statechart/scripts", "statechart/scripts/statechart-bstack"]) {
    it(`${action} keeps a disabled foreign statechart with a link at ${path}`, async () => {
      const { direct, predicate, [action]: run } = await fixture();
      await direct(ownedStatechart);
      await direct(`linked="$AGENTS_SKILLS_DIR/${path}"
        echo mine >"$dest/notes.md"
        mv "$linked" "$HOME/foreign"
        ln -s "$HOME/foreign" "$linked"`);
      await run();
      expect(await predicate('[[ -L "$linked" && "$linked" -ef "$HOME/foreign" ]]')).toBe(true);
      expect(await predicate('[[ -L "$link" && "$link" -ef "$dest" ]]')).toBe(true);
      expect(await predicate('[[ -f "$dest/scripts/statechart-bstack" ]]')).toBe(true);
      expect(await predicate('grep -qx mine "$dest/notes.md"')).toBe(true);
    });
  }
}

for (const mode of ["compiled", "without a CLI"]) {
  for (const [reason, change] of [
    ["an edited file", 'echo mine >"$dest/scripts/statechart-bstack"'],
    ["an extra file", 'echo mine >"$dest/notes"'],
    ["a linked file", 'mv "$dest/LICENSE" "$HOME/license"; ln -s "$HOME/license" "$dest/LICENSE"'],
    ["a failed comparison", `printf '#!/bin/sh\\nexit 2\\n' >"\${PATH%%:*}/diff"; chmod +x "\${PATH%%:*}/diff"`],
  ] as const) {
    it(`deploy ${mode} keeps disabled statechart and its link on ${reason}`, async () => {
      const { direct, predicate, deploy, council } = await fixture();
      await direct(ownedStatechart);
      await council();
      if (mode === "without a CLI") {
        await direct(`mkdir "$HOME/lib"; cp "$ROOT/lib/common.sh" "$HOME/lib/"; source "$HOME/lib/common.sh"`);
      }
      await direct(change);
      const dest = await direct('_sc_out="$dest"');
      const preview = await direct(`_sc_out="$(DRY_RUN=1 deploy_skills)"`);
      await deploy();
      expect(preview).not.toContain(`remove: ${dest}`);
      expect(await predicate('[[ -f "$dest/SKILL.md" && "$link" -ef "$dest" ]]')).toBe(true);
      expect(await predicate('[[ ! -e "$AGENTS_SKILLS_DIR/council" && ! -L "$PI_SKILLS_DIR/council" ]]')).toBe(true);
    });
  }
}

it("deploy does not retire statechart through a linked skills root", async () => {
  const { direct, predicate, deploy } = await fixture();
  await direct(ownedStatechart);
  await direct('mv "$AGENTS_SKILLS_DIR" "$HOME/other"; ln -s "$HOME/other" "$AGENTS_SKILLS_DIR"');
  await deploy();
  expect(await predicate('[[ -f "$dest/SKILL.md" && "$link" -ef "$dest" ]]')).toBe(true);
});

for (const [reason, record] of [
  ["linked", `printf '%s\\n' "$ROOT" >"$HOME/path"; ln -s "$HOME/path" "$BERCAIL_SOURCE_PATH_FILE"`],
  ["unterminated", `printf %s "$ROOT" >"$BERCAIL_SOURCE_PATH_FILE"`],
  [
    "stale",
    String.raw`printf '%s\n' "$HOME/gone" >"$BERCAIL_SOURCE_PATH_FILE"
      mkdir -p "$BERCAIL_RELEASE_DIR"; cp -R "$ROOT/skills" "$BERCAIL_RELEASE_DIR/"`,
  ],
] as const) {
  it(`deploy still copies skills but keeps disabled statechart when the source record is ${reason}`, async () => {
    const { direct, predicate, deploy } = await fixture();
    await direct(ownedStatechart);
    await direct(`unset INSTALL_SRC
      lib="$BERCAIL_SHARE_DIR/lib-abcdef"
      mkdir -p "$lib"
      cp "$ROOT/lib/"{common.sh,skills.sh,retired-skills.json} "$lib/"
      source "$lib/common.sh"; source "$lib/skills.sh"
      ${record}`);
    await deploy();
    expect(
      await predicate('[[ -f "$dest/SKILL.md" && "$link" -ef "$dest" && -f "$AGENTS_SKILLS_DIR/how/SKILL.md" ]]'),
    ).toBe(true);
  });
}

it.skipIf(process.platform !== "linux")(
  "a wrapper alone cannot authorize skill-retire --check-statechart",
  async () => {
    const { direct, predicate } = await fixture();
    await direct(ownedStatechart);
    await direct(`echo mine >"$dest/SKILL.md"
    run_compiled install skill-retire --check-statechart -- "$AGENTS_SKILLS_DIR" "$PI_SKILLS_DIR"`);
    expect(await predicate('grep -qx mine "$dest/SKILL.md" && [[ "$link" -ef "$dest" ]]')).toBe(true);
  },
);

const selectSource = String.raw`if [[ "$1" == explicit ]]; then
    INSTALL_SRC="$real"
  else
    unset INSTALL_SRC
    lib="$real/lib"
    if [[ "$1" == recorded ]]; then
      lib="$BERCAIL_SHARE_DIR/lib-abcdef"
      mkdir -p "$BERCAIL_SHARE_DIR"
      printf '%s\n' "$real" >"$BERCAIL_SOURCE_PATH_FILE"
    fi
    mkdir -p "$lib"
    cp "$ROOT/lib/"{common.sh,skills.sh,retired-skills.json} "$lib/"
    source "$lib/common.sh"; source "$lib/skills.sh"
  fi`;

for (const origin of ["explicit", "recorded", "clone"]) {
  it(`deploy keeps a trailing newline in the ${origin} source path for copies and retirement`, async () => {
    const { direct, predicate, deploy } = await fixture();
    await direct(ownedStatechart);
    await direct(String.raw`real="$HOME/source"$'\n'
      for tree in "$real" "$HOME/source"; do
        mkdir -p "$tree/config"
        : >"$tree/install.sh"
        cp -R "$ROOT/skills" "$tree/"
      done
      echo correct >"$real/skills/how/SKILL.md"
      echo changed >"$real/skills/statechart/SKILL.md"`);
    await direct(selectSource, origin);
    await deploy();
    expect(await predicate('grep -qx correct "$AGENTS_SKILLS_DIR/how/SKILL.md"')).toBe(true);
    expect(await predicate('[[ -f "$dest/SKILL.md" && "$link" -ef "$dest" ]]')).toBe(true);
  });
}

it.skipIf(process.platform !== "linux")(
  "post-link retirement checks the current setting and only retires disabled statechart",
  async () => {
    const { direct, predicate } = await fixture();
    await direct(ownedStatechart);
    await direct(`mkdir -p "$BERCAIL_CONFIG_DIR"
    cp -R "$ROOT/skills/how" "$AGENTS_SKILLS_DIR/"
    printf '[bstack]\\nstatechart = true\\n' >"$BERCAIL_USER_CONFIG"
    args=(install skill-retire -- "$AGENTS_SKILLS_DIR" "$PI_SKILLS_DIR" "$ROOT/skills")
    rc=0; run_compiled "\${args[@]}" || rc=$?`);
    expect(await predicate('[[ $rc == 0 && "$link" -ef "$dest" ]]')).toBe(true);
    await direct(`: >"$BERCAIL_USER_CONFIG"; run_compiled "\${args[@]}"`);
    expect(await predicate('[[ ! -e "$dest" && ! -L "$link" && -f "$AGENTS_SKILLS_DIR/how/SKILL.md" ]]')).toBe(true);
  },
);

it("enabling statechart never writes through a linked wrapper", async () => {
  const { direct, quietDeploy, predicate } = await fixture();
  await direct(String.raw`mkdir -p "$BERCAIL_CONFIG_DIR" "$AGENTS_SKILLS_DIR/statechart/scripts"
    printf '[bstack]\nstatechart = true\n' >"$BERCAIL_USER_CONFIG"
    printf 'other\n' >"$HOME/wrapper"
    ln -s "$HOME/wrapper" "$AGENTS_SKILLS_DIR/statechart/scripts/statechart-bstack"`);
  await quietDeploy();
  expect(await predicate('grep -qx other "$HOME/wrapper" && [[ ! -L "$PI_SKILLS_DIR/statechart" ]]')).toBe(true);
});

it.skipIf(process.platform !== "linux")("statechart cleanup failure stops deploy without a Bash retry", async () => {
  const { direct, predicate } = await fixture();
  await direct(ownedStatechart);
  await direct(
    fakeCli(`case "$2" in
    skill-ids) cat "$HOME/base" ;;
    skill-retire) exit 23 ;;
  esac`),
  );
  await direct("rc=0; deploy_skills >/dev/null || rc=$?");
  expect(await predicate('[[ $rc == 23 && -f "$dest/scripts/statechart-bstack" && "$link" -ef "$dest" ]]')).toBe(true);
});

it.skipIf(process.platform !== "linux")(
  "retirement checks disabled statechart only on request, link first",
  async () => {
    const { direct, predicate } = await fixture();
    await direct(ownedStatechart);
    await direct('run_compiled install skill-retire -- "$AGENTS_SKILLS_DIR" "$PI_SKILLS_DIR"');
    expect(await predicate('[[ -d "$dest" && "$link" -ef "$dest" ]]')).toBe(true);
    const preview = await direct(`args=(--check-statechart -- "$AGENTS_SKILLS_DIR" "$PI_SKILLS_DIR")
    _sc_out="$(run_compiled install skill-retire --dry-run "\${args[@]}")" || _sc_out=failed`);
    expect(await predicate('[[ -d "$dest" && "$link" -ef "$dest" ]]')).toBe(true);
    const link = await direct('_sc_out="$link"');
    const dest = await direct('_sc_out="$dest"');
    expect(preview.split("\n")).toEqual([
      `→ remove: ${link}`,
      `→ [dry-run] rm -f ${link}`,
      `→ remove: ${dest}`,
      `→ [dry-run] rm -rf ${dest}`,
    ]);
    await direct('run_compiled install skill-retire "${args[@]}" >/dev/null');
    expect(await predicate('[[ ! -e "$dest" && ! -L "$link" ]]')).toBe(true);
  },
);

it.skipIf(process.platform !== "linux")("a failed compiled copy stops before links without a Bash retry", async () => {
  const { direct, predicate } = await fixture();
  await direct(probeCli('cat "$HOME/base"'));
  await direct(`rc=0
    deploy_skills >/dev/null || rc=$?`);
  expect(await direct(`_sc_out="$(cut -d' ' -f2 "$HOME/calls")"`)).toBe("skill-ids\nskill-copy");
  expect(await predicate('[[ $rc == 1 && ! -e "$AGENTS_SKILLS_DIR/handoff" && ! -e "$PI_SKILLS_DIR" ]]')).toBe(true);
});

it.skipIf(process.platform !== "linux")("a folder blocking a skill file stops deployment before Pi links", async () => {
  const { direct, predicate } = await fixture();
  await direct(`mkdir -p "$AGENTS_SKILLS_DIR/handoff/SKILL.md"
    rc=0
    out="$(deploy_skills 2>&1)" || rc=$?`);
  expect(await predicate('[[ $rc == 1 && "$out" == *"is a folder where a file goes"* ]]')).toBe(true);
  expect(await predicate('[[ -d "$AGENTS_SKILLS_DIR/handoff/SKILL.md" && ! -e "$PI_SKILLS_DIR" ]]')).toBe(true);
});

it.skipIf(process.platform !== "linux")(
  "skill-copy replaces changed files whole and writes through dotfile links",
  async () => {
    const { direct, predicate } = await fixture();
    await direct(String.raw`src="$HOME/Québec skills/handoff" dest="$AGENTS_SKILLS_DIR/handoff"
    mkdir -p "$src/scripts" "$dest"
    printf new >"$src/SKILL.md"
    printf old >"$dest/SKILL.md"
    chmod 600 "$dest/SKILL.md"
    ln "$dest/SKILL.md" "$HOME/old"
    printf same >"$src/unchanged"
    cp "$src/unchanged" "$dest/unchanged"
    ln "$dest/unchanged" "$HOME/same"
    printf script >"$src/scripts/a script"
    printf updated >"$src/dotfile"
    printf old >"$HOME/target"
    ln -s "$HOME/target" "$dest/dotfile"
    ln -s SKILL.md "$src/ignored"
    touch "$dest/MANIFEST"
    rc=0
    run_compiled install skill-copy -- "$HOME/Québec skills" "$AGENTS_SKILLS_DIR" handoff >/dev/null || rc=$?`);
    expect(await predicate('[[ $rc == 0 && "$(cat "$dest/SKILL.md")" == new && "$(cat "$HOME/old")" == old ]]')).toBe(
      true,
    );
    expect(await predicate('[[ "$(stat -c %a "$dest/SKILL.md")" == 600 && "$dest/unchanged" -ef "$HOME/same" ]]')).toBe(
      true,
    );
    expect(await predicate('[[ -L "$dest/dotfile" && "$(cat "$HOME/target")" == updated ]]')).toBe(true);
    expect(
      await predicate(
        '[[ -x "$dest/scripts/a script" && ! -e "$dest/MANIFEST" && ! -L "$dest/ignored" && ! -e "$dest/ignored" ]]',
      ),
    ).toBe(true);
  },
);

it.skipIf(process.platform !== "linux")(
  "skill-copy refuses an undecodable file name rather than overwriting its UTF-8 alias",
  async () => {
    const { direct, predicate } = await fixture();
    await direct(String.raw`mkdir -p "$HOME/src/how" "$AGENTS_SKILLS_DIR/how"
    printf new >"$HOME/src/how/"$'\xff'
    printf keep >"$AGENTS_SKILLS_DIR/how/�"
    rc=0
    run_compiled install skill-copy -- "$HOME/src" "$AGENTS_SKILLS_DIR" how >/dev/null 2>&1 || rc=$?`);
    expect(await predicate('[[ $rc == 1 && "$(cat "$AGENTS_SKILLS_DIR/how/�")" == keep ]]')).toBe(true);
  },
);

for (const root of ["source", "destination"]) {
  it.skipIf(process.platform !== "linux")(`skill-copy rejects a lossy ${root} argument before writing`, async () => {
    const { direct } = await fixture();
    await direct(String.raw`source="$HOME/source" destination="$HOME/destination"
      ${root}="$HOME/${root}-�"
      mkdir -p "$source/how" "$destination/how"
      printf new >"$source/how/SKILL.md"
      file="$destination/how/SKILL.md"
      printf keep >"$file"
      ${root}="$HOME/${root}-"$'\xff'
      rc=0
      run_compiled install skill-copy -- "$source" "$destination" how >/dev/null 2>&1 || rc=$?`);
    expect(await direct('_sc_out="$rc:$(cat "$file")"')).toBe("1:keep");
  });
}

it.skipIf(process.platform !== "linux")("a literal replacement character in a skill root uses Bash", async () => {
  const { direct, predicate } = await fixture();
  await direct(probeCli('cat "$HOME/base"'));
  await direct('AGENTS_SKILLS_DIR="$HOME/skills-�"; rc=0; deploy_skills >/dev/null || rc=$?');
  expect(await predicate('[[ $rc == 0 && ! -e "$HOME/calls" && "$PI_SKILLS_DIR/how" -ef "$HOME/skills-�/how" ]]')).toBe(
    true,
  );
});

it.skipIf(process.platform !== "linux")(
  "deploy links skills in one compiled pass and preserves other Pi entries",
  async () => {
    const { direct, predicate } = await fixture();
    await direct(String.raw`pi="$HOME/.pi/agent/Québec skills"
    PI_SKILLS_DIR="$pi"
    mkdir -p "$pi" "$AGENTS_SKILLS_DIR/bstack"
    ln -s "../../../.agents/skills/bstack" "$pi/bstack"
    ln -s 'my absent skill' "$pi/how"
    printf 'mine\n' >"$pi/why"
    run_compiled() {
      if [[ "$1" == install && "$2" == skill-links ]]; then echo links >>"$HOME/passes"; fi
      _compiled "" "$@"
    }
    output="$(deploy_skills 2>&1)" || { echo "$output" >&2; exit 1; }`);
    expect(await predicate('[[ -f "$HOME/passes" && "$(cat "$HOME/passes")" == links ]]')).toBe(true);
    expect(await predicate('[[ "$(readlink "$pi/handoff")" == "$AGENTS_SKILLS_DIR/handoff" ]]')).toBe(true);
    expect(await predicate('[[ "$(readlink "$pi/bstack")" == ../../../.agents/skills/bstack ]]')).toBe(true);
    expect(await predicate('[[ "$output" == *"unchanged: skill link $pi/bstack"* ]]')).toBe(true);
    expect(await predicate('[[ "$(readlink "$pi/how")" == "my absent skill" ]]')).toBe(true);
    expect(
      await predicate('[[ "$output" == *"preserving pre-existing skill link $pi/how -> my absent skill"* ]]'),
    ).toBe(true);
    expect(
      await predicate(
        '[[ "$(cat "$pi/why")" == mine && "$output" == *"preserving pre-existing skill path $pi/why "* ]]',
      ),
    ).toBe(true);
  },
);

it.skipIf(process.platform !== "linux")("a compiled link failure stops deploy without retrying in Bash", async () => {
  const { direct, predicate } = await fixture();
  await direct(String.raw`run_compiled() {
      if [[ "$1" == install && "$2" == skill-links ]]; then return 23; fi
      _compiled "" "$@"
    }
    rc=0
    deploy_skills >/dev/null || rc=$?`);
  expect(await predicate('[[ "$rc" == 23 && ! -L "$HOME/.pi/agent/skills/handoff" ]]')).toBe(true);
});

it.skipIf(process.platform !== "linux")(
  "a file blocking the Pi skills directory fails the compiled deploy",
  async () => {
    const { direct, predicate } = await fixture();
    await direct(String.raw`mkdir -p "$HOME/.pi/agent"
    printf 'keep\n' >"$PI_SKILLS_DIR"
    rc=0
    out="$(deploy_skills 2>&1)" || rc=$?`);
    expect(await predicate('[[ "$rc" == 1 && "$out" == *"error: installing skill links"* ]]')).toBe(true);
    expect(await predicate('[[ "$(cat "$PI_SKILLS_DIR")" == keep ]]')).toBe(true);
  },
);

it("a source install without the compiled CLI still links the canonical skills", async () => {
  const { direct, deploy, predicate } = await fixture();
  await direct("run_compiled() { return 1; }");
  await deploy();
  expect(await predicate('[[ "$HOME/.pi/agent/skills/handoff" -ef "$AGENTS_SKILLS_DIR/handoff" ]]')).toBe(true);
});

it("a dry run reports the Pi links without creating the skills directories", async () => {
  const { direct, predicate } = await fixture();
  await direct('out="$(DRY_RUN=1 deploy_skills 2>&1)"');
  expect(
    await predicate('[[ "$out" == *"[dry-run] ln -s $AGENTS_SKILLS_DIR/handoff $HOME/.pi/agent/skills/handoff"* ]]'),
  ).toBe(true);
  expect(await predicate('[[ ! -e "$AGENTS_SKILLS_DIR" && ! -e "$HOME/.pi" ]]')).toBe(true);
});

const legacyHandoff = `old_skill v0.14.0 handoff
  dest="$AGENTS_SKILLS_DIR/handoff"
  docs="$dest/resources"`;
const withoutCli = `mkdir "$HOME/lib"; cp "$ROOT/lib/common.sh" "$HOME/lib/"; source "$HOME/lib/common.sh"`;
const enableStatechart = String.raw`mkdir -p "$BERCAIL_CONFIG_DIR"
  printf '[bstack]\nstatechart = true\n' >"$BERCAIL_USER_CONFIG"`;

for (const [mode, setup] of [
  ["compiled", ":"],
  ["without a CLI", withoutCli],
] as const) {
  it(`deploy ${mode} keeps personal judgment skills and warns how to install the defaults`, async () => {
    const { direct, predicate } = await fixture();
    await direct(
      String.raw`${setup}
      mkdir -p "$PI_SKILLS_DIR"
      for id do
        mkdir -p "$AGENTS_SKILLS_DIR/$id"
        printf -- '---\nname: %s\n---\nMy own skill.\n' "$id" >"$AGENTS_SKILLS_DIR/$id/SKILL.md"
      done
      ln -s "$AGENTS_SKILLS_DIR/code-review" "$PI_SKILLS_DIR/code-review"
      cp -R "$AGENTS_SKILLS_DIR" "$HOME/before"`,
      ...judgmentSkills,
    );
    const warnings = await direct('_sc_out="$(deploy_skills 2>&1 >/dev/null)"');
    for (const id of judgmentSkills) {
      expect(await predicate('diff -qr "$HOME/before/$1" "$AGENTS_SKILLS_DIR/$1"', id), id).toBe(true);
      expect(warnings).toContain(id);
      expect(await predicate('[[ -L "$PI_SKILLS_DIR/$1" ]]', id)).toBe(id === "code-review");
    }
    expect(warnings).toContain("move");
  });

  it(`deploy ${mode} updates a judgment default it installed`, async () => {
    const { direct, deploy, predicate } = await fixture();
    await direct(setup);
    await deploy();
    await direct(
      `INSTALL_SRC="$HOME/next"
      mkdir "$INSTALL_SRC"; cp -R "$ROOT/skills" "$INSTALL_SRC/"
      for id do echo next >>"$INSTALL_SRC/skills/$id/SKILL.md"; done`,
      ...judgmentSkills,
    );
    await deploy();
    for (const id of judgmentSkills) {
      expect(await predicate('grep -qx next "$PI_SKILLS_DIR/$1/SKILL.md"', id), id).toBe(true);
    }
  });

  it(`deploy ${mode} protects handoff below a linked ancestor and dot component`, async () => {
    const { direct, deploy, predicate } = await fixture();
    await direct(`${setup}
      mkdir "$HOME/foreign"; ln -s "$HOME/foreign" "$HOME/alias"
      AGENTS_SKILLS_DIR="$HOME/alias/./nested/skills"
      ${legacyHandoff}
      rm "$PI_SKILLS_DIR/handoff"; cp -R "$dest" "$HOME/before"`);
    await deploy();
    expect(await predicate('[[ ! -L "$PI_SKILLS_DIR/handoff" ]] && diff -qr "$dest" "$HOME/before"')).toBe(true);
  });

  it(`deploy ${mode} recognizes shipped files under a backslash path`, async () => {
    const { direct, deploy, predicate } = await fixture();
    await direct(String.raw`${setup}
      old_skill v0.14.0 handoff
      ${enableStatechart}
      old_skill v0.17.0 statechart
      mv "$AGENTS_SKILLS_DIR" "$HOME/with\backslash"
      AGENTS_SKILLS_DIR="$HOME/with\backslash"; docs="$AGENTS_SKILLS_DIR/handoff/resources"`);
    await deploy();
    expect(
      await predicate(
        '[[ ! -e "$docs/keys.md" ]] && diff -qr "$ROOT/skills/statechart" "$AGENTS_SKILLS_DIR/statechart"',
      ),
    ).toBe(true);
  });

  it(`deploy ${mode} links a fresh legacy handoff copied from a local clone`, async () => {
    const { direct, deploy, predicate } = await fixture();
    await direct(`${setup}
      ${legacyHandoff}
      INSTALL_SRC="$HOME/clone"; mkdir "$INSTALL_SRC"; cp -R "$ROOT/skills" "$INSTALL_SRC/"
      mv "$dest" "$INSTALL_SRC/legacy"; rm "$PI_SKILLS_DIR/handoff"
      cp -R "$INSTALL_SRC/legacy"/. "$INSTALL_SRC/skills/handoff/"
      echo local >>"$INSTALL_SRC/skills/handoff/SKILL.md"`);
    await deploy();
    expect(await predicate('[[ "$PI_SKILLS_DIR/handoff" -ef "$dest" ]] && grep -qx local "$dest/SKILL.md"')).toBe(true);
  });

  for (const [part, status] of [
    ["statechart", 1],
    ["statechart/LICENSE", 0],
  ] as const) {
    it(`deploy ${mode} handles missing source ${part} for a shipped statechart`, async () => {
      const { direct, predicate } = await fixture();
      await direct(`${setup}
        ${enableStatechart}
        old_skill v0.17.0 statechart
        INSTALL_SRC="$HOME/clone"; mkdir "$INSTALL_SRC"; cp -R "$ROOT/skills" "$INSTALL_SRC/"
        mv "$INSTALL_SRC/skills/${part}" "$HOME/omitted"; rm "$PI_SKILLS_DIR/statechart"
        rc=0; deploy_skills >/dev/null 2>"$HOME/errors" || rc=$?`);
      expect(await predicate(`[[ $rc == ${status} ]]`)).toBe(true);
      expect(
        await predicate(
          status
            ? 'grep -q "skill source missing" "$HOME/errors"'
            : '[[ -L "$PI_SKILLS_DIR/statechart" && -f "$AGENTS_SKILLS_DIR/statechart/LICENSE" ]]',
        ),
      ).toBe(true);
    });
  }

  it(`deploy ${mode} keeps edited handoff resources and previews only shipped ones`, async () => {
    const { direct, deploy, predicate } = await fixture();
    await direct(`${setup}
      ${legacyHandoff}
      echo mine >>"$docs/keys.md"
      cp "$docs/keys.md" "$HOME/edited"`);
    const docs = await direct('_sc_out="$docs"');
    const preview = await direct('_sc_out="$(DRY_RUN=1 deploy_skills)"');
    expect(preview.split("\n").filter((line) => line.includes(`rm -f ${docs}/`))).toEqual([
      `→ [dry-run] rm -f ${docs}/handoff.md`,
    ]);
    expect(await predicate('[[ -f "$docs/handoff.md" ]]')).toBe(true);
    await deploy();
    expect(await predicate('cmp "$docs/keys.md" "$HOME/edited" && [[ ! -e "$docs/handoff.md" ]]')).toBe(true);
  });

  for (const path of [".agents", ".agents/skills", ".agents/skills/handoff", ".agents/skills/handoff/resources"]) {
    it(`deploy ${mode} leaves handoff alone through a link at ${path}`, async () => {
      const { direct, deploy, predicate } = await fixture();
      await direct(`${setup}
        ${legacyHandoff}
        cp -R "$dest" "$HOME/before"
        linked="$HOME/${path}"
        mv "$linked" "$HOME/other"; ln -s "$HOME/other" "$linked"`);
      await deploy();
      expect(await predicate('[[ -L "$linked" ]] && diff -qr "$dest/" "$HOME/before"')).toBe(true);
    });
  }

  for (const [reason, change] of [
    ["edited", 'echo mine >>"$dest/SKILL.md"'],
    ["linked", 'mv "$dest/SKILL.md" "$HOME/other"; ln -s "$HOME/other" "$dest/SKILL.md"'],
  ] as const) {
    it(`deploy ${mode} leaves a legacy handoff alone when its marker is ${reason}`, async () => {
      const { direct, deploy, predicate } = await fixture();
      await direct(`${setup}
        ${legacyHandoff}
        rm "$PI_SKILLS_DIR/handoff"
        ${change}
        cp -R "$dest" "$HOME/before"`);
      await deploy();
      expect(await predicate('[[ ! -L "$PI_SKILLS_DIR/handoff" ]] && diff -qr "$dest" "$HOME/before"')).toBe(true);
    });
  }

  it(`deploy ${mode} keeps a linked handoff file even if its target shipped`, async () => {
    const { direct, deploy, predicate } = await fixture();
    await direct(`${setup}
      ${legacyHandoff}
      mv "$docs/handoff.md" "$HOME/other"; ln -s "$HOME/other" "$docs/handoff.md"`);
    await deploy();
    expect(
      await predicate('[[ -L "$docs/handoff.md" && "$docs/handoff.md" -ef "$HOME/other" && ! -e "$docs/keys.md" ]]'),
    ).toBe(true);
  });

  for (const [reason, change] of [
    ["edited recipe", 'echo mine >>"$dest/SKILL.md"'],
    ["linked license", 'mv "$dest/LICENSE" "$HOME/license"; ln -s "$HOME/license" "$dest/LICENSE"'],
  ] as const) {
    it(`deploy ${mode} skips an enabled statechart collision: ${reason}`, async () => {
      const { direct, predicate } = await fixture();
      await direct(`${setup}
        ${enableStatechart}
        ${ownedStatechart}
        rm "$link"
        ${change}
        cp -R "$dest" "$HOME/before"`);
      const preview = await direct('_sc_out="$(DRY_RUN=1 deploy_skills 2>/dev/null)"');
      expect(preview).not.toContain(await direct('_sc_out="$dest"'));
      const out = await direct('_sc_out="$(deploy_skills 2>&1 >/dev/null)"');
      expect(out).toBe(
        `warning: keeping ${await direct('_sc_out="$dest"')}: another statechart skill is there; move it to use bercail's`,
      );
      expect(await predicate('[[ ! -L "$link" && -L "$PI_SKILLS_DIR/how" ]] && diff -qr "$dest" "$HOME/before"')).toBe(
        true,
      );
    });
  }

  it(`deploy ${mode} does not write old handoff documents over local files or link targets`, async () => {
    const { direct, deploy, predicate } = await fixture();
    await direct(`${setup}
      ${legacyHandoff}
      INSTALL_SRC="$HOME/old"; mkdir "$INSTALL_SRC"; cp -R "$ROOT/skills" "$INSTALL_SRC/"
      cp -R "$dest"/. "$INSTALL_SRC/skills/handoff/"
      echo mine >"$docs/keys.md"; echo notes >"$HOME/notes"
      ln -sf "$HOME/notes" "$docs/handoff.md"`);
    await deploy();
    expect(
      await predicate('grep -qx mine "$docs/keys.md" && grep -qx notes "$HOME/notes" && [[ -L "$docs/handoff.md" ]]'),
    ).toBe(true);
  });

  it(`deploy ${mode} protects the marker even when both old handoff documents were edited`, async () => {
    const { direct, deploy, predicate } = await fixture();
    await direct(`${setup}
      ${legacyHandoff}
      for file in "$dest/SKILL.md" "$docs/keys.md" "$docs/handoff.md"; do echo mine >"$file"; done`);
    await deploy();
    expect(await predicate('grep -qx mine "$dest/SKILL.md"')).toBe(true);
  });

  it(`deploy ${mode} skips an empty directory blocking a statechart upgrade before writing`, async () => {
    const { direct, predicate } = await fixture();
    await direct(`${setup}
      ${enableStatechart}
      old_skill v0.17.0 statechart
      dest="$AGENTS_SKILLS_DIR/statechart"
      mkdir -p "$dest/scripts/lean/Extract.lean"
      cp -R "$dest" "$HOME/before"`);
    await direct("rc=0; deploy_skills >/dev/null || rc=$?");
    expect(await predicate('[[ $rc == 0 ]] && diff -qr "$dest" "$HOME/before"')).toBe(true);
  });

  it(`deploy ${mode} finishes an interrupted statechart upgrade on the next invocation`, async () => {
    const { direct, deploy, predicate } = await fixture();
    await direct(`${setup}
      ${enableStatechart}
      old_skill v0.17.0 statechart
      dest="$AGENTS_SKILLS_DIR/statechart"; rm "$PI_SKILLS_DIR/statechart"
      export real_cp="$(command -v cp)"
      mkdir "$HOME/fake"
      cat >"$HOME/fake/cp" <<'SH'
#!/bin/bash
for arg do
  if [[ $arg == "$INSTALL_SRC/skills/statechart/"* ]]; then
    if [[ -e $HOME/copied ]]; then exit 1; fi
    touch "$HOME/copied"
  fi
done
exec "$real_cp" "$@"
SH
      chmod +x "$HOME/fake/cp"`);
    await direct(`set +e; (set -e; PATH="$HOME/fake:$PATH" deploy_skills >/dev/null 2>&1); rc=$?; set -e`);
    expect(await predicate('[[ $rc == 1 && -e "$HOME/copied" && ! -L "$PI_SKILLS_DIR/statechart" ]]')).toBe(true);
    await deploy();
    expect(
      await predicate('[[ "$PI_SKILLS_DIR/statechart" -ef "$dest" ]] && diff -qr "$ROOT/skills/statechart" "$dest"'),
    ).toBe(true);
  });

  it(`deploy ${mode} upgrades a shipped statechart but preserves subsequent edits`, async () => {
    const { direct, deploy, predicate } = await fixture();
    await direct(`${setup}
      ${enableStatechart}
      old_skill v0.17.0 statechart
      dest="$AGENTS_SKILLS_DIR/statechart"`);
    await deploy();
    expect(await predicate('diff -qr "$ROOT/skills/statechart" "$dest"')).toBe(true);
    // Today's skill must itself be upgradable when the next release changes it.
    await direct(`INSTALL_SRC="$HOME/next"
      mkdir "$INSTALL_SRC"; cp -R "$ROOT/skills" "$INSTALL_SRC/"
      echo next >>"$INSTALL_SRC/skills/statechart/SKILL.md"
      rm "$PI_SKILLS_DIR/statechart"`);
    await deploy();
    expect(
      await predicate(
        'diff -qr "$INSTALL_SRC/skills/statechart" "$dest" && [[ "$PI_SKILLS_DIR/statechart" -ef "$dest" ]]',
      ),
    ).toBe(true);
    await direct('echo mine >"$dest/scripts/statechart-bstack"');
    await deploy();
    expect(
      await predicate(
        'grep -qx mine "$dest/scripts/statechart-bstack" && [[ "$PI_SKILLS_DIR/statechart" -ef "$dest" ]]',
      ),
    ).toBe(true);
  });
}

it.skipIf(process.platform !== "linux")("skill-copy protects linked roots ending in slash or dot", async () => {
  const { direct, predicate } = await fixture();
  await direct(`${legacyHandoff}
    mv "$AGENTS_SKILLS_DIR" "$HOME/foreign"; ln -s "$HOME/foreign" "$AGENTS_SKILLS_DIR"
    cp -R "$dest" "$HOME/before"
    for suffix in / /. ; do
      run_compiled install skill-copy -- "$ROOT/skills" "$AGENTS_SKILLS_DIR$suffix" handoff >/dev/null
    done`);
  expect(await predicate('diff -qr "$HOME/foreign/handoff" "$HOME/before"')).toBe(true);
});

it.skipIf(process.platform !== "linux")(
  "skill-copy and skill-links both skip an enabled foreign statechart",
  async () => {
    const { direct, predicate } = await fixture();
    await direct(`${ownedStatechart}
    rm "$link"
    echo mine >"$dest/SKILL.md"
    run_compiled install skill-copy -- "$ROOT/skills" "$AGENTS_SKILLS_DIR" statechart >/dev/null
    run_compiled install skill-links -- "$AGENTS_SKILLS_DIR" "$PI_SKILLS_DIR" statechart >/dev/null`);
    expect(await predicate('grep -qx mine "$dest/SKILL.md" && [[ ! -L "$link" ]]')).toBe(true);
  },
);

it.skipIf(process.platform !== "linux")(
  "skill-copy handles legacy handoff before the first copy, without a shell hash tool",
  async () => {
    const { direct, predicate } = await fixture();
    await direct(`${legacyHandoff}
    printf '#!/bin/sh\\nexit 1\\n' >"\${PATH%%:*}/sha256sum"; chmod +x "\${PATH%%:*}/sha256sum"
    rc=0; run_compiled install skill-copy -- "$HOME/missing" "$AGENTS_SKILLS_DIR" handoff >/dev/null 2>&1 || rc=$?`);
    expect(await predicate('[[ $rc == 1 && ! -e "$docs/handoff.md" && ! -e "$docs/keys.md" ]]')).toBe(true);
  },
);

it("deploy_skills removes the handoff resources an older release installed", async () => {
  const { direct, deploy, predicate } = await fixture();
  await direct(`${legacyHandoff}
    printf 'mine\\n' >"$AGENTS_SKILLS_DIR/handoff/resources/notes.md"`);
  await deploy();
  expect(
    await predicate(
      '[[ ! -e "$AGENTS_SKILLS_DIR/handoff/resources/handoff.md" && ! -e "$AGENTS_SKILLS_DIR/handoff/resources/keys.md" ]]',
    ),
  ).toBe(true);
  expect(await predicate('[[ -f "$AGENTS_SKILLS_DIR/handoff/resources/notes.md" ]]')).toBe(true);
  const missing = await direct(String.raw`while IFS= read -r link; do
    [[ -e "$AGENTS_SKILLS_DIR/handoff/$link" ]] || { _sc_out="$link"; break; }
  done < <(grep -oE 'resources/[a-z-]+\.md' "$AGENTS_SKILLS_DIR/handoff/SKILL.md" | sort -u)`);
  expect(missing).toBe("");
});

it.skipIf(process.platform !== "linux")("Linux retirement checks shipped bytes without a shell hash tool", async () => {
  const { direct, review, deploy, predicate } = await fixture();
  await review();
  await direct(`printf '#!/bin/sh\\nexit 1\\n' >"\${PATH%%:*}/sha256sum"
    chmod +x "\${PATH%%:*}/sha256sum"`);
  await deploy();
  expect(await predicate('[[ ! -e "$AGENTS_SKILLS_DIR/review" && ! -L "$PI_SKILLS_DIR/review" ]]')).toBe(true);
});

it.skipIf(process.platform !== "linux")("a retirement error stops deploy without a Bash retry", async () => {
  const { direct, review, predicate } = await fixture();
  await review();
  await direct(
    fakeCli(`case "$2" in
    skill-ids) cat "$HOME/base" ;;
    skill-retire) exit 23 ;;
  esac`),
  );
  await direct("rc=0; deploy_skills >/dev/null || rc=$?");
  expect(await direct('_sc_out="$rc"')).toBe("23");
  expect(await predicate('[[ -f "$AGENTS_SKILLS_DIR/review/SKILL.md" && -L "$PI_SKILLS_DIR/review" ]]')).toBe(true);
});

for (const action of ["deploy", "uninstall"] as const) {
  it(`retirement during ${action} preserves a Pi link to a name ending in a newline`, async () => {
    const { direct, review, predicate, [action]: run } = await fixture();
    await review();
    await direct(String.raw`other="$AGENTS_SKILLS_DIR/review"$'\n'
      mkdir "$other"
      ln -sfn "$other" "$PI_SKILLS_DIR/review"`);
    await run();
    expect(await predicate('[[ ! -e "$AGENTS_SKILLS_DIR/review" && "$PI_SKILLS_DIR/review" -ef "$other" ]]')).toBe(
      true,
    );
  });
}

it.skipIf(process.platform !== "linux")(
  "skill-retire warns and keeps a skill whose marker it cannot read",
  async (ctx) => {
    const { direct, review, predicate } = await fixture();
    if (await predicate("(( EUID == 0 ))")) ctx.skip("root can read mode 000 files");
    await review();
    const marker = await direct(`marker="$AGENTS_SKILLS_DIR/review/SKILL.md"
    chmod 000 "$marker"
    _sc_out="$marker"`);
    const output = await direct(
      `rc=0; _sc_out="$(run_compiled install skill-retire -- "$AGENTS_SKILLS_DIR" "$PI_SKILLS_DIR" 2>&1)" || rc=$?`,
    );
    expect(output).toContain(`warning: cannot read ${marker}`);
    expect(await predicate('[[ $rc == 0 && -f "$marker" && -L "$PI_SKILLS_DIR/review" ]]')).toBe(true);
  },
);

it.skipIf(process.platform !== "linux")("skill-retire rejects a lossy Pi root before any removal", async () => {
  const { direct, review, predicate } = await fixture();
  await direct('PI_SKILLS_DIR="$HOME/pi-�"');
  await review();
  await direct(String.raw`rc=0
    out="$(run_compiled install skill-retire -- "$AGENTS_SKILLS_DIR" "$HOME/pi-"$'\xff' 2>&1)" || rc=$?`);
  expect(await predicate('[[ $rc == 1 && "$out" == *"ambiguous skill directory"* ]]')).toBe(true);
  expect(await predicate('[[ -f "$AGENTS_SKILLS_DIR/review/SKILL.md" && -L "$PI_SKILLS_DIR/review" ]]')).toBe(true);
});

it("deploy_skills removes the council skill an older release installed, and its pi link", async () => {
  const { council, deploy, predicate } = await fixture();
  await council();
  await deploy();
  expect(await predicate('[[ ! -e "$AGENTS_SKILLS_DIR/council" ]]')).toBe(true);
  expect(await predicate('[[ ! -L "$HOME/.pi/agent/skills/council" ]]')).toBe(true);
});

it("deploy_skills keeps the files someone added to the old council skill, their own MANIFEST too", async () => {
  const { council, direct, quietDeploy, predicate } = await fixture();
  await council();
  await direct(String.raw`printf 'mine\n' >"$AGENTS_SKILLS_DIR/council/my-notes.md"
    printf 'my manifest\n' >"$AGENTS_SKILLS_DIR/council/MANIFEST"`);
  await quietDeploy();
  expect(await predicate('[[ ! -e "$AGENTS_SKILLS_DIR/council/SKILL.md" ]]')).toBe(true);
  expect(await predicate('grep -qx mine "$AGENTS_SKILLS_DIR/council/my-notes.md"')).toBe(true);
  expect(await predicate(`grep -qx 'my manifest' "$AGENTS_SKILLS_DIR/council/MANIFEST"`)).toBe(true);
});

it("deploy_skills keeps a council skill folder that is a link, and the files behind it", async () => {
  const { council, direct, deploy, predicate } = await fixture();
  await council();
  await direct(`mv "$AGENTS_SKILLS_DIR/council" "$BATS_TEST_TMPDIR/my-council"
    ln -s "$BATS_TEST_TMPDIR/my-council" "$AGENTS_SKILLS_DIR/council"`);
  await deploy();
  expect(
    await predicate('[[ -f "$BATS_TEST_TMPDIR/my-council/SKILL.md" && -f "$BATS_TEST_TMPDIR/my-council/MANIFEST" ]]'),
  ).toBe(true);
  expect(await predicate('[[ -L "$HOME/.pi/agent/skills/council" ]]')).toBe(true);
});

it("deploy_skills keeps a council skill that is not bercail's, even one that names a seat", async () => {
  const { council, direct, deploy, predicate } = await fixture();
  await council();
  await direct(
    String.raw`printf -- '---\nname: council\n---\n\nNot the bstack-council-gpt seat.\n' >"$AGENTS_SKILLS_DIR/council/SKILL.md"`,
  );
  await deploy();
  expect(await predicate(`grep -q 'Not the bstack-council-gpt seat' "$AGENTS_SKILLS_DIR/council/SKILL.md"`)).toBe(true);
  expect(await predicate('[[ -L "$HOME/.pi/agent/skills/council" ]]')).toBe(true);
});

it("uninstall removes the council skill an older release installed", async () => {
  const { council, uninstall, predicate } = await fixture();
  await council();
  await uninstall();
  expect(await predicate('[[ ! -e "$AGENTS_SKILLS_DIR/council" && ! -L "$HOME/.pi/agent/skills/council" ]]')).toBe(
    true,
  );
});

it("over 30 releases shipped the review skill that deploy_skills removes", async () => {
  const { direct, predicate } = await fixture();
  await direct('need_tag v0.17.4\nn="$(review_releases | wc -l)"');
  expect(await predicate("((n > 30))")).toBe(true);
});

// Keep the deploy in the caller, with the release stream on stdin, not in a predicate.
async function removesReviewSkills(fourth: number) {
  const { dir, direct, predicate } = await fixture();
  await direct(
    `n=0
    need_tag v0.17.4
    while IFS= read -r tag; do
      old_skill "$tag" review
      deploy_skills >/dev/null
      # A failed check writes its message to a file, as Bats' fail printed one: no shell variable the code could see.
      [[ ! -e "$AGENTS_SKILLS_DIR/review" ]] || { echo "an update keeps $tag's review skill: $(find "$AGENTS_SKILLS_DIR/review")" >"$BATS_TEST_TMPDIR/failure"; break; }
      [[ ! -L "$HOME/.pi/agent/skills/review" ]] || { echo "an update keeps the pi link to $tag's review skill" >"$BATS_TEST_TMPDIR/failure"; break; }
      n=$((n + 1))
    done < <(review_releases | awk -v k="$1" 'NR % 4 == k')`,
    String(fourth),
  );
  const failure = join(dir, "failure");
  expect(existsSync(failure) ? readFileSync(failure, "utf8") : "").toBe("");
  expect(await predicate("((n > 0))")).toBe(true);
}

it("deploy_skills removes the review skill the 1st, 5th, ... release installed, and its pi link", () =>
  removesReviewSkills(1));
it("deploy_skills removes the review skill the 2nd, 6th, ... release installed, and its pi link", () =>
  removesReviewSkills(2));
it("deploy_skills removes the review skill the 3rd, 7th, ... release installed, and its pi link", () =>
  removesReviewSkills(3));
it("deploy_skills removes the review skill the 4th, 8th, ... release installed, and its pi link", () =>
  removesReviewSkills(0));

it("deploy_skills keeps a review script someone edited and a file they added, and removes the rest", async () => {
  const { review, direct, quietDeploy, predicate } = await fixture();
  await review();
  await direct(String.raw`printf '# mine\n' >>"$AGENTS_SKILLS_DIR/review/scripts/publish-github.sh"
    printf 'mine\n' >"$AGENTS_SKILLS_DIR/review/notes.md"`);
  await quietDeploy();
  expect(
    await predicate(
      '[[ ! -e "$AGENTS_SKILLS_DIR/review/SKILL.md" && ! -e "$AGENTS_SKILLS_DIR/review/scripts/wait-comments.sh" ]]',
    ),
  ).toBe(true);
  expect(await predicate(`grep -qx '# mine' "$AGENTS_SKILLS_DIR/review/scripts/publish-github.sh"`)).toBe(true);
  expect(await predicate('grep -qx mine "$AGENTS_SKILLS_DIR/review/notes.md"')).toBe(true);
});

it("deploy_skills keeps a review skill whose scripts folder is a link, and the files behind it", async () => {
  const { review, direct, quietDeploy, predicate } = await fixture();
  await review();
  await direct(`mv "$AGENTS_SKILLS_DIR/review/scripts" "$BATS_TEST_TMPDIR/my-scripts"
    ln -s "$BATS_TEST_TMPDIR/my-scripts" "$AGENTS_SKILLS_DIR/review/scripts"`);
  await quietDeploy();
  expect(
    await predicate(
      '[[ -f "$BATS_TEST_TMPDIR/my-scripts/wait-comments.sh" && -f "$BATS_TEST_TMPDIR/my-scripts/publish-github.sh" ]]',
    ),
  ).toBe(true);
  expect(await predicate('[[ -L "$AGENTS_SKILLS_DIR/review/scripts" ]]')).toBe(true);
});

it("a dry run names each review file it would remove once, and removes none", async () => {
  const { review, direct, predicate } = await fixture();
  await review();
  await direct('out="$(DRY_RUN=1 deploy_skills 2>&1)"');
  expect(await predicate('[[ "$(grep -c "remove: $AGENTS_SKILLS_DIR/review/SKILL.md$" <<<"$out")" == 1 ]]')).toBe(true);
  expect(await predicate('[[ -f "$AGENTS_SKILLS_DIR/review/SKILL.md" && -L "$HOME/.pi/agent/skills/review" ]]')).toBe(
    true,
  );
});

it("deploy_skills keeps a folder of the old council skill that bercail never shipped there", async () => {
  const { council, direct, quietDeploy, predicate } = await fixture();
  await council();
  await direct('mkdir "$AGENTS_SKILLS_DIR/council/scripts"');
  await quietDeploy();
  expect(await predicate('[[ -d "$AGENTS_SKILLS_DIR/council/scripts" ]]')).toBe(true);
});

it("uninstall removes the review skill an older release installed", async () => {
  const { review, uninstall, predicate } = await fixture();
  await review();
  await uninstall();
  expect(await predicate('[[ ! -e "$AGENTS_SKILLS_DIR/review" && ! -L "$HOME/.pi/agent/skills/review" ]]')).toBe(true);
});

it("deploy_skills preserves a foreign path in the pi skills dir", async () => {
  const { direct, predicate } = await fixture();
  await direct(String.raw`rm -rf "$HOME/.agents" "$HOME/.pi"
    mkdir -p "$HOME/.pi/agent/skills/handoff"
    printf 'foreign\n' >"$HOME/.pi/agent/skills/handoff/SKILL.md"
    output="$(deploy_skills 2>&1)"`);
  expect(await predicate(`grep -q 'preserving pre-existing skill path' <<<"$output"`)).toBe(true);
  expect(await predicate(`grep -qx 'foreign' "$HOME/.pi/agent/skills/handoff/SKILL.md"`)).toBe(true);
});

it.skipIf(process.platform !== "linux")(
  "uninstall runs the installed CLI before removing share and returns its failure",
  async () => {
    const { direct, predicate } = await fixture();
    await direct(
      fakeCli(`case "$2" in
    skill-ids) cat "$HOME/base" ;;
    skill-remove) exit 23 ;;
  esac`),
    );
    await direct(`mkdir -p "$BERCAIL_SHARE_DIR" "$AGENTS_SKILLS_DIR"
    mv "$HOME/lib" "$BERCAIL_SHARE_DIR/lib"
    source "$BERCAIL_SHARE_DIR/lib/common.sh"
    for lib in detect shell-rc uninstall; do source "$ROOT/lib/$lib.sh"; done
    cp -R "$ROOT/skills/how" "$AGENTS_SKILLS_DIR/"
    YES=1 rc=0
    out="$(uninstall_bercail)" || rc=$?`);
    expect(await direct('_sc_out="$rc"')).toBe("23");
    expect(await predicate('[[ -f "$AGENTS_SKILLS_DIR/how/SKILL.md" && "$out" != *"uninstall complete"* ]]')).toBe(
      true,
    );
  },
);

for (const mode of ["compiled", "without a CLI"]) {
  it(`managed uninstall ${mode} keeps edits, additions, symlinks and foreign Pi links`, async () => {
    const { direct, predicate, uninstall } = await fixture();
    await direct(ownedStatechart);
    if (mode === "without a CLI") {
      await direct(`mkdir "$HOME/lib"; cp "$ROOT/lib/common.sh" "$HOME/lib/"; source "$HOME/lib/common.sh"`);
    }
    await direct(String.raw`base="$AGENTS_SKILLS_DIR" pi="$PI_SKILLS_DIR"
      for id in how why unslop bstack describe; do
        cp -R "$ROOT/skills/$id" "$base/"
        ln -s "$base/$id" "$pi/$id"
      done
      echo mine >"$base/how/SKILL.md"
      echo mine >"$base/why/notes"
      echo mine >"$dest/scripts/statechart-bstack"
      cp -R "$ROOT/skills/handoff" "$HOME/other"
      ln -s "$HOME/other" "$base/handoff"
      ln -s "$base/handoff" "$pi/handoff"
      mv "$base/describe/standard.md" "$HOME/standard.md"
      ln -s "$HOME/standard.md" "$base/describe/standard.md"
      other="$base/unslop"$'\n'
      mkdir "$other"
      ln -sfn "$other" "$pi/unslop"`);
    await uninstall();
    expect(
      await predicate(
        '[[ ! -e "$base/bstack" && ! -L "$pi/bstack" && ! -e "$base/unslop" && "$pi/unslop" -ef "$other" ]]',
      ),
    ).toBe(true);
    expect(await predicate('grep -qx mine "$base/how/SKILL.md" && grep -qx mine "$base/why/notes"')).toBe(true);
    expect(await predicate('grep -qx mine "$dest/scripts/statechart-bstack" && [[ "$link" -ef "$dest" ]]')).toBe(true);
    expect(
      await predicate(
        '[[ -L "$base/describe/standard.md" && -L "$base/handoff" && "$pi/handoff" -ef "$base/handoff" ]]',
      ),
    ).toBe(true);
  });
}

for (const [reason, setup] of [
  ["the source is gone", 'INSTALL_SRC="$HOME/gone"'],
  ["the source is the installed copy", 'INSTALL_SRC="$HOME/.agents"'],
  ["the skills root is a link", 'mv "$AGENTS_SKILLS_DIR" "$HOME/other"; ln -s "$HOME/other" "$AGENTS_SKILLS_DIR"'],
] as const) {
  it(`managed uninstall leaves current skills and their links when ${reason}`, async () => {
    const { direct, uninstall, predicate } = await fixture();
    await direct(`mkdir -p "$AGENTS_SKILLS_DIR" "$PI_SKILLS_DIR"
      cp -R "$ROOT/skills/how" "$AGENTS_SKILLS_DIR/"
      ln -s "$AGENTS_SKILLS_DIR/how" "$PI_SKILLS_DIR/how"
      ${setup}`);
    await uninstall();
    expect(await predicate('[[ "$PI_SKILLS_DIR/how" -ef "$AGENTS_SKILLS_DIR/how" ]]')).toBe(true);
  });
}

it("managed uninstall with a missing recorded clone still removes retired files", async () => {
  const { direct, predicate, council, uninstall } = await fixture();
  await council();
  await direct(String.raw`unset INSTALL_SRC
    lib="$BERCAIL_SHARE_DIR/lib-abcdef"
    mkdir -p "$lib"
    cp "$ROOT/lib/"{common.sh,skills.sh,retired-skills.json} "$lib/"
    source "$lib/common.sh"; source "$lib/skills.sh"
    printf '%s\n' "$HOME/gone" >"$BERCAIL_SOURCE_PATH_FILE"
    cp -R "$ROOT/skills/how" "$AGENTS_SKILLS_DIR/"`);
  await uninstall();
  expect(await predicate('[[ -f "$AGENTS_SKILLS_DIR/how/SKILL.md" && ! -e "$AGENTS_SKILLS_DIR/council" ]]')).toBe(true);
});

for (const origin of ["explicit", "recorded", "clone"]) {
  it(`managed uninstall keeps a trailing newline in the ${origin} source path`, async () => {
    const { direct, predicate, uninstall } = await fixture();
    await direct(String.raw`real="$HOME/source"$'\n'
      for tree in "$real" "$HOME/source"; do
        mkdir -p "$tree/config" "$tree/skills/how" "$tree/skills/why"
        : >"$tree/install.sh"
        printf '%s' "$tree" >"$tree/skills/how/SKILL.md"
        printf '%s' "$tree" >"$tree/skills/why/SKILL.md"
      done
      mkdir -p "$AGENTS_SKILLS_DIR" "$PI_SKILLS_DIR"
      cp -R "$HOME/source/skills/how" "$real/skills/why" "$AGENTS_SKILLS_DIR/"
      ln -s "$AGENTS_SKILLS_DIR/how" "$PI_SKILLS_DIR/how"`);
    await direct(selectSource, origin);
    await uninstall();
    expect(
      await predicate('[[ "$PI_SKILLS_DIR/how" -ef "$AGENTS_SKILLS_DIR/how" && ! -e "$AGENTS_SKILLS_DIR/why" ]]'),
    ).toBe(true);
  });
}

it.skipIf(process.platform !== "linux")(
  "managed uninstall previews links before trees, then statechart and retired files",
  async () => {
    const { direct, predicate, council } = await fixture();
    await direct(ownedStatechart);
    await council();
    await direct(`for id in how why; do
      cp -R "$ROOT/skills/$id" "$AGENTS_SKILLS_DIR/"
      ln -s "$AGENTS_SKILLS_DIR/$id" "$PI_SKILLS_DIR/$id"
    done
    mkdir -p "$BERCAIL_CONFIG_DIR"
    printf '%s\\n' '[bstack]' 'statechart = true' >"$BERCAIL_USER_CONFIG"
    rc=0; out="$(run_compiled install skill-remove --dry-run -- "$ROOT/skills" "$AGENTS_SKILLS_DIR" "$PI_SKILLS_DIR" 2>&1)" || rc=$?`);
    expect(await direct('_sc_out="$rc"')).toBe("0");
    expect(
      await predicate(
        `[[ "$out" == *"[dry-run] rm -f $PI_SKILLS_DIR/how"*"rm -f $PI_SKILLS_DIR/why"*"rm -rf $AGENTS_SKILLS_DIR/how"*"rm -rf $dest"*"rm -f $AGENTS_SKILLS_DIR/council/SKILL.md"* ]]`,
      ),
    ).toBe(true);
    expect(
      await predicate(
        '[[ -L "$PI_SKILLS_DIR/how" && -f "$dest/SKILL.md" && -f "$AGENTS_SKILLS_DIR/council/SKILL.md" ]]',
      ),
    ).toBe(true);
    expect(await predicate('[[ "$(DRY_RUN=1 remove_managed_skills)" == "$out" ]]')).toBe(true);
    await direct("remove_managed_skills >/dev/null");
    expect(
      await predicate('[[ ! -L "$PI_SKILLS_DIR/how" && ! -e "$dest" && ! -e "$AGENTS_SKILLS_DIR/council" ]]'),
    ).toBe(true);
  },
);

it("uninstall scrubs the pi skill links", async () => {
  const { direct, deploy, uninstall, predicate } = await fixture();
  await direct('rm -rf "$HOME/.agents" "$HOME/.pi"');
  await deploy();
  expect(await predicate('[[ -L "$HOME/.pi/agent/skills/handoff" ]]')).toBe(true);
  await uninstall();
  expect(await predicate('[[ ! -e "$HOME/.pi/agent/skills/handoff" ]]')).toBe(true);
  expect(await predicate('[[ ! -d "$AGENTS_SKILLS_DIR/handoff" ]]')).toBe(true);
});

async function copiedLibrary(name: string) {
  const { direct, predicate } = await fixture();
  await direct("deploy_lib >/dev/null");
  expect(await predicate('cmp -s "$ROOT/skills/handoff/scripts/$1" "$BERCAIL_SHARE_DIR/lib/$1"', name)).toBe(true);
  expect(await predicate('cmp -s "$ROOT/skills/handoff/scripts/$1" "$ROOT/lib/$1"', name)).toBe(true);
  if (name !== "git-backend.sh") expect(await predicate('[[ ! -L "$BERCAIL_SHARE_DIR/lib/$1" ]]', name)).toBe(true);
}

it("deploy_lib copies git-backend.sh next to the other libs", () => copiedLibrary("git-backend.sh"));
it("deploy_lib copies pi-log.sh next to the other libs", () => copiedLibrary("pi-log.sh"));
it("deploy_lib copies toml.sh next to the other libs", () => copiedLibrary("toml.sh"));

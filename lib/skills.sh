#!/usr/bin/env bash
# shellcheck shell=bash

# Pi does not discover ~/.agents/skills: each skill gets a link in Pi's dir.
PI_SKILLS_DIR="${HOME}/.pi/agent/skills"
# Shipped SHA-256s for the Bash fallback, from git log -- skills/<id>.
BERCAIL_RETIRED_SKILLS="$(<"${BASH_SOURCE[0]%skills.sh}retired-skills.json")"

# The skills to deploy and give bstack's agents. statechart only when [bstack]
# statechart = true, which also installs its tla-ts and Lean.
_skill_ids() {
  printf '%s\n' "${BERCAIL_SKILL_IDS[@]}"
  if statechart_enabled; then
    printf 'statechart\n'
  fi
}

_skill_link_is_ours() {
  local link="$1" skill_id="$2"
  [[ -L "$link" ]] || return 1
  local resolved canonical
  resolved="$(realpath "$link" 2>/dev/null)" || return 1
  canonical="$(realpath "$(skill_canonical_dir "$skill_id")" 2>/dev/null)" || return 1
  [[ -n "$resolved" && -n "$canonical" && "$resolved" == "$canonical" ]]
}

ensure_skill_symlink() {
  local dest_parent="$1" skill_id="$2"
  local dest link
  dest="$(skill_canonical_dir "$skill_id")"
  link="${dest_parent}/${skill_id}"

  [[ "$dest_parent" == "$AGENTS_SKILLS_DIR" ]] && return 0
  ensure_dir "$dest_parent"

  if [[ -L "$link" ]]; then
    if _skill_link_is_ours "$link" "$skill_id"; then
      info "unchanged: skill link $link"
      return 0
    fi
    warn "preserving pre-existing skill link $link -> $(readlink "$link")"
    return 0
  fi
  if [[ -e "$link" ]]; then
    warn "preserving pre-existing skill path $link (not a symlink to $dest)"
    return 0
  fi

  info "link skill: $link -> $dest"
  run ln -s "$dest" "$link"
}

remove_managed_skill_symlink() {
  local skill_id="$1" link="$PI_SKILLS_DIR/$1"
  # Command substitution in _skill_link_is_ours drops trailing newlines.
  [[ -L "$link" && "$link" -ef "$(skill_canonical_dir "$skill_id")" ]] || return 0
  _skill_link_is_ours "$link" "$skill_id" || return 0
  info "remove: $link"
  run rm -f "$link"
}

deploy_skill_tree() {
  local skill_id="$1" src_root="$2/$1" dest_root
  dest_root="$(skill_canonical_dir "$skill_id")"
  ensure_dir "$dest_root"
  [[ -d "$src_root" ]] || {
    warn "skill source missing: $src_root"
    return 1
  }
  deploy_tree "$src_root" "$dest_root"
  # Older releases shipped a file list for the curl install.
  run rm -f "$dest_root/MANIFEST"
  if [[ -d "$dest_root/scripts" ]]; then
    run find "$dest_root/scripts" -type f -exec chmod +x {} +
  fi
}

# Selection doubles as the Linux CLI probe. Only the two complete lists this
# release can deploy may supply path names. A source install may have no CLI.
_compiled_skill_ids() {
  local ids base paths="$1/$AGENTS_SKILLS_DIR/$PI_SKILLS_DIR/$BERCAIL_USER_CONFIG/"
  # Both the config path and the returned skill names must match case exactly.
  shopt -q nocasematch && return 1
  [[ "$OSTYPE" == linux* && "$BERCAIL_USER_CONFIG" == "$HOME/.config/bercail/config.toml" ]] || return 1
  # Node can't distinguish a literal U+FFFD from a lossy argument. The final
  # / keeps trailing newlines when checking the UTF-8 round trip through jq.
  [[ "$paths" != *$'\xef\xbf\xbd'* && "$(jq -Rrs . <<<"$paths" 2>/dev/null)" == "$paths" ]] || return 1
  ids="$(run_compiled install skill-ids </dev/null 2>/dev/null)" || return 1
  printf -v base '%s\n' "${BERCAIL_SKILL_IDS[@]}"
  [[ "$ids" == "${base%$'\n'}" || "$ids" == "${base}statechart" ]] || return 1
  printf '%s\n' "$ids"
}

deploy_skills() {
  local skill_id ids src status compiled=0
  local -a skills=() args=() retire_source=() stale=()
  if src="$(_skill_source)"; then
    retire_source=("$src")
  else
    # As in install_src_dir, use the release if the recorded tree is gone.
    src="${src:-$BERCAIL_RELEASE_DIR/skills}"
  fi
  ensure_dir "$AGENTS_SKILLS_DIR"
  if ids="$(_compiled_skill_ids "$src")"; then
    compiled=1
    mapfile -t skills <<<"$ids"
    [[ "$DRY_RUN" -ne 1 ]] || args+=(--dry-run)
    run_compiled install skill-copy "${args[@]}" -- "$src" "$AGENTS_SKILLS_DIR" "${skills[@]}" || return
    run_compiled install skill-links "${args[@]}" --source="$src" -- "$AGENTS_SKILLS_DIR" "$PI_SKILLS_DIR" "${skills[@]}" || return
  else
    while IFS= read -r skill_id; do
      case "$skill_id" in
        handoff)
          if ! _handoff_resources "$src" stale; then
            warn "keeping $AGENTS_SKILLS_DIR/handoff: linked path or unrecognized handoff skill"
            continue
          fi
          if ((${#stale[@]})); then run rm -f "${stale[@]}" || return; fi
          ;;
        design-principles|project-goals|empirical-research|code-review)
          if ! _deployable_judgment_skill "$skill_id"; then
            warn "keeping $AGENTS_SKILLS_DIR/$skill_id: another $skill_id skill is there; move it to use bercail's"
            continue
          fi
          ;;
        statechart)
          if ! _deployable_statechart "$src"; then
            warn "keeping $AGENTS_SKILLS_DIR/statechart: another statechart skill is there; move it to use bercail's"
            continue
          fi
          ;;
      esac
      skills+=("$skill_id")
    done < <(_skill_ids)
    for skill_id in "${skills[@]}"; do
      # An || here would disable errexit inside deploy_tree's copy loop.
      deploy_skill_tree "$skill_id" "$src"
      status=$?
      ((status == 0)) || return "$status"
    done
    for skill_id in "${skills[@]}"; do
      ensure_skill_symlink "$PI_SKILLS_DIR" "$skill_id" || return
    done
  fi
  # Avoid a fourth CLI start when there is nothing to retire.
  [[ -e "$AGENTS_SKILLS_DIR/statechart" || -d "$AGENTS_SKILLS_DIR/council" || -d "$AGENTS_SKILLS_DIR/review" ]] || return 0
  _skill_roots_unlinked || return 0
  if ((compiled)); then
    run_compiled install skill-retire "${args[@]}" -- "$AGENTS_SKILLS_DIR" "$PI_SKILLS_DIR" "${retire_source[@]}"
    return
  fi
  if ((${#retire_source[@]})) && ! statechart_enabled; then remove_statechart_skill "$src" || return; fi
  remove_retired_skills
}

# Walk back to HOME without resolving link/.. or overlooking a link before /.
_canonical_skills_unlinked() {
  local root="$AGENTS_SKILLS_DIR"
  [[ "/$root/" != */../* ]] || return 1
  while [[ -n "$root" && "$root" != "$HOME" ]]; do
    [[ ! -L "$root" ]] || return 1
    [[ "$root" == */* ]] || break
    root="${root%/*}"
  done
  return 0
}

# The four judgment defaults share names with personal skills. Only update ours.
_deployable_judgment_skill() {
  local dest="$AGENTS_SKILLS_DIR/$1"
  _canonical_skills_unlinked && [[ ! -L "$dest" ]] || return 1
  [[ -e "$dest" ]] || return 0
  [[ ! -L "$dest/SKILL.md" && -f "$dest/SKILL.md" ]] && grep -qxF '# managed by bercail (bstack)' -- "$dest/SKILL.md"
}

# Check the old marker even if both documents were edited. An older source
# could also write through a link or overwrite an edit in the copy pass.
_handoff_resources() {
  local dest="$AGENTS_SKILLS_DIR/handoff" src="$1/handoff" paths path legacy=0
  local -n files="$2"
  _canonical_skills_unlinked && [[ ! -L "$dest" && ! -L "$dest/resources" && ! -L "$dest/SKILL.md" ]] || return 1
  paths="$(jq -er '.handoff | del(.["SKILL.md"]) | keys_unsorted[]' <<<"$BERCAIL_RETIRED_SKILLS")" || return 1
  while IFS= read -r path; do
    [[ -L "$dest/$path" || -e "$dest/$path" ]] || continue
    legacy=1
    if [[ -e "$src/$path" || -L "$src/$path" ]]; then
      [[ ! -L "$dest/$path" && -f "$dest/$path" && ! -L "$src/$path" && -f "$src/$path" ]] || return 1
      cmp -s "$dest/$path" "$src/$path" || return 1
    elif [[ ! -L "$dest/$path" && -f "$dest/$path" ]] && _retired_skill_file_shipped handoff "$path"; then
      files+=("$dest/$path")
    fi
  done <<<"$paths"
  ((legacy)) || return 0
  [[ -f "$dest/SKILL.md" ]] || return 1
  _retired_skill_file_shipped handoff SKILL.md && return 0
  # A local clone's own marker can authorize its Pi link, not a removal.
  [[ ${#files[@]} == 0 && ! -L "$src/SKILL.md" && -f "$src/SKILL.md" ]] && cmp -s "$dest/SKILL.md" "$src/SKILL.md"
}

# sha256 of a file, hex. macOS has shasum, not sha256sum.
_skill_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum <"$1" | cut -d' ' -f1
  else
    shasum -a 256 <"$1" | cut -d' ' -f1
  fi
}

# A skill an older release installed and this one no longer ships: the files it
# shipped, byte for byte, and its Pi link. Its SKILL.md must be one bercail
# shipped. bercail copies skills, so a linked folder or file is someone's, and a
# file someone added or edited keeps the folder.
remove_retired_skill() {
  local id="$1" dest path file dir dirs=" "
  dest="$(skill_canonical_dir "$id")"
  [[ ! -L "$dest" && ! -L "$dest/SKILL.md" && -f "$dest/SKILL.md" ]] || return 0
  _retired_skill_file_shipped "$id" SKILL.md || return 0
  remove_managed_skill_symlink "$id" || return
  while IFS= read -r path; do
    [[ "$path" != */* || "$dirs" == *" ${path%/*} "* ]] || dirs+="${path%/*} "
    file="$dest/$path"
    [[ -f "$file" && ! -L "$file" && ! -L "${file%/*}" ]] || continue
    _retired_skill_file_shipped "$id" "$path" || continue
    info "remove: $file"
    run rm -f "$file" || return
  done < <(jq -r --arg id "$id" '.[$id] | keys_unsorted[]' <<<"$BERCAIL_RETIRED_SKILLS")
  for dir in $dirs; do
    [[ ! -d "$dest/$dir" || -L "$dest/$dir" ]] || run rmdir "$dest/$dir" 2>/dev/null || true
  done
  run rmdir "$dest" 2>/dev/null || warn "kept $dest: it holds files bercail did not install"
}

# Whether skill ID's PATH, as installed, is a file bercail shipped.
_retired_skill_file_shipped() {
  local sum
  sum="$(_skill_sha256 "$(skill_canonical_dir "$1")/$2")" || return 1
  jq -e --arg id "$1" --arg path "$2" --arg sum "$sum" \
    '.[$id][$path] | index($sum) != null' <<<"$BERCAIL_RETIRED_SKILLS" >/dev/null
}

# The skills v0.18 removed.
remove_retired_skills() {
  remove_retired_skill council || return
  remove_retired_skill review
}

# No statechart skill yet, or bercail's, found by bstack's wrapper in it.
# Another one in the same place (pstack's own) is never written over or removed.
_statechart_skill_ours() {
  local dest wrapper
  dest="$(skill_canonical_dir statechart)"
  wrapper="$dest/scripts/statechart-bstack"
  [[ ! -L "$dest" && ! -L "$dest/scripts" && ! -L "$wrapper" ]] || return 1
  [[ ! -e "$dest" || -f "$wrapper" ]]
}

# A partial upgrade mixes shipped versions. Check each path, and require
# find's empty end record before trusting that we saw them all.
_deployable_statechart() {
  local dest="$AGENTS_SKILLS_DIR/statechart" src="$1/statechart" file path
  _canonical_skills_unlinked && _statechart_skill_ours || return 1
  [[ -e "$dest" ]] || return 0
  [[ -f "$dest/SKILL.md" ]] || return 1
  _skill_copy_unchanged "$1" statechart && return 0
  while IFS= read -r -d '' file; do
    [[ -n "$file" ]] || return 0
    path="${file#"$dest"/}"
    [[ ! -L "$file" && ! -L "$src/$path" ]] || return 1
    if [[ -d "$file" ]]; then
      [[ -d "$src/$path" ]] && continue
      [[ ! -e "$src/$path" ]] && jq -e --arg dir "$path/" '.statechart | any(keys[]; startswith($dir))' \
        <<<"$BERCAIL_RETIRED_SKILLS" >/dev/null || return 1
    else
      [[ -f "$file" && ( ! -e "$src/$path" || -f "$src/$path" ) ]] || return 1
      cmp -s "$file" "$src/$path" || _retired_skill_file_shipped statechart "$path" || return 1
    fi
  done < <(find "$dest" -mindepth 1 -print0 && printf '\0')
  return 1
}

# bercail's statechart skill and its link.
remove_statechart_skill() {
  local dest
  dest="$(skill_canonical_dir statechart)"
  _statechart_skill_ours && _skill_copy_unchanged "$1" statechart || return 0
  remove_managed_skill_symlink statechart || return
  info "remove: $dest"
  run rm -rf "$dest"
}

# With no compiled CLI, require the same unlinked, unchanged copy as skill-remove.
_skill_copy_unchanged() {
  local src="$1/$2" dest="$AGENTS_SKILLS_DIR/$2" special
  [[ -f "$src/SKILL.md" && -d "$dest" && ! "$src" -ef "$dest" ]] || return 1
  special="$(find "$src" "$dest" ! -type f ! -type d -print 2>/dev/null)" || return 1
  [[ -z "$special" ]] && diff -qr -- "$src" "$dest" >/dev/null 2>&1
}

# Like install_src_dir, but $(...) would strip a trailing newline and let a
# different source authorize deletion. A usable but untrusted record still
# supplies copies. Only a successful return can authorize removal.
_skill_source() {
  local tree="${BASH_SOURCE[0]%/*}/.." status=0
  if [[ -n "${INSTALL_SRC:-}" ]]; then
    tree="$INSTALL_SRC"
  elif [[ -f "$tree/install.sh" && -d "$tree/config" ]]; then
    CDPATH="" cd -P -- "$tree" || return 1
    tree="$PWD"
  elif [[ -e "$BERCAIL_SOURCE_PATH_FILE" || -L "$BERCAIL_SOURCE_PATH_FILE" ]]; then
    [[ -f "$BERCAIL_SOURCE_PATH_FILE" ]] || return 1
    IFS= read -r -d '' tree <"$BERCAIL_SOURCE_PATH_FILE" && return 1
    [[ ! -L "$BERCAIL_SOURCE_PATH_FILE" && "$tree" == /*$'\n' ]] || status=1
    tree="${tree%$'\n'}"
    [[ -n "$tree" && -f "$tree/install.sh" && -d "$tree/config" ]] || return 1
  else
    tree="$BERCAIL_RELEASE_DIR"
  fi
  printf '%s/skills' "$tree"
  return "$status"
}

_skill_roots_unlinked() {
  [[ ! -L "$HOME/.agents" && ! -L "$AGENTS_SKILLS_DIR" && ! -L "$HOME/.pi" && ! -L "$HOME/.pi/agent" && ! -L "$PI_SKILLS_DIR" ]]
}

remove_managed_skills() {
  local src id dest
  local -a args=() trees=()
  _skill_roots_unlinked || return 0
  # Retired files have their own inventory even when the recorded clone is gone.
  src="$(_skill_source)" || src=""
  if _compiled_skill_ids "$src" >/dev/null; then
    [[ "$DRY_RUN" -ne 1 ]] || args+=(--dry-run)
    if [[ -n "$src" ]]; then
      run_compiled install skill-remove "${args[@]}" -- "$src" "$AGENTS_SKILLS_DIR" "$PI_SKILLS_DIR"
    else
      run_compiled install skill-retire "${args[@]}" -- "$AGENTS_SKILLS_DIR" "$PI_SKILLS_DIR"
    fi
    return
  fi
  if [[ -z "$src" ]]; then remove_retired_skills; return; fi
  for id in "${BERCAIL_SKILL_IDS[@]}"; do
    _skill_copy_unchanged "$src" "$id" || continue
    remove_managed_skill_symlink "$id" || return
    trees+=("$(skill_canonical_dir "$id")")
  done
  for dest in "${trees[@]}"; do
    info "remove: $dest"
    run rm -rf "$dest" || return
  done
  remove_statechart_skill "$src" || return
  remove_retired_skills
}

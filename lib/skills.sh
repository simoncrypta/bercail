#!/usr/bin/env bash
# shellcheck shell=bash

# Pi does not discover ~/.agents/skills: each skill gets a link in Pi's dir.
PI_SKILLS_DIR="${HOME}/.pi/agent/skills"
# Keep the shipped SHA-256s in memory: uninstall removes lib/ before it
# asks about skills. Each file's versions come from git log -- skills/<id>.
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
  resolved="$(realpath "$link" 2>/dev/null || true)"
  canonical="$(realpath "$(skill_canonical_dir "$skill_id")" 2>/dev/null || true)"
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
  local dest_parent="$1" skill_id="$2"
  local link="${dest_parent}/${skill_id}"
  [[ -L "$link" ]] || return 0
  _skill_link_is_ours "$link" "$skill_id" || return 0
  info "remove: $link"
  run rm -f "$link"
}

scrub_managed_skill_extra_links() {
  local skill_id
  while IFS= read -r skill_id; do
    [[ -n "$skill_id" ]] || continue
    remove_managed_skill_symlink "$PI_SKILLS_DIR" "$skill_id"
  done < <(printf '%s\n' "${BERCAIL_SKILL_IDS[@]}")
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
  local skill_id ids src compiled=0
  local -a skills=() args=()
  src="$(install_src_dir)/skills"
  ensure_dir "$AGENTS_SKILLS_DIR"
  # Folded into the handoff skill; a copy left behind would be read as current.
  run rm -f "$(skill_canonical_dir handoff)/resources/handoff.md" "$(skill_canonical_dir handoff)/resources/keys.md"
  if ids="$(_compiled_skill_ids "$src")"; then compiled=1; else ids="$(_skill_ids)"; fi
  while IFS= read -r skill_id; do
    [[ -n "$skill_id" ]] || continue
    if [[ "$skill_id" == statechart ]] && ! _statechart_skill_ours; then
      warn "keeping $(skill_canonical_dir statechart): another statechart skill is there; move it to use bercail's"
      continue
    fi
    skills+=("$skill_id")
  done <<<"$ids"
  if ((compiled)); then
    [[ "$DRY_RUN" -ne 1 ]] || args+=(--dry-run)
    run_compiled install skill-copy "${args[@]}" -- "$src" "$AGENTS_SKILLS_DIR" "${skills[@]}" || return
    run_compiled install skill-links "${args[@]}" -- "$AGENTS_SKILLS_DIR" "$PI_SKILLS_DIR" "${skills[@]}" || return
  else
    for skill_id in "${skills[@]}"; do
      deploy_skill_tree "$skill_id" "$src"
    done
    for skill_id in "${skills[@]}"; do
      ensure_skill_symlink "$PI_SKILLS_DIR" "$skill_id" || return
    done
  fi
  if ((compiled)); then
    if [[ -e "$AGENTS_SKILLS_DIR/statechart" ]]; then
      args+=(--check-statechart)
    elif [[ ! -d "$AGENTS_SKILLS_DIR/council" && ! -d "$AGENTS_SKILLS_DIR/review" ]]; then
      return 0
    fi
    run_compiled install skill-retire "${args[@]}" -- "$AGENTS_SKILLS_DIR" "$PI_SKILLS_DIR"
  else
    statechart_enabled || remove_statechart_skill
    remove_retired_skills
  fi
}

# sha256 of a file, hex. macOS has shasum, not sha256sum.
_skill_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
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
  # realpath in command substitution loses trailing newlines.
  if [[ "$PI_SKILLS_DIR/$id" -ef "$dest" ]]; then
    remove_managed_skill_symlink "$PI_SKILLS_DIR" "$id"
  fi
  while IFS= read -r path; do
    [[ "$path" != */* || "$dirs" == *" ${path%/*} "* ]] || dirs+="${path%/*} "
    file="$dest/$path"
    [[ -f "$file" && ! -L "$file" && ! -L "${file%/*}" ]] || continue
    _retired_skill_file_shipped "$id" "$path" || continue
    info "remove: $file"
    run rm -f "$file"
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
  remove_retired_skill council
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

# bercail's statechart skill and its link.
remove_statechart_skill() {
  local dest
  dest="$(skill_canonical_dir statechart)"
  [[ -e "$dest" ]] && _statechart_skill_ours || return 0
  if [[ "$PI_SKILLS_DIR/statechart" -ef "$dest" ]]; then
    remove_managed_skill_symlink "$PI_SKILLS_DIR" statechart
  fi
  info "remove: $dest"
  run rm -rf "$dest"
}

remove_managed_skills() {
  local skill_id dest
  scrub_managed_skill_extra_links
  while IFS= read -r skill_id; do
    [[ -n "$skill_id" ]] || continue
    dest="$(skill_canonical_dir "$skill_id")"
    if [[ -d "$dest" ]]; then
      info "remove: $dest"
      run rm -rf "$dest"
    fi
  done < <(printf '%s\n' "${BERCAIL_SKILL_IDS[@]}")
  remove_statechart_skill
  remove_retired_skills
}

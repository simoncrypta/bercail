#!/usr/bin/env bash
# shellcheck shell=bash
# bstack: bercail's agent setup on Pi. Your own Claude and ChatGPT logins sit
# behind it, and bercail's workflow on top. [bstack] in config.toml maps roles to
# models.

BSTACK_MARKER="managed by bercail (bstack)"
# Paths below expand at source time. Same default as lib/common.sh: an unset
# share dir would otherwise become /pi/...
: "${BERCAIL_SHARE_DIR:=${HOME}/.local/share/bercail}"
BSTACK_ROLES=(lead build judge)
# The Pi profile lives in bercail's share dir: Pi's own files stay the person's,
# and every launch names this dir with flags.
BSTACK_PI_DIR="${BERCAIL_SHARE_DIR}/pi"
BSTACK_PI_TEMPLATES="${XDG_CONFIG_HOME:-$HOME/.config}/herdr-core/templates"
# The bridge declares the Pi it needs (peerDependencies); pi's min in lib/deps.json follows it.
BSTACK_PI_BRIDGE="npm:pi-claude-bridge@0.13.4"
# Claude Code refuses a prompt within min(max output, 20k) + 3k tokens of the
# window, so Pi's default 16384 reserve compacts too late on the bridge. 40k
# compacts first, with room for the tool results Pi only estimates.
BSTACK_PI_BRIDGE_RESERVE=40000
# johnlindquist/pi-emphasis, vendored at the commit lib/deps.json knows
# (bstack/pi/extensions/pi-emphasis/UPSTREAM.md): pills and icons in replies.
BSTACK_PI_EMPHASIS="extensions/pi-emphasis/index.ts"
# @mdream/js, vendored at the version lib/deps.json knows (its UPSTREAM.md):
# web-fetch.ts turns HTML into Markdown with it. web-reader.ts is the web reader's half.
BSTACK_PI_WEB_FETCH=(extensions/web-fetch.ts extensions/web-reader.ts extensions/mdream/dist/index.mjs extensions/mdream/dist/plugins.mjs
  extensions/mdream/dist/_chunks/{const,markdown-processor,parse,plugin,src,tag-overrides,tailwind,url}.mjs)
BSTACK_PI_RENDERED=(instructions.md agents/bstack-builder.md agents/bstack-judge.md
  agents/bstack-autopilot.md agents/bstack-headless.md agents/bstack-pr-review.md agents/bstack-web-reader.md prompts/validate.md
  prompts/handoff.md prompts/autopilot.md prompts/how.md prompts/why.md
  prompts/unslop.md prompts/pr-review.md prompts/bstack-setup.md prompts/statechart.md)
# herdr-core templates older releases rendered, which herdr-core ran through sh:
# the roles, now in roles.json, and the council's seats, removed in v0.18.
BSTACK_PI_RETIRED=(bstack-builder bstack-judge bstack-autopilot bstack-builder-fable bstack-builder-gpt bstack-judge-fable
  bstack-council-claude bstack-council-gpt bstack-council-grok)

# --- config.toml --------------------------------------------------------------

# shellcheck source=lib/toml.sh
source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"

_bstack_gpt_only() {
  [[ "$(toml_value "$BERCAIL_USER_CONFIG" bstack gpt_only false)" == true ]]
}

# Keys and values from before v0.18, when Grok and a fallback list existed:
# each one is ignored, and said so, rather than refused.
bstack_warn_old_config() {
  local role
  [[ -z "$(toml_value "$BERCAIL_USER_CONFIG" bstack grok)" ]] \
    || warn '[bstack] grok is ignored: bstack no longer uses xAI; remove it from config.toml'
  [[ -z "$(toml_value "$BERCAIL_USER_CONFIG" bstack fallback)" ]] \
    || warn '[bstack] fallback is ignored: a limited role now pauses without a stand-in; remove it from config.toml'
  for role in "${BSTACK_ROLES[@]}"; do
    [[ "$(toml_value "$BERCAIL_USER_CONFIG" bstack "$role")" != grok ]] \
      || warn "[bstack] $role = \"grok\" is ignored: $role uses gpt; set it to claude or gpt"
  done
}

# config.toml writes a variant as model#high; Pi's --model takes model:high.
_bstack_pi_model_id() {
  printf '%s' "${1/\#/:}"
}

# --no-extensions: only the -e files here load, none of the person's or a repo's.
# The launchers add Entire's where a repo has it on (src/entireExtension.ts).
_bstack_pi_model_argv() {
  BSTACK_PI_ARGV=(pi)
  [[ -z "$1" ]] || BSTACK_PI_ARGV+=(--model "$(_bstack_pi_model_id "$1")")
  [[ ${BSTACK_GPT_ONLY:-0} == 1 ]] || BSTACK_PI_ARGV+=(-e "$BSTACK_PI_BRIDGE")
  BSTACK_PI_ARGV+=(--no-extensions -e "$BSTACK_PI_DIR/extensions/fallback.ts")
}

# The pi argv a bstack agent runs, into BSTACK_PI_ARGV. Skills are named because
# settings.json may filter them out.
_bstack_pi_argv() {
  local brief="${2:-}" id
  _bstack_pi_model_argv "$1"
  # Register web_search before the guard checks the active tools for the Exa key.
  BSTACK_PI_ARGV+=(-e "$BSTACK_PI_DIR/extensions/web-search.ts" -e "$BSTACK_PI_DIR/extensions/guard.ts"
    -e "$BSTACK_PI_DIR/extensions/siblings.ts" -e "$BSTACK_PI_DIR/$BSTACK_PI_EMPHASIS" -e "$BSTACK_PI_DIR/extensions/actor.ts"
    -e "$BSTACK_PI_DIR/extensions/web-fetch.ts")
  BSTACK_PI_ARGV+=(--prompt-template "$BSTACK_PI_DIR/prompts"
    --append-system-prompt "$BSTACK_PI_DIR/instructions.md")
  [[ -z "$brief" ]] || BSTACK_PI_ARGV+=(--append-system-prompt "$BSTACK_PI_DIR/agents/$brief.md")
  for id in "${BERCAIL_SKILL_IDS[@]}"; do
    BSTACK_PI_ARGV+=(--skill "$(skill_canonical_dir "$id")")
  done
  if statechart_enabled; then
    BSTACK_PI_ARGV+=(--skill "$(skill_canonical_dir statechart)")
  fi
}

# bercail review-pr's reviewer, into BSTACK_PI_ARGV: the judge's model, the
# read-only tools, and review.ts, which keeps it in the stack dir. No skills,
# prompt templates, or context files: the pr-review rules and the description
# standard are its whole brief. --no-approve: no project's .pi/ ever loads, so
# a PR's own extensions never run, whatever Pi's trust settings say.
_bstack_pi_review_argv() {
  _bstack_pi_model_argv "$1"
  BSTACK_PI_ARGV+=(-e "$BSTACK_PI_DIR/extensions/review.ts" --tools "read,grep,find,ls"
    --no-skills --no-prompt-templates --no-context-files --no-approve
    --append-system-prompt "$BSTACK_PI_DIR/agents/bstack-pr-review.md"
    --append-system-prompt "$(skill_canonical_dir describe)/standard.md")
}

# The web reader, into BSTACK_PI_ARGV: a fresh Pi for one question, with the three tools the
# guard lets it use and nothing of the person's or a repo's. MODELS is the rendered models
# file: its gpt line, else opencode's, as in fallback.ts's chain for it, at low effort. The
# empty append keeps the person's APPEND_SYSTEM.md out: a page could have it sent out in a URL.
_bstack_pi_reader_argv() {
  local model
  model="$(_bstack_pi_model_id "$(awk '/^(gpt|opencode)=./ { sub(/^[^=]*=/, ""); print; exit }' "$1")")"
  [[ ! "$model" =~ ^(.*):(off|minimal|low|medium|high|xhigh|max)$ ]] || model="${BASH_REMATCH[1]}"
  _bstack_pi_model_argv "$model:low"
  BSTACK_PI_ARGV+=(-e "$BSTACK_PI_DIR/extensions/guard.ts" -e "$BSTACK_PI_DIR/extensions/web-fetch.ts"
    -e "$BSTACK_PI_DIR/extensions/web-reader.ts" --tools "web_search,web_fetch,answer"
    --no-mcp --no-skills --no-prompt-templates --no-context-files --no-approve --no-session -p
    --system-prompt "$BSTACK_PI_DIR/agents/bstack-web-reader.md" --append-system-prompt "")
}

# The argv a bstack agent starts with, into BSTACK_PI_COMMAND. BERCAIL_ROLE
# identifies its role; empty is the lead. A role is a lead's sibling, which the
# guard lets type into that lead (BERCAIL_SIBLING). Its git opens no editor: no
# one is there to close one. `bercail scratch run` gives it a TMPDIR of its own
# and removes it when the agent exits. A packaged bercail is the one on PATH: a
# ~/.local/bin/bercail left from before may not know scratch.
bstack_pi_command() {
  local role="$1" model="$2" brief="${3:-}" bercail="$LOCAL_BIN/bercail"
  BSTACK_PI_COMMAND=(env -u ANTHROPIC_API_KEY -u ANTHROPIC_BASE_URL -u ANTHROPIC_AUTH_TOKEN
    GIT_EDITOR=true GIT_SEQUENCE_EDITOR=true GIT_MERGE_AUTOEDIT=no)
  [[ -z "$role" ]] || BSTACK_PI_COMMAND+=("BERCAIL_ROLE=$role" BERCAIL_SIBLING=1)
  [[ -x "$bercail" && "${BERCAIL_PACKAGED:-0}" != 1 ]] || bercail=bercail
  BSTACK_PI_COMMAND+=("$bercail" scratch run --)
  _bstack_pi_argv "$model" "$brief"
  BSTACK_PI_COMMAND+=("${BSTACK_PI_ARGV[@]}")
}

# One role of roles.json: NAME, as ROLE on MODEL with that role's brief, and the
# argv `bercail sibling` gives hc run, which runs it with no shell and the lead's
# task as Pi's first message.
_bstack_pi_role() {
  local work="$1" name="$2" role="$3" model="$4"
  bstack_pi_command "$role" "$model" "bstack-$role"
  if [[ "$role" == builder || "$role" == judge ]]; then
    BSTACK_PI_COMMAND+=(-e "$BERCAIL_SHARE_DIR/pi-extensions/bercail-desk.ts")
  fi
  jq -n --arg name "$name" '{($name): $ARGS.positional}' --args -- "${BSTACK_PI_COMMAND[@]}" >>"$work/roles.jsonl"
}

# The guard's worker (guard-ask.ts): this checkout's, or the one deployed beside the
# guard Pi loads.
bstack_guard_worker() {
  local own
  own="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/bstack/pi/guard-ask.ts"
  if [[ -f "$own" ]]; then printf '%s' "$own"; else printf '%s' "$BSTACK_PI_DIR/guard-ask.ts"; fi
}

_bstack_deploy_pi() {
  local work="$1" rel name lead build judge fable gpt model
  # The guard puts op-shim/op first on PATH in a repo with a desk secret (lib/desk-secret.sh).
  local -a copied=(extensions/fallback.ts extensions/model-pin.ts extensions/provider-error.ts extensions/exa.ts extensions/web-search.ts extensions/guard.ts guard-ask.ts web-holder.ts
    extensions/siblings.ts extensions/actor.ts extensions/review.ts "$BSTACK_PI_EMPHASIS" extensions/pi-emphasis/LICENSE op-shim/op
    "${BSTACK_PI_WEB_FETCH[@]}" extensions/mdream/LICENSE.md)
  # The profile holds only what this installs, so a file a release dropped goes with it.
  prune_for_deploy "$BSTACK_PI_DIR" "${BSTACK_PI_RENDERED[@]}" "${copied[@]}" lead.json review.json web-reader.json roles.json models || return 1
  # Callers test deploy's status, so errexit cannot protect the launch commands.
  for rel in "${BSTACK_PI_RENDERED[@]}"; do
    _bstack_render "$work/src/pi/$rel" "$work/pi-rendered" || return 1
    copy_file "$work/pi-rendered" "$BSTACK_PI_DIR/$rel" || return 1
  done
  # Before the extensions: fallback.ts reads the judge's steps from it, so a deploy
  # that stops halfway still leaves the judge its stand-ins.
  jq -er .models "$work/resolved.json" >"$work/models" || return 1
  [[ $BSTACK_GPT_ONLY == 1 ]] || copy_file "$work/models" "$BSTACK_PI_DIR/models" || return 1
  for rel in "${copied[@]}"; do
    copy_file "$work/src/pi/$rel" "$BSTACK_PI_DIR/$rel" || return 1
  done
  run chmod 755 "$BSTACK_PI_DIR/op-shim/op" || return 1
  # The desk's lead, as a JSON argv: bercail-desk-agent runs it with the
  # Anthropic env unset.
  lead="$(jq -er .lead "$work/resolved.json")" || return 1
  build="$(jq -er .build "$work/resolved.json")" || return 1
  judge="$(jq -er .judge "$work/resolved.json")" || return 1
  _bstack_pi_argv "$lead"
  jq -n '$ARGS.positional' --args -- "${BSTACK_PI_ARGV[@]}" >"$work/lead.json" || return 1
  _bstack_pi_review_argv "$judge"
  jq -n '$ARGS.positional' --args -- "${BSTACK_PI_ARGV[@]}" >"$work/review.json" || return 1
  _bstack_pi_reader_argv "$work/models"
  jq -n '$ARGS.positional' --args -- "${BSTACK_PI_ARGV[@]}" >"$work/web-reader.json" || return 1

  # Reconfigure and bstack setup render roles without the full install's finalizer.
  deploy_install_file config/pi/extensions/bercail-desk.ts "$BERCAIL_SHARE_DIR/pi-extensions/bercail-desk.ts" || return 1
  # The roles a lead starts with bercail sibling: code from a brief, a read-only
  # second opinion from another provider, and a PR driven to green.
  : >"$work/roles.jsonl" || return 1
  _bstack_pi_role "$work" bstack-builder builder "$build" || return 1
  _bstack_pi_role "$work" bstack-judge judge "$judge" || return 1
  _bstack_pi_role "$work" bstack-autopilot autopilot "$lead" || return 1
  # The builder trial's builder, on Fable; with no Fable model it would run Pi's default.
  fable="$(jq -er .fable "$work/resolved.json")" || return 1
  [[ -z "$fable" ]] || _bstack_pi_role "$work" bstack-builder-fable builder "$fable" || return 1
  # The lead trial's pair: a low-stakes build on gpt-6.3-astra, and a judge on Fable
  # for it and for a lead on GPT, so no model judges its own work. Both or neither,
  # and only on that model.
  gpt="$(jq -er .gpt "$work/resolved.json")" || return 1
  if [[ "${gpt%%[#:]*}" == */gpt-6.3-astra && "${fable%%[#:]*}" == */claude-fable-* ]]; then
    _bstack_pi_role "$work" bstack-builder-gpt builder "$gpt" || return 1
    _bstack_pi_role "$work" bstack-judge-fable judge "$fable" || return 1
  fi
  # The judges bercail sibling starts instead of one on the lead's own model:
  # Sol, then Claude. GPT-only has neither: its judge is Sol already.
  if [[ $BSTACK_GPT_ONLY != 1 ]]; then
    model="$(jq -er .sol "$work/resolved.json")" || return 1
    [[ -z "$model" ]] || _bstack_pi_role "$work" bstack-judge-sol judge "$model" || return 1
    model="$(jq -er .claude "$work/resolved.json")" || return 1
    [[ -z "$model" ]] || _bstack_pi_role "$work" bstack-judge-claude judge "$model" || return 1
  fi
  jq -s add "$work/roles.jsonl" >"$work/roles.json" || return 1
  for name in "${BSTACK_PI_RETIRED[@]}"; do
    _bstack_remove_ours "$BSTACK_PI_TEMPLATES/$name.md" || return 1
  done
  for rel in lead.json review.json web-reader.json roles.json; do
    copy_file "$work/$rel" "$BSTACK_PI_DIR/$rel" || return 1
  done
  # Publish the GPT-only pair last. A failed rollback can leave argv behind,
  # but launchers cannot use it without this marker.
  [[ $BSTACK_GPT_ONLY != 1 ]] || copy_file "$work/models" "$BSTACK_PI_DIR/models" || return 1
  info "bstack (pi): lead=$lead build=$build judge=$judge (empty: Pi's default model)"
}

_bstack_pi_template_paths() {
  local name
  for name in "${BSTACK_PI_RETIRED[@]}"; do
    printf '%s\n' "$BSTACK_PI_TEMPLATES/$name.md"
  done
}

_bstack_pi_rendered_any() {
  local path
  [[ ! -d "$BSTACK_PI_DIR" ]] || return 0
  while IFS= read -r path; do
    _bstack_ours "$path" && return 0
  done < <(_bstack_pi_template_paths)
  return 1
}

_bstack_remove_pi() {
  local path
  while IFS= read -r path; do
    _bstack_remove_ours "$path"
  done < <(_bstack_pi_template_paths)
  [[ ! -d "$BSTACK_PI_DIR" ]] || { info "remove: $BSTACK_PI_DIR"; run rm -rf "$BSTACK_PI_DIR"; }
}

# What bercail added to each Pi keybindings.json it wrote, by path: whether it
# created the file, and the keys, so uninstall takes back only those.
_bstack_pi_keys_record() {
  printf '%s/bercail/pi-keybindings.json' "${XDG_STATE_HOME:-$HOME/.local/state}"
}

# FILE as one JSON object, compact, or fail: a file that is not one, such as
# two values in a row, is not one bercail edits.
_bstack_json_object() {
  jq -e -c -s 'select(length == 1 and (.[0] | type) == "object") | .[0]' "$1" 2>/dev/null
}

# Take back, from each file in the record, the keys bercail added there that the
# person has not changed since. A file bercail created and left empty goes.
_bstack_remove_pi_keys() {
  local record entries file entry left
  record="$(_bstack_pi_keys_record)"
  [[ -f "$record" ]] || return 0
  entries="$(_bstack_json_object "$record")" || entries='{}'
  while IFS= read -r -d '' file; do
    entry="$(jq -c --arg f "$file" '.[$f]' <<<"$entries")"
    [[ -f "$file" ]] && left="$(_bstack_json_object "$file")" || continue
    left="$(jq -c --argjson e "$entry" '
      reduce ($e.keys // {} | to_entries[]) as $k (.; if .[$k.key] == $k.value then del(.[$k.key]) else . end)' <<<"$left")" \
      || continue
    [[ "$left" != "$(_bstack_json_object "$file")" ]] || continue
    info "remove: bercail's Pi keys from $file"
    if [[ "$left" == '{}' && "$(jq -r '.created? // false' <<<"$entry")" == true ]]; then
      run rm -f "$file"
    elif [[ "$DRY_RUN" -ne 1 ]]; then
      jq . <<<"$left" >"$file"
    fi
  done < <(jq -j 'keys[] | . + "\u0000"' <<<"$entries")
  run rm -f "$record"
}

# mise must update PATH in this shell: the rest of deploy calls Pi too.
_bstack_install_pi() {
  local -a flags=("$@")
  dep_present pi || { ! deps_asked && maybe_mise_install pi pi; } || return 1
  _bstack_gpt_only && flags+=(--gpt-only)
  run_compiled bstack prepare-pi "$(dep_min pi)" "${flags[@]}"
}

bstack_status() { run_compiled bstack status; }

# Guided: install Pi and the bridge, then render the agents. Models are picked
# automatically (auto); a model set in config.toml stays.
bstack_setup() {
  deploy_bstack || return 1
  # A failed status report does not undo a successful deploy.
  bstack_status || true
  [[ $BSTACK_GPT_ONLY == 0 ]] || return 0
  log ""
  log "next: run claude auth login for Claude; type the /login lines above in pi for other missing logins, then run: bercail update"
}

# --- deploy -------------------------------------------------------------------

# Replace @pi_dir@ with bstack's Pi profile dir.
_bstack_render() {
  awk -v pi_dir="$BSTACK_PI_DIR" -v only="$BSTACK_GPT_ONLY" '
    /^@gpt_only@$/ { skip = !only; next }
    /^@mixed@$/ { skip = only; next }
    /^@end@$/ { skip = 0; next }
    !skip { gsub("@pi_dir@", pi_dir); print }' "$1" >"$2"
}

_bstack_ours() {
  [[ -f "$1" ]] && grep -qF "$BSTACK_MARKER" "$1"
}

_bstack_remove_ours() {
  local dest="$1"
  _bstack_ours "$dest" || return 0
  info "remove: $dest"
  run rm -f "$dest"
}

# Neither yesterday's Claude roles nor a partially published profile may run.
_bstack_disable_pi() {
  local work="$1"
  printf 'gpt_only=true\n' >"$work/disabled" || return 1
  printf '{}\n' >"$work/empty-roles" || return 1
  printf '[]\n' >"$work/empty-command" || return 1
  copy_file "$work/disabled" "$BSTACK_PI_DIR/models" || return 1
  copy_file "$work/empty-roles" "$BSTACK_PI_DIR/roles.json" || return 1
  copy_file "$work/empty-command" "$BSTACK_PI_DIR/lead.json" || return 1
  copy_file "$work/empty-command" "$BSTACK_PI_DIR/review.json" || return 1
  copy_file "$work/empty-command" "$BSTACK_PI_DIR/web-reader.json"
}

deploy_bstack() {
  local work result=0
  local -a flags=()
  [[ "$DRY_RUN" -ne 1 ]] || flags+=(--dry-run)
  work="$(mktemp -d)" || return 1
  if _bstack_gpt_only; then
    _bstack_disable_pi "$work" || { rm -rf "$work"; return 1; }
  else
    bstack_warn_old_config
  fi
  _bstack_install_pi "${flags[@]}" || { rm -rf "$work"; return 1; }
  if ! cp -R "$(install_src_dir)/bstack" "$work/src"; then
    warn "could not read bstack/ from $(install_src_dir)"
    rm -rf "$work"
    return 1
  fi
  # Before the catalog is read, so the families see these models. TMPDIR: without
  # one, Node looks for a scratch folder in places mktemp does not.
  TMPDIR="$work" run_compiled bstack pi-models "$work/src/pi-models.json" "${flags[@]}" || true
  if ! run_compiled bstack resolve-models >"$work/resolved.json" ||
      ! BSTACK_GPT_ONLY="$(jq -er 'if .gptOnly then 1 else 0 end' "$work/resolved.json")"; then
    rm -rf "$work"
    return 1
  fi
  if ! _bstack_deploy_pi "$work"; then
    result=1
    if [[ $BSTACK_GPT_ONLY == 1 ]] && ! _bstack_disable_pi "$work"; then
      warn "could not clear all launch commands; GPT-only remains blocked until reconfigure succeeds"
    fi
    warn "could not deploy the bstack profile; fix the error above and run bercail reconfigure"
  fi
  [[ $BSTACK_GPT_ONLY == 1 ]] || TMPDIR="$work" run_compiled bstack bridge-reserve "$BSTACK_PI_BRIDGE_RESERVE" "${flags[@]}" || true
  TMPDIR="$work" run_compiled bstack pi-keys "${flags[@]}" || true
  rm -rf "$work"
  return "$result"
}

# Remove what deploy_bstack wrote: files that still carry the marker, and the
# Pi keys it added that are still as it set them.
remove_bstack() {
  _bstack_remove_pi_keys
  if ! _bstack_pi_rendered_any; then
    info "bstack: nothing to remove in $BSTACK_PI_DIR"
    return 0
  fi
  _bstack_remove_pi
}

# --- bercail bstack -----------------------------------------------------------

cmd_bstack() {
  local sub="${1:-status}"
  shift || true
  [[ $# -eq 0 ]] || usage "error: unknown option: $1"
  case "$sub" in
    status) bstack_status ;;
    setup) bstack_setup ;;
    *) usage "error: usage: bercail bstack status|setup" ;;
  esac
}

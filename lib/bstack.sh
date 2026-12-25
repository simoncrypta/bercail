#!/usr/bin/env bash
# shellcheck shell=bash
# bstack: bercail's agent setup on Pi. Your own Claude and ChatGPT logins sit
# behind it, and bercail's workflow on top. [bstack] in config.toml maps roles to
# models.

BSTACK_MARKER="managed by bercail (bstack)"
# Paths below expand at source time. Same default as lib/common.sh: an unset
# share dir would otherwise become /pi/...
: "${BERCAIL_SHARE_DIR:=${HOME}/.local/share/bercail}"
BSTACK_FAMILIES=(claude gpt)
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
# Pi keys the bercail layout's Alt+Up/Down take before Pi sees them, moved.
BSTACK_PI_KEYS='{"app.message.dequeue":"alt+q","app.models.reorderUp":"shift+up","app.models.reorderDown":"shift+down"}'

# --- config.toml --------------------------------------------------------------

# shellcheck source=lib/toml.sh
source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"

_bstack_gpt_only() {
  [[ "$(toml_value "$BERCAIL_USER_CONFIG" bstack gpt_only false)" == true ]]
}

# No family fallback or pins here: different providers or efforts on Astra
# would still have Astra judging its own work.
_bstack_gpt_pair() {
  local provider lead judge effort
  for provider in openai openai-codex; do
    grep -qxF "$provider" <<<"$BSTACK_CONNECTED" || continue
    lead="$(BSTACK_CONNECTED="$provider"; _bstack_pi_pick_model astra <<<"$BSTACK_MODELS")"
    judge="$(BSTACK_CONNECTED="$provider"; _bstack_pi_pick_model sol <<<"$BSTACK_MODELS")"
    [[ -n "$lead" && -n "$judge" ]] || continue
    effort="$(_bstack_variant "$lead")"
    BSTACK_ASTRA="$lead${effort:+#$effort}"
    effort="$(_bstack_variant "$judge")"
    BSTACK_SOL="$judge${effort:+#$effort}"
    break
  done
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

# A spec (claude, fable, gpt) resolves to its model: the one set in config.toml
# (pinned), else bercail's pick from Pi's catalog when the login is ready
# (auto). opus, sonnet, astra and sol are always bercail's pick. A name takes a
# thinking level (sonnet:medium), which a pinned model ignores. Anything else is a
# full Pi model id. Empty: the agent uses Pi's default model.
bstack_resolve_model() {
  local spec="$1" level="" model
  if [[ ${BSTACK_GPT_ONLY:-0} == 1 ]]; then
    [[ "$spec" != gpt ]] || printf '%s' "$BSTACK_ASTRA"
    return 0
  fi
  if [[ "$spec" =~ ^([a-z]+)[:#](off|minimal|low|medium|high|xhigh|max)$ ]]; then
    spec="${BASH_REMATCH[1]}" level="${BASH_REMATCH[2]}"
  fi
  case "$spec" in
    claude|fable|gpt) model="$(toml_value "$BERCAIL_USER_CONFIG" bstack "$spec")" ;;
    opus|sonnet|astra|sol) model="" ;;
    *) printf '%s' "$1"; return 0 ;;
  esac
  if [[ -n "$model" ]]; then
    printf '%s' "$model"
    return 0
  fi
  bstack_family_connected "$spec" || return 0
  model="$(_bstack_pick_model "$spec" <<<"$BSTACK_MODELS" || true)"
  [[ -z "$model" || -z "$level" ]] || model="${model%%#*}#$level"
  printf '%s' "$model"
}

bstack_model_source() {
  if [[ -n "$(toml_value "$BERCAIL_USER_CONFIG" bstack "$1")" ]]; then
    printf 'pinned'
  else
    printf 'auto'
  fi
}

# Only the judge tries other families. A lead or builder without a model
# leaves the choice to Pi rather than switching to Claude.
bstack_role_model() {
  local role="$1" spec family model
  if [[ ${BSTACK_GPT_ONLY:-0} == 1 ]]; then
    if [[ "$role" == judge ]]; then printf '%s' "$BSTACK_SOL"; else printf '%s' "$BSTACK_ASTRA"; fi
    return 0
  fi
  spec="$(toml_value "$BERCAIL_USER_CONFIG" bstack "$role")"
  [[ -n "$spec" && "$spec" != grok ]] || spec=gpt
  if [[ "$role" != judge ]]; then
    bstack_resolve_model "$spec"
    return
  fi
  for family in "$spec" gpt fable claude; do
    model="$(bstack_resolve_model "$family")"
    if [[ -n "$model" ]]; then
      printf '%s' "$model"
      return 0
    fi
  done
}

# --- logins and models --------------------------------------------------------

_bstack_family_label() {
  case "$1" in
    claude) printf 'Claude plan (Claude Code via pi-claude-bridge)' ;;
    gpt) printf 'Sign in with ChatGPT (openai, or openai-codex)' ;;
  esac
}

# Ask Pi once what is logged in and which models it lists. Callers load this in
# their own shell, so the many $(...) lookups after it reuse the answer.
bstack_load_state() {
  [[ "${1:-}" == reload ]] && BSTACK_STATE_LOADED=0
  [[ "${BSTACK_STATE_LOADED:-0}" -eq 1 ]] && return 0
  BSTACK_GPT_ONLY=0 BSTACK_ASTRA='' BSTACK_SOL=''
  _bstack_gpt_only && BSTACK_GPT_ONLY=1
  BSTACK_CONNECTED="$(_bstack_pi_connected_ids)"
  BSTACK_MODELS=""
  BSTACK_VARIANTS=""
  # Even with neither login: Shep's model and the OpenCode Go steps are read from it.
  _bstack_pi_load_models
  if [[ $BSTACK_GPT_ONLY == 1 ]]; then _bstack_gpt_pair; fi
  BSTACK_STATE_LOADED=1
}

bstack_family_connected() {
  local provider
  bstack_load_state
  for provider in $(_bstack_pi_providers "$1"); do
    grep -qxF "$provider" <<<"$BSTACK_CONNECTED" && return 0
  done
  return 1
}

BSTACK_EFFORTS=(low medium high xhigh max)

# The reasoning variant for MODEL: [bstack] effort (default high), or the highest
# level below it that the model offers. Without a variant list, none.
_bstack_variant() {
  local model="$1" want offered level best=""
  want="$(toml_value "$BERCAIL_USER_CONFIG" bstack effort)"
  want="${want:-high}"
  [[ "$want" == none ]] && return 0
  [[ -n "${BSTACK_VARIANTS:-}" ]] || return 0
  offered="$(awk -v m="$model" '$1 == m { print $2 }' <<<"$BSTACK_VARIANTS")"
  for level in "${BSTACK_EFFORTS[@]}"; do
    [[ ",$offered," == *",$level,"* ]] && best="$level"
    [[ "$level" == "$want" ]] && break
  done
  printf '%s' "$best"
}

# The recommended model of a family from Pi's catalog (stdin), with its variant.
_bstack_pick_model() {
  local model variant
  model="$(_bstack_pi_pick_model "$1")"
  [[ -n "$model" ]] || return 1
  variant="$(_bstack_variant "$model")"
  printf '%s%s' "$model" "${variant:+#$variant}"
}

bstack_login_command() {
  if [[ "$1" == claude ]]; then printf 'claude auth login'; return 0; fi
  printf '/login %s (inside pi)' "$(_bstack_pi_providers "$1" | head -1)"
}

# --- pi -----------------------------------------------------------------------

# Providers the fallback found dead (402, no credits, no subscription) in the
# last day, one "provider<TAB>when<TAB>model<TAB>why" line each, the latest
# per provider. fallback.ts writes the file; nothing probes the providers.
bstack_pi_dead() {
  local file="${XDG_STATE_HOME:-$HOME/.local/state}/bercail/fallback-dead.jsonl"
  [[ -s "$file" ]] || return 0
  jq -rRn '[inputs | fromjson? | objects | select(((.at // "") | sub("\\.[0-9]+Z$"; "Z") | try fromdateiso8601 catch 0) > now - 86400)]
    | group_by(.provider) | map(last) | .[] | [.provider, .at, .model, .reason] | @tsv' "$file" 2>/dev/null || true
}

# The guard's warnings and refusals in the last 7 days, from its log, as
# "<warnings>\t<refusals>\t<count>\t<most frequent reason>". Bad lines are skipped.
bstack_guard_week() {
  local file="${XDG_STATE_HOME:-$HOME/.local/state}/bercail/guard-warnings.jsonl"
  [[ -s "$file" ]] || { printf '0\t0\t0\t\n'; return 0; }
  jq -rRn '[inputs | fromjson? | objects | select(((.at // "") | sub("\\.[0-9]+Z$"; "Z") | try fromdateiso8601 catch 0) > now - 604800)]
    | ([.[] | .reasons // [] | .[] | strings] | group_by(.) | max_by(length) // []) as $top
    | [([.[] | select(.kind == "warning")] | length), ([.[] | select(.kind == "refusal")] | length),
       ($top | length), ($top[0] // "" | .[0:120])] | @tsv' "$file" 2>/dev/null || printf '0\t0\t0\t\n'
}

_bstack_pi_version_ok() {
  local v min
  v="$(pi --version 2>/dev/null | grep -oE '[0-9]+(\.[0-9]+)+' | head -1)"
  min="$(dep_min pi)"
  [[ -n "$v" && -n "$min" && "$(printf '%s\n' "$min" "$v" | sort -V | head -1)" == "$min" ]]
}

# Do Pi's user settings, where pi install writes, hold the exact pin? Settings
# that are not an object are left to Pi.
_bstack_pi_bridge_pinned() {
  jq -e --arg pin "$BSTACK_PI_BRIDGE" 'type != "object" or any(.packages[]?; (.source? // .) == $pin)' \
    "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/settings.json" >/dev/null 2>&1
}

# Pinned, and listing its models as the roles load it: from Pi's -e cache.
_bstack_pi_bridge_present() {
  dep_present pi && _bstack_pi_bridge_pinned || return 1
  local table
  table="$(pi --offline -ne -e "$BSTACK_PI_BRIDGE" --list-models 2>/dev/null)" || return 1
  awk '$1 == "claude-bridge" { found = 1 } END { exit !found }' <<<"$table"
}

# The bridge's dummy key and Claude Code's API-key auth are not plan logins.
_bstack_pi_claude_ready() {
  dep_present claude || return 1
  env -u ANTHROPIC_API_KEY -u ANTHROPIC_BASE_URL -u ANTHROPIC_AUTH_TOKEN \
    claude auth status --json 2>/dev/null \
    | jq -e '.loggedIn == true and (.authMethod == "claude.ai" or .authMethod == "oauth_token")' >/dev/null 2>&1
}

# The Pi providers behind a family, the one to log in to first.
_bstack_pi_providers() {
  case "$1" in
    claude|opus|fable|sonnet) printf '%s\n' claude-bridge ;;
    gpt|astra|sol) printf '%s\n' openai openai-codex ;;
  esac
}

# Providers with a usable login, one per line. --no-refresh keeps this offline;
# never --credentials, which prints the secret.
_bstack_pi_connected_ids() {
  local provider
  dep_present pi || return 0
  [[ ${BSTACK_GPT_ONLY:-0} == 0 ]] && _bstack_pi_claude_ready && printf '%s\n' claude-bridge
  for provider in openai openai-codex; do
    if pi auth check --provider "$provider" --no-refresh --json 2>/dev/null \
      | jq -e '.status == "ready"' >/dev/null 2>&1; then
      printf '%s\n' "$provider"
    fi
  done
}

# From Pi's offline catalog: provider model context max-out thinking images.
# With -ne, as the roles run: no other extension adds or hides a model.
# Pi clamps a thinking level the model lacks, so a model that thinks offers them all.
_bstack_pi_load_models() {
  local table
  if [[ ${BSTACK_GPT_ONLY:-0} == 1 ]]; then
    table="$(pi --offline -ne --list-models 2>/dev/null)" || return 0
  else
    table="$(pi --offline -ne -e "$BSTACK_PI_BRIDGE" --list-models 2>/dev/null || true)"
  fi
  BSTACK_MODELS="$(awk 'NR > 1 && NF >= 5 { print $1 "/" $2 }' <<<"$table")"
  BSTACK_VARIANTS="$(awk 'NR > 1 && NF >= 5 { print $1 "/" $2, ($5 == "yes" ? "low,medium,high,xhigh,max" : "") }' <<<"$table")"
}

# The newest plain release of a spec in the catalog on stdin, or nothing. GPT
# takes astra, then sol, then a plain release. The patterns are anchored: never a
# -free, -fast, -flash or -healthcare variant.
_bstack_pi_pick_model() {
  local list provider model=""
  list="$(cat)"
  case "$1" in
    claude|opus) model="$(grep -E '^claude-bridge/claude-opus-[0-9]+(-[0-9]{1,2})?$' <<<"$list" | sort -V | tail -1)" ;;
    fable|sonnet) model="$(grep -E "^claude-bridge/claude-$1-[0-9]+(-[0-9]{1,2})?\$" <<<"$list" | sort -V | tail -1)" ;;
    kimi) model="$(grep -E '^opencode-go/kimi-k[0-9][0-9.]*-pro$' <<<"$list" | sort -V | tail -1)" ;;
    glm) model="$(grep -E '^opencode-go/glm-[0-9][0-9.]*$' <<<"$list" | sort -V | tail -1)" ;;
    gpt)
      for provider in openai openai-codex; do
        grep -qxF "$provider" <<<"$BSTACK_CONNECTED" || continue
        model="$(grep -E "^$provider/gpt-[0-9][0-9.]*-astra\$" <<<"$list" | sort -V | tail -1 | grep . \
          || grep -E "^$provider/gpt-[0-9][0-9.]*-sol\$" <<<"$list" | sort -V | tail -1 | grep . \
          || grep -E "^$provider/gpt-[0-9][0-9.]*\$" <<<"$list" | sort -V | tail -1)"
        [[ -z "$model" ]] || break
      done
      ;;
    astra|sol)
      for provider in openai openai-codex; do
        grep -qxF "$provider" <<<"$BSTACK_CONNECTED" || continue
        model="$(grep -E "^$provider/gpt-[0-9][0-9.]*-$1\$" <<<"$list" | sort -V | tail -1)"
        [[ -z "$model" ]] || break
      done
      ;;
  esac
  printf '%s' "$model"
}

# A family's newest release, or the one named here when the loaded catalog has none.
_bstack_newest() {
  local model
  model="$(_bstack_pi_pick_model "$1" <<<"$BSTACK_MODELS")"
  if [[ -z "$model" ]]; then
    case "$1" in
      claude|opus) model="claude-bridge/claude-opus-5-5" ;;
      sonnet) model="claude-bridge/claude-sonnet-5-5" ;;
      fable) model="claude-bridge/claude-fable-5-2" ;;
      gpt|astra) model="openai/gpt-6.3-astra" ;;
      sol) model="openai/gpt-6.2-sol" ;;
      kimi) model="opencode-go/kimi-k3.1-pro" ;;
      glm) model="opencode-go/glm-5.4" ;;
    esac
  fi
  printf '%s' "$model"
}

# config.toml writes a variant as model#high; Pi's --model takes model:high.
_bstack_pi_model_id() {
  printf '%s' "${1/\#/:}"
}

# Mixed profiles share extensions, not the desk's choice of model. A family name
# (opus, the default, sonnet:medium) is read from Pi's catalog at each launch, which
# lists a provider only when Pi has a login for it.
_shep_model() {
  local pin level BSTACK_MODELS="${BSTACK_MODELS:-}" BSTACK_VARIANTS BSTACK_CONNECTED=$'openai\nopenai-codex'
  pin="$(toml_value "$BERCAIL_USER_CONFIG" shep model)"
  if [[ ${pin,,} =~ -free([:#]|$) ]]; then
    printf '%s' '[shep] model cannot be a -free model; choose a private model in config.toml'
    return 1
  fi
  pin="$(_bstack_pi_model_id "${pin:-opus}")"
  case "${pin%%:*}" in
    claude|opus|sonnet|fable|gpt|astra|sol)
      level="${pin#"${pin%%:*}"}"
      [[ "${BSTACK_STATE_LOADED:-0}" -eq 1 ]] || _bstack_pi_load_models
      pin="$(_bstack_newest "${pin%%:*}")${level:-:high}"
      ;;
  esac
  printf '%s' "$pin"
}

# --no-extensions: only the -e files here load, none of the person's or a repo's.
# The launchers add Entire's where a repo has it on (pi_entire_extension).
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
  local work="$1" rel name fable gpt model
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
  _bstack_resolved_text >"$work/models" || return 1
  [[ $BSTACK_GPT_ONLY == 1 ]] || copy_file "$work/models" "$BSTACK_PI_DIR/models" || return 1
  for rel in "${copied[@]}"; do
    copy_file "$work/src/pi/$rel" "$BSTACK_PI_DIR/$rel" || return 1
  done
  run chmod 755 "$BSTACK_PI_DIR/op-shim/op" || return 1
  # The desk's lead, as a JSON argv: bercail-desk-agent runs it with the
  # Anthropic env unset.
  _bstack_pi_argv "$(bstack_role_model lead)"
  jq -n '$ARGS.positional' --args -- "${BSTACK_PI_ARGV[@]}" >"$work/lead.json" || return 1
  _bstack_pi_review_argv "$(bstack_role_model judge)"
  jq -n '$ARGS.positional' --args -- "${BSTACK_PI_ARGV[@]}" >"$work/review.json" || return 1
  _bstack_pi_reader_argv "$work/models"
  jq -n '$ARGS.positional' --args -- "${BSTACK_PI_ARGV[@]}" >"$work/web-reader.json" || return 1

  # Reconfigure and bstack setup render roles without the full install's finalizer.
  deploy_install_file config/pi/extensions/bercail-desk.ts "$BERCAIL_SHARE_DIR/pi-extensions/bercail-desk.ts" || return 1
  # The roles a lead starts with bercail sibling: code from a brief, a read-only
  # second opinion from another provider, and a PR driven to green.
  : >"$work/roles.jsonl" || return 1
  _bstack_pi_role "$work" bstack-builder builder "$(bstack_role_model build)" || return 1
  _bstack_pi_role "$work" bstack-judge judge "$(bstack_role_model judge)" || return 1
  _bstack_pi_role "$work" bstack-autopilot autopilot "$(bstack_role_model lead)" || return 1
  # The builder trial's builder, on Fable; with no Fable model it would run Pi's default.
  fable="$(bstack_resolve_model fable)"
  [[ -z "$fable" ]] || _bstack_pi_role "$work" bstack-builder-fable builder "$fable" || return 1
  # The lead trial's pair: a low-stakes build on gpt-6.3-astra, and a judge on Fable
  # for it and for a lead on GPT, so no model judges its own work. Both or neither,
  # and only on that model.
  gpt="$(bstack_resolve_model gpt)"
  if [[ "${gpt%%[#:]*}" == */gpt-6.3-astra && "${fable%%[#:]*}" == */claude-fable-* ]]; then
    _bstack_pi_role "$work" bstack-builder-gpt builder "$gpt" || return 1
    _bstack_pi_role "$work" bstack-judge-fable judge "$fable" || return 1
  fi
  # The judges bercail sibling starts instead of one on the lead's own model:
  # Sol, then Claude. GPT-only has neither: its judge is Sol already.
  if [[ $BSTACK_GPT_ONLY != 1 ]]; then
    model="$(_bstack_pick_model sol <<<"$BSTACK_MODELS" || true)"
    [[ -z "$model" ]] || _bstack_pi_role "$work" bstack-judge-sol judge "$model" || return 1
    model="$(bstack_resolve_model claude)"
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
  info "bstack (pi): lead=$(bstack_role_model lead || true) build=$(bstack_role_model build || true) judge=$(bstack_role_model judge || true) (empty: Pi's default model)"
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

# Pi reads compaction per model only from its settings.json, so each
# claude-bridge model gets BSTACK_PI_BRIDGE_RESERVE there, beside the bridge
# package. A larger reserve already set stays; other keys are kept.
_bstack_pi_bridge_compaction() {
  local work="$1" file="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/settings.json" current='{}'
  local -a models
  read -ra models <<<"$(pi --offline -ne -e "$BSTACK_PI_BRIDGE" --list-models 2>/dev/null \
    | awk '$1 == "claude-bridge" { printf "%s/%s ", $1, $2 }')"
  ((${#models[@]})) || return 0
  if [[ -s "$file" ]] && ! current="$(jq -e -c 'objects' "$file" 2>/dev/null)"; then
    warn "$file is not a JSON object; set compaction.modelOverrides reserveTokens to $BSTACK_PI_BRIDGE_RESERVE for claude-bridge models by hand"
    return 1
  fi
  jq --argjson r "$BSTACK_PI_BRIDGE_RESERVE" '
    reduce $ARGS.positional[] as $m (.;
      .compaction.modelOverrides[$m].reserveTokens |= ([. // 0, $r] | max))' \
    --args -- "${models[@]}" <<<"$current" >"$work/pi-settings.json" || return 1
  copy_file "$work/pi-settings.json" "$file"
}

# A model Pi's catalog lacks (bstack/pi-models.json) goes into Pi's models.json, the
# one place Pi reads a model's limits from, so a family can resolve to it. It
# leaves once Pi's own catalog lists it, and so does an entry equal to it. Another
# entry with that id stays, and so does the rest of the file.
_bstack_pi_models() {
  local work="$1" dir="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}" file current='{}' result
  file="$dir/models.json"
  if [[ -s "$file" ]] && ! current="$(_bstack_json_object "$file")"; then
    warn "$file is not one JSON object; add the models in bercail's bstack/pi-models.json to it by hand"
    return 1
  fi
  result="$(jq -c --arg listed "$(_bstack_pi_catalog "$work" "$dir")" --slurpfile ours "$work/src/pi-models.json" '
    ($listed | split("\n")) as $listed
    | reduce ($ours[0].providers | to_entries[] | .key as $p | .value.models[] | [$p, .]) as [$p, $m] (.;
      if $listed | index("\($p)/\($m.id)") then
        if any(.providers[$p].models[]?; . == $m) then
          .providers[$p].models -= [$m]
          | if .providers[$p].models == [] then del(.providers[$p].models) else . end
          | if .providers[$p] == {} then del(.providers[$p]) else . end
          | if .providers == {} then del(.providers) else . end
        else . end
      elif any(.providers[$p].models[]?; .id == $m.id) then .
      else .providers[$p].models += [$m] end)' <<<"$current")" || return 1
  [[ "$result" != "$current" ]] || return 0
  # A link points into the person's dotfiles, which are theirs to change.
  if [[ -L "$file" ]]; then
    warn "$file is a link; bstack did not change it. Its models for Pi are in bercail's bstack/pi-models.json"
    return 1
  fi
  if [[ "$result" == '{}' ]]; then
    info "remove: $file (Pi's catalog lists its models)"
    run rm -f "$file"
    return
  fi
  jq . <<<"$result" >"$work/pi-models.json" || return 1
  copy_file "$work/pi-models.json" "$file"
}

# provider/model for each model Pi's own catalog lists, without models.json: Pi
# run on a scratch agent dir that holds only its catalog cache, which Pi ignores
# when its bundled catalog is newer. The dummy key makes Pi list openai's models.
# Offline, so nothing is sent.
_bstack_pi_catalog() {
  local work="$1" dir="$2"
  mkdir -p "$work/catalog"
  [[ ! -f "$dir/models-store.json" ]] || cp "$dir/models-store.json" "$work/catalog/" || return 0
  OPENAI_API_KEY=bercail-catalog-check PI_CODING_AGENT_DIR="$work/catalog" pi --offline --list-models 2>/dev/null \
    | awk 'NR > 1 && NF >= 5 { print $1 "/" $2 }'
}

# Absolute, so the record names the same file from any folder.
_bstack_pi_keys_file() {
  local dir="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
  [[ "$dir" == /* ]] || dir="$PWD/$dir"
  printf '%s/keybindings.json' "$dir"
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

# Each of BSTACK_PI_KEYS goes into Pi's keybindings.json, unless the person set
# that action: theirs stays, and is said. Their other bindings are kept.
_bstack_pi_keys() {
  local work="$1" file record current='{}' prior='{}' exists=false result line
  file="$(_bstack_pi_keys_file)"
  record="$(_bstack_pi_keys_record)"
  if [[ -s "$file" ]] && ! current="$(_bstack_json_object "$file")"; then
    warn "$file is not one JSON object; set these Pi keys there by hand: $BSTACK_PI_KEYS"
    return 1
  fi
  [[ ! -e "$file" ]] || exists=true
  [[ ! -s "$record" ]] || prior="$(_bstack_json_object "$record")" || prior='{}'
  # Ours: absent, or still as bercail added it to this file. A value equal to
  # ours that bercail did not add is the person's.
  result="$(jq -c --argjson ours "$BSTACK_PI_KEYS" --argjson prior "$prior" --arg file "$file" --argjson exists "$exists" '
    . as $cur
    | ($prior[$file] // {}) as $was
    | ($was.keys // {}) as $added
    | [$ours | keys_unsorted[] as $k | select(($cur | has($k) | not) or ($added | has($k) and .[$k] == $cur[$k])) | $k] as $mine
    | {file: (reduce $mine[] as $k ($cur; .[$k] = $ours[$k])),
       record: ($prior + {($file): {created: (($was.created // false) or ($exists | not)),
         keys: (reduce $mine[] as $k ({}; .[$k] = $ours[$k]))}}),
       kept: [$ours | keys_unsorted[] as $k | select(($cur | has($k)) and ($mine | index([$k]) | not))
         | "keeping your Pi key \($k) = \($cur[$k] | tojson) in \($file) (bercail sets \($ours[$k] | tojson))"]}' \
    <<<"$current")" || return 1
  if [[ "$(jq -c '.file' <<<"$result")" == "$current" ]]; then
    info "unchanged: $file"
  else
    jq '.file' <<<"$result" >"$work/pi-keybindings.json"
    copy_file "$work/pi-keybindings.json" "$file" || return 1
  fi
  jq '.record' <<<"$result" >"$work/pi-keys-record.json"
  copy_file "$work/pi-keys-record.json" "$record" >/dev/null
  while IFS= read -r line; do info "$line"; done < <(jq -r '.kept[]' <<<"$result")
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

# Install Pi and the Claude bridge.
_bstack_install_pi() {
  dep_present pi || { ! deps_asked && maybe_mise_install pi pi; } || return 1
  _bstack_pi_version_ok || { warn "bstack needs Pi >=$(dep_min pi)"; return 1; }
  # Not _bstack_pi_bridge_present: the -e cache it reads is filled after this.
  _bstack_gpt_only || _bstack_pi_bridge_pinned || run pi install "$BSTACK_PI_BRIDGE"
}

# Roles load the bridge with -e, from the one npm folder Pi shares between all
# -e packages, apart from `pi install`'s. Pis that start together while it holds
# another version each run npm install there, and one can start without the
# bridge. One that finds the exact pin there skips installing it, so put it there.
_bstack_pi_cache_bridge() {
  _bstack_pi_bridge_cached && return 0
  [[ "$DRY_RUN" -ne 1 ]] || { info "[dry-run] pi -ne -e $BSTACK_PI_BRIDGE --list-models"; return 0; }
  # Pi exits 0 when the install fails.
  pi -ne -e "$BSTACK_PI_BRIDGE" --list-models >/dev/null 2>&1 || true
  _bstack_pi_bridge_cached \
    || warn "could not install $BSTACK_PI_BRIDGE for -e; Pis started together may each install it and one start without it (retry: pi -ne -e $BSTACK_PI_BRIDGE --list-models)"
}

# Does Pi's -e cache hold the exact pin? Pi names the folder by the first 8 hex
# digits of sha256("npm-").
_bstack_pi_bridge_cached() {
  local hash
  hash="$(printf 'npm-' | sha256sum | cut -c1-8)"
  jq -e --arg v "${BSTACK_PI_BRIDGE##*@}" '.version == $v' \
    "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/tmp/extensions/npm/$hash/node_modules/pi-claude-bridge/package.json" >/dev/null 2>&1
}

# Is a model in Pi's catalog? It can carry a level either way: model#high or model:high.
_bstack_pi_known() {
  local id="${1%%#*}"
  [[ "$id" =~ ^(.*):(off|minimal|low|medium|high|xhigh|max)$ ]] && id="${BASH_REMATCH[1]}"
  [[ -z "$BSTACK_MODELS" ]] || grep -qxF "$id" <<<"$BSTACK_MODELS"
}

bstack_status() {
  local family role ver model note
  bstack_load_state reload
  log "bstack:"
  if dep_present pi; then
    ver="$(pi --version 2>/dev/null || true)"
    log "  pi: $(command -v pi) (${ver:-unknown version})"
  else
    log "  pi: missing (bercail bstack setup installs it)"
  fi
  if [[ $BSTACK_GPT_ONLY == 1 ]]; then
    log '  GPT-only dispatch ignores pins and role overrides. Sessions can switch models manually.'
    [[ -n "$BSTACK_SOL" ]] || { warn "$BSTACK_PAIR_MISSING"; return 1; }
    for role in "${BSTACK_ROLES[@]}"; do
      log "    $role = $(_bstack_pi_model_id "$(bstack_role_model "$role")")"
    done
    return 0
  fi
  if _bstack_pi_bridge_present; then
    log "  bridge: present ($BSTACK_PI_BRIDGE)"
  else
    log "  bridge: missing $BSTACK_PI_BRIDGE (bercail bstack setup)"
  fi
  if _bstack_pi_claude_ready; then
    log "  Claude auth: ready (claude auth status --json)"
  else
    log "  Claude auth: no subscription login (claude auth login)"
  fi
  log "  on a plan limit: desks Astra > Opus > [bstack] opencode, Shep Opus > opencode, background Shep Astra > opencode, the judge Sol > Sonnet > GLM; all limited: wait for the first reset"
  log "  logins:"
  for family in "${BSTACK_FAMILIES[@]}"; do
    model="$(bstack_resolve_model "$family")"
    if bstack_family_connected "$family"; then
      log "    ok  $family  $(_bstack_family_label "$family")  $(_bstack_pi_model_id "${model:-no model listed}") ($(bstack_model_source "$family"))"
    elif [[ -n "$model" ]]; then
      log "    ok  $family  $(_bstack_pi_model_id "$model") (pinned; not logged in: $(bstack_login_command "$family"))"
    else
      log "    --  $family  $(_bstack_family_label "$family")  log in: $(bstack_login_command "$family")"
    fi
  done
  model="$(bstack_resolve_model fable)"
  [[ -z "$model" ]] || log "    ok  fable  $(_bstack_pi_model_id "$model") ($(bstack_model_source fable)): the lead trial's judge, and background Shep without a GPT model"
  log "  roles:"
  for role in "${BSTACK_ROLES[@]}"; do
    model="$(bstack_role_model "$role")"
    note=""
    [[ -z "$model" ]] || _bstack_pi_known "$model" || note="  (not in pi --list-models)"
    log "    $role = $(_bstack_pi_model_id "${model:-(the default model in Pi)}")$note"
  done
  log "  config: [bstack] in $BERCAIL_USER_CONFIG (auto picks the newest model; set claude, fable or gpt to pin a Pi id)"
  bstack_warn_old_config
}

# Guided: install Pi and the bridge, then render the agents. Models are picked
# automatically (auto); a model set in config.toml stays.
bstack_setup() {
  deploy_bstack || return 1
  bstack_status
  [[ $BSTACK_GPT_ONLY == 0 ]] || return 0
  log ""
  log "next: run claude auth login for Claude; type the /login lines above in pi for other missing logins, then run: bercail update"
}

# Source patterns behind OpenCode Console's hidden providers and blocked tools.
# A hint: roles run with --no-extensions, so only a Pi the person starts loads it.
doctor_pi_extension() {
  local path="$1"
  if grep -Eq '[.](registerProvider|unregisterProvider|setModel)[[:space:]]*[(]' "$path"; then
    log "  hint  Pi extension $path can replace providers or select another model in a pi you start; bercail's roles do not load it"
  fi
  if grep -Eq '[.]on[[:space:]]*[(][[:space:]]*["'\''`]tool_call["'\''`]' "$path"; then
    log "  hint  Pi extension $path intercepts tool_call and can block tools in a pi you start; bercail's roles do not load it"
  fi
}

doctor_pi_extensions() {
  local agent="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}" path index seen='|'
  {
    while IFS= read -r path; do
      [[ "$path" != \~/* ]] || path="$HOME/${path:2}"
      [[ "$path" == /* ]] || path="$agent/$path"
      if [[ -f "$path" ]]; then
        printf '%s\n' "$path"
      else
        for index in "$path/index.ts" "$path/index.js"; do
          [[ ! -f "$index" ]] || printf '%s\n' "$index"
        done
      fi
    done < <(jq -r '.extensions[]? | strings | select(startswith("builtin:") | not)' "$agent/settings.json" 2>/dev/null)
    for path in "$agent"/extensions/*; do
      if [[ -f "$path" ]]; then
        printf '%s\n' "$path"
      else
        for index in "$path/index.ts" "$path/index.js"; do
          [[ ! -f "$index" ]] || printf '%s\n' "$index"
        done
      fi
    done
  } | sort | while IFS= read -r path; do
    [[ "$seen" != *"|$path|"* ]] || continue
    seen+="$path|"
    doctor_pi_extension "$path"
  done
}

doctor_bstack() {
  local rel missing=0 path family any_login=0 model
  bstack_load_state reload
  if ! dep_present pi; then
    log "  missing  pi (bercail bstack setup)"
    return 1
  fi
  if _bstack_pi_version_ok; then
    log "  ok  pi $(pi --version 2>/dev/null)"
  else
    log "  old  pi $(pi --version 2>/dev/null) (bstack needs >=$(dep_min pi))"
    missing=1
  fi
  doctor_pi_extensions
  if [[ $BSTACK_GPT_ONLY == 0 ]]; then
    if _bstack_pi_bridge_present; then
      log "  ok  bridge $BSTACK_PI_BRIDGE"
    else
      log "  missing  bridge $BSTACK_PI_BRIDGE (bercail bstack setup)"
      missing=1
    fi
    if _bstack_pi_claude_ready; then
      log "  ok  Claude auth (claude auth status --json)"
    else
      log "  --  Claude auth: no subscription login (claude auth login)"
    fi
  fi
  for rel in "${BSTACK_PI_RENDERED[@]}" extensions/fallback.ts extensions/model-pin.ts extensions/provider-error.ts extensions/exa.ts extensions/web-search.ts extensions/guard.ts guard-ask.ts web-holder.ts extensions/siblings.ts \
    extensions/actor.ts extensions/review.ts "$BSTACK_PI_EMPHASIS" "${BSTACK_PI_WEB_FETCH[@]}" models lead.json review.json web-reader.json roles.json; do
    if [[ ! -f "$BSTACK_PI_DIR/$rel" ]]; then
      log "  missing  bstack $BSTACK_PI_DIR/$rel (bercail update)"
      missing=1
    fi
  done
  if [[ -f "$BSTACK_PI_DIR/$BSTACK_PI_EMPHASIS" ]]; then
    log "  ok  pi-emphasis $(jq -r '.[] | select(.name == "pi-emphasis") | .known[0:12]' "$BERCAIL_DEPS_JSON" 2>/dev/null) (reply pills and icons)"
  fi
  local provider at why
  while IFS=$'\t' read -r provider at model why; do
    log "  dead  bstack $provider ($model) at $at: $why (add credits or a subscription)"
  done < <(bstack_pi_dead)
  local warnings refusals times top
  IFS=$'\t' read -r warnings refusals times top < <(bstack_guard_week)
  if ((warnings + refusals == 0)); then
    log "  ok  guard: no warnings or refusals in the last 7 days"
  else
    log "  guard  $warnings warning(s) and $refusals refusal(s) in the last 7 days; most often ($times): $top"
    log "        (jq . ${XDG_STATE_HOME:-$HOME/.local/state}/bercail/guard-warnings.jsonl)"
  fi
  if [[ $BSTACK_GPT_ONLY == 1 && -z "$BSTACK_SOL" ]]; then
    log "  missing  $BSTACK_PAIR_MISSING"
    return 1
  fi
  if [[ -f "$BSTACK_PI_DIR/models" ]] && [[ "$(_bstack_resolved_text)" != "$(<"$BSTACK_PI_DIR/models")" ]]; then
    log "  stale  bstack models (a login or model changed since the last deploy; bercail update)"
    missing=1
  fi
  if [[ $BSTACK_GPT_ONLY == 1 ]]; then
    [[ $missing != 0 ]] || log "  ok  bstack (lead=$(_bstack_pi_model_id "$BSTACK_ASTRA"), shep=$(_bstack_pi_model_id "$BSTACK_ASTRA"))"
    return "$missing"
  fi
  for family in "${BSTACK_FAMILIES[@]}"; do
    if bstack_family_connected "$family"; then
      any_login=1
      model="$(bstack_resolve_model "$family")"
      if [[ -n "$model" ]] && ! _bstack_pi_known "$model"; then
        log "  unknown  bstack $family model $model is not in pi --list-models"
        missing=1
      fi
    else
      log "  --  bstack $family: not logged in ($(bstack_login_command "$family"))"
    fi
  done
  if [[ "$any_login" -eq 0 ]]; then
    log "  missing  bstack login: none of Claude Code, openai is ready in Pi"
    missing=1
  fi
  local shep
  if ! shep="$(_shep_model)"; then
    log "  refused  $shep"
    missing=1
  elif [[ "$missing" -eq 0 ]]; then
    log "  ok  bstack (lead=$(_bstack_pi_model_id "$(bstack_role_model lead)"), shep=$shep)"
  fi
  return "$missing"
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

# The role models and their fallback pins, as deploy would render them now.
_bstack_resolved_text() {
  local spec opencode
  if [[ $BSTACK_GPT_ONLY == 1 ]]; then
    printf 'gpt_only=true\ngpt=%s\njudge=%s\n' "$BSTACK_ASTRA" "$BSTACK_SOL"
    return
  fi
  for spec in claude fable gpt; do
    printf '%s=%s\n' "$spec" "$(bstack_resolve_model "$spec")"
  done
  opencode="$(toml_value "$BERCAIL_USER_CONFIG" bstack opencode)"
  printf 'opencode=%s\n' "${opencode:-$(_bstack_newest kimi)}"
  # The judge's fallback steps.
  printf 'sonnet=%s\nglm=%s\n' "$(_bstack_newest sonnet)" "$(_bstack_newest glm)"
}

BSTACK_PAIR_MISSING='GPT-only needs a GPT Astra and a GPT Sol on one logged-in OpenAI provider; check /login and pi --offline --list-models, then run bercail reconfigure'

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
  work="$(mktemp -d)" || return 1
  if _bstack_gpt_only; then
    _bstack_disable_pi "$work" || { rm -rf "$work"; return 1; }
  else
    bstack_warn_old_config
  fi
  _bstack_install_pi || { rm -rf "$work"; return 1; }
  _bstack_gpt_only || _bstack_pi_cache_bridge
  if ! cp -R "$(install_src_dir)/bstack" "$work/src"; then
    warn "could not read bstack/ from $(install_src_dir)"
    rm -rf "$work"
    return 1
  fi
  # Before the catalog is read, so the families see these models.
  _bstack_pi_models "$work" || true
  bstack_load_state reload
  if [[ $BSTACK_GPT_ONLY == 1 && -z "$BSTACK_SOL" ]]; then
    warn "$BSTACK_PAIR_MISSING"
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
  [[ $BSTACK_GPT_ONLY == 1 ]] || _bstack_pi_bridge_compaction "$work" || true
  _bstack_pi_keys "$work" || true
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

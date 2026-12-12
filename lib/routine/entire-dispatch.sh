#!/usr/bin/env bash
# shellcheck shell=bash
# The entire-dispatch routine, run = "entire-dispatch"
# (docs/routines.md#the-entire-dispatch-routine): a cloud dispatch of the last
# day's work in Shep's repos on Entire, written to routines/<name>/<date>.md,
# and one finding that names the file. Never --local: that spends the local
# agent's tokens. A dry run dispatches nothing and writes nothing.
set -euo pipefail

lib="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/common.sh
source "$lib/common.sh"
for n in "${BERCAIL_LIBS[@]}"; do
  # shellcheck source=/dev/null
  source "$lib/$n.sh"
done
# shellcheck source=lib/routine.sh
source "$lib/routine.sh"

name="${1:?usage: entire-dispatch.sh <routine name>}"
dir="$(routine_dir)/$name"
dry="${BERCAIL_ROUTINE_DRY_RUN:-0}"

# The repo's slug on Entire, gh/<owner>/<repo> or et/<project>/<repo>: its
# origin is on Entire, or on GitHub with Entire capturing the checkout.
_slug() {
  local url
  url="$(git -C "$1" remote get-url origin 2>/dev/null)" || return 1
  url="${url%/}"
  url="${url%.git}"
  if [[ "$url" =~ ^entire://[^/]+/((et|gh)/[^/]+/[^/]+)$ ]]; then
    printf '%s' "${BASH_REMATCH[1]}"
  elif [[ "$url" =~ ^(https://|ssh://git@|git@)github\.com[:/]([^/]+/[^/]+)$ ]] && git_backend_entire_capture "$1"; then
    printf 'gh/%s' "${BASH_REMATCH[2]}"
  else
    return 1
  fi
}

err="$(mktemp)" out="$(mktemp)"
trap 'rm -f "$err" "$out"' EXIT

# Each of Shep's repos on Entire once, in Shep's order, as {slug, in}: the
# jurisdictions Entire places it in, null when Entire did not show it. Each
# checkout of them, as {slug, main}: two clones of a repo are one repo.
_shep_need_policy
repos="" mains="" why=""
declare -A seen=()
while IFS=$'\t' read -r main _; do
  slug="$(_slug "$main")" || continue
  mains+="$(jq -nc --arg m "$main" --arg s "$slug" '{slug: $s, main: $m}')"$'\n'
  [[ ! -v 'seen[$slug]' ]] || continue
  seen[$slug]=1
  view="$(entire repo view "/$slug" --json </dev/null 2>"$err")" || { view=null why="$(tail -n 1 "$err")"; }
  repos+="$(jq -c --arg s "$slug" '{slug: $s, in: (if . == null then null else [.placements[]?.jurisdiction] | unique end)}' \
    <<<"$view" 2>/dev/null)" || die "entire repo view /$slug --json printed something other than JSON"
  repos+=$'\n'
done < <(_shep_repo_list)
[[ -n "$repos" ]] || die "none of Shep's repos is on Entire (bercail shep repos): an origin on Entire, or on GitHub with Entire enabled"

# A dispatch covers at most 5 repos, in one jurisdiction: the one most of them
# are in, the first one Shep's order meets on a tie. The rest are left out.
pick="$(jq -sc '
  ([.[].in // [] | .[]] | reduce .[] as $j ([]; if index([$j]) then . else . + [$j] end)) as $order
  | . as $all
  | ($order | sort_by(. as $j | -([$all[] | select(.in // [] | index($j))] | length)) | first) as $j
  | ([.[] | select(.in // [] | index($j))] | .[:5]) as $in
  | {jurisdiction: $j, repos: $in,
     left: [.[] | select(. as $r | $in | index($r) | not)
       | "\(.slug) (\(if .in == null then "Entire did not show it" elif (.in | index($j)) then "past 5" else "in \(.in | join(", ")), not \($j)" end))"]}' \
  <<<"$repos")"
jq -e '.repos != []' <<<"$pick" >/dev/null \
  || die "Entire did not show any of Shep's repos on it: $(jq -r '.left | join(", ")' <<<"$pick")${why:+; it said: $why}"

if [[ "$dry" != 1 ]]; then
  mkdir -p "$dir"
  left="$(jq -r '.left | join(", ")' <<<"$pick")"
  if [[ -n "$left" ]]; then
    printf '%s\n' "$left" >"$dir/left-out.tmp" && mv -f "$dir/left-out.tmp" "$dir/left-out" \
      || die "could not write $dir/left-out"
  else
    rm -f "$dir/left-out"
  fi
fi

# Quiet when none of their checkouts has a commit in the window, on any
# branch. --since-as-filter: --since stops at the first older commit, and
# would miss a recent one behind a backdated tip.
active=""
while IFS= read -r main; do
  found="$(git -C "$main" log --all --since-as-filter=24.hours.ago -1 --format=%H 2>"$err")" \
    || die "git log failed in $main$(tail -n 1 "$err" | sed 's/^/: /')"
  [[ -z "$found" ]] || active=1
done < <(jq -r --argjson p "$pick" 'select(.slug | IN($p.repos[].slug)) | .main' <<<"$mains")
[[ -n "$active" ]] || exit 0

day="$(date +%F)"
file="$dir/$day.md"
if [[ "$dry" != 1 ]]; then
  rc=0
  entire dispatch --repos "$(jq -r '[.repos[].slug] | join(",")' <<<"$pick")" \
    --jurisdiction "$(jq -r .jurisdiction <<<"$pick")" --since 1d --voice neutral </dev/null >"$out" 2>"$err" || rc=$?
  ((rc == 0)) || die "entire dispatch failed (status $rc)$(tail -n 1 "$err" | sed 's/^/: /')"
  [[ -s "$out" ]] || die "entire dispatch printed nothing"
  mv "$out" "$file" || die "could not write $file"
fi
jq -nc --arg day "$day" --arg file "$file" --argjson p "$pick" '
  {key: "entire-dispatch:\($day)", title: "Entire dispatch for \($day), \($p.repos | length) repos: \($file)",
   detail: ([$p.repos | map(.slug) | join(", ")] + if $p.left == [] then [] else ["left out \($p.left | join(", "))"] end | join("; "))}'

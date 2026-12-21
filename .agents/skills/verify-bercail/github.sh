#!/usr/bin/env bash
# Print the push and delete as separate commands so the desk's guard sees both.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
branch="$(git symbolic-ref -q --short HEAD)" ||
  { printf 'github.sh: HEAD is detached; run it on your branch\n' >&2; exit 2; }

if (($# == 0)); then
  left="$(git diff --name-only && git ls-files -o --exclude-standard)"
  [[ -z "$left" ]] ||
    { printf 'github.sh: stage these first (git add) or CI will miss them:\n%s\n' "$left" >&2; exit 2; }
  # commit-tree leaves the branch and index in place.
  tree="$(git write-tree)"
  sha="$(git commit-tree "$tree" -p HEAD -m "verify: staged tree of $branch")"
  ref="bercail-verify/$branch/$sha"
  printf 'next: git -C %q push origin %s:refs/heads/%q\n' "$PWD" "$sha" "$ref"
  printf 'then: %q wait %q\n' "$PWD/.agents/skills/verify-bercail/github.sh" "$ref"
  exit 0
fi

export REF="${2:-}"
export SHA="${REF##*/}"
[[ "$1" == wait && $# -eq 2 && "$SHA" =~ ^[0-9a-f]{40}$ && "$REF" == "bercail-verify/$branch/$SHA" ]] ||
  { printf 'usage: github.sh, then github.sh wait bercail-verify/<branch>/<sha>\n' >&2; exit 2; }
tree="$(git rev-parse --verify "$SHA^{tree}")"
printf 'cleanup after the run: git -C %q push origin --delete refs/heads/%q\n' "$PWD" "$REF"

# GitHub's head_sha search can lag a finished run. Find the exact push on
# the recent list as land does, then follow its id even after it scrolls off.
id=""
while ((SECONDS < 3600)); do
  if [[ -z "$id" ]]; then
    id="$(timeout 60 gh api 'repos/{owner}/{repo}/actions/runs?per_page=100' --jq '
      [.workflow_runs[] | select(.head_branch == env.REF and .head_sha == env.SHA and .event == "push"
        and .path == ".github/workflows/ci.yml")] | max_by(.id) | .id // empty')"
  fi
  if [[ -n "$id" ]]; then
    line="$(timeout 60 gh api "repos/{owner}/{repo}/actions/runs/$id" --jq '[.status, (.conclusion // "-"), .html_url] | @tsv')"
    IFS=$'\t' read -r status conclusion url <<<"$line"
    if [[ "$status" == completed ]]; then
      printf 'ci.yml on %s: %s, %s\n' "$REF" "$conclusion" "$url"
      [[ "$(git write-tree)" == "$tree" ]] ||
        { printf 'github.sh: staged tree changed; verify the new tree\n' >&2; exit 1; }
      [[ "$conclusion" == success && -n "$url" ]]
      exit
    fi
  fi
  sleep 15
done
printf 'github.sh: no finished ci.yml run on %s after an hour; check the push and GitHub Actions\n' "$REF" >&2
exit 1

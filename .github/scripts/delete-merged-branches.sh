#!/usr/bin/env bash
# Sweep: delete head branches of merged PRs, after retargeting any open PRs stacked on them.
#
# Usage: REPO=owner/name GH_TOKEN=... [DRY_RUN=1] [MAX_PAGES=20] .github/scripts/delete-merged-branches.sh
# With DRY_RUN=1 nothing is written: every decision is logged as "would ...".
#
# Rules (see .github/workflows/delete-merged-branches.yml for why this is a sweep):
#   - only merged PRs whose head branch lives in this repo (never forks), and never the default branch
#   - the branch must still exist and its tip must equal the merged PR's head SHA (never delete
#     commits pushed after the merge)
#   - never delete a branch that an open PR still uses as its head
#   - open PRs based on the branch are retargeted first, to the merged PR's own base (like GitHub's
#     built-in auto-delete); if that fails the branch is kept. The retarget is done with
#     GITHUB_TOKEN, which does not re-trigger auto-merge.yml, so auto-merge is enabled here with
#     the same rule, but only when the new base is the default branch (a child of a PR merged
#     into another feature branch must not get its parent's unmerged changes auto-merged).
set -euo pipefail

REPO="${REPO:-${GITHUB_REPOSITORY:-}}"
DRY_RUN="${DRY_RUN:-0}"
MAX_PAGES="${MAX_PAGES:-20}"
[ -n "$REPO" ] || { echo "REPO (owner/name) is required" >&2; exit 2; }

# Must stay in sync with the protected-files rule in .github/workflows/auto-merge.yml.
PROTECTED_RE='(^|/)CLAUDE\.md$|^\.claude/agents/|^\.github/'

failures=0
deleted=0

log() { echo "$*"; }

# URL-encode a ref name but keep the path slashes.
encode_ref() { jq -rn --arg b "$1" '$b | @uri' | sed 's|%2F|/|g'; }

# Print all items of a paginated list endpoint as one JSON array (manual paging; --paginate can
# silently stop). $1 = path with query string.
list_all() {
  local path="$1" page=1 chunk out='[]'
  while [ "$page" -le "$MAX_PAGES" ]; do
    chunk=$(gh api "repos/$REPO/$path&per_page=100&page=$page")
    [ "$(jq 'length' <<<"$chunk")" -gt 0 ] || break
    out=$(jq -s 'add' <<<"$out"$'\n'"$chunk")
    [ "$(jq 'length' <<<"$chunk")" -ge 100 ] || break
    page=$((page + 1))
  done
  printf '%s' "$out"
}

default_branch=$(gh api "repos/$REPO" --jq .default_branch)
log "repo=$REPO default_branch=$default_branch dry_run=$DRY_RUN"

open_prs=$(list_all "pulls?state=open")

# One paged list of existing branches, so merged PRs whose branch is already gone need no
# per-PR call.
declare -A branch_exists=()
while IFS= read -r b; do
  [ -z "$b" ] || branch_exists["$b"]=1
done < <(list_all "branches?" | jq -r '.[].name')

# Enable auto-merge on a retargeted child using the same rule as auto-merge.yml:
# same-repo, non-draft PRs only; leave it off if the PR touches protected files. Fails closed:
# if the file list can't be read completely, auto-merge stays off and an error is counted.
# Repo names are case-insensitive on GitHub (the API reports "lanceheld/BP"), so the repo
# comparison lowercases both sides.
enable_auto_merge() {
  local n="$1" count pr url head_repo draft head_sha changed files page=1 chunk protected
  if ! pr=$(gh api "repos/$REPO/pulls/$n"); then
    log "  ERROR #$n: could not read PR, auto-merge left off"
    failures=$((failures + 1))
    return 0
  fi
  url=$(jq -r '.html_url' <<<"$pr")
  head_repo=$(jq -r '.head.repo.full_name // ""' <<<"$pr")
  draft=$(jq -r '.draft' <<<"$pr")
  head_sha=$(jq -r '.head.sha' <<<"$pr")
  changed=$(jq -r '.changed_files' <<<"$pr")
  if [ "${head_repo,,}" != "${REPO,,}" ]; then
    log "  #$n: from a fork, auto-merge left off"
    return 0
  fi
  if [ "$draft" = "true" ]; then
    log "  #$n: draft, auto-merge left off (auto-merge.yml enables it on ready_for_review)"
    return 0
  fi
  files=""
  while :; do
    if ! chunk=$(gh api "repos/$REPO/pulls/$n/files?per_page=100&page=$page" --jq '.[].filename'); then
      log "  ERROR #$n: could not list changed files, auto-merge left off"
      failures=$((failures + 1))
      return 0
    fi
    [ -n "$chunk" ] || break
    files+="$chunk"$'\n'
    [ "$(wc -l <<<"$chunk")" -ge 100 ] || break
    page=$((page + 1))
    [ "$page" -le 30 ] || break
  done
  count=$(grep -c . <<<"$files" || true)
  if [ "$count" -ne "$changed" ] || [ "$changed" -ge 3000 ]; then
    log "  #$n: file list incomplete ($count of $changed, API caps at 3000), treated as protected, auto-merge left off"
    return 0
  fi
  protected=$(grep -E "$PROTECTED_RE" <<<"$files" || true)
  if [ -n "$protected" ]; then
    log "  #$n: touches protected files, auto-merge left off (Lance merges by hand): $(tr '\n' ' ' <<<"$protected")"
    return 0
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "  #$n: would enable auto-merge (squash, head $head_sha)"
  elif gh pr merge --auto --squash --match-head-commit "$head_sha" "$url"; then
    log "  #$n: auto-merge enabled"
  else
    log "  #$n: WARNING could not enable auto-merge; auto-merge.yml will on the next push or edit"
  fi
}

process_branch() {
  local branch="$1" sha="$2" pr="$3" newbase="$4" enc tip children n out
  enc=$(encode_ref "$branch")
  log "branch $branch (merged PR #$pr, head $sha)"

  if [ -z "${branch_exists[$branch]:-}" ]; then
    log "  skip: branch no longer exists"
    return 0
  fi
  if ! tip=$(gh api "repos/$REPO/git/ref/heads/$enc" --jq .object.sha 2>/dev/null); then
    log "  skip: could not read branch tip (gone, or API error)"
    return 0
  fi
  if [ "$tip" != "$sha" ]; then
    log "  skip: tip $tip differs from merged head $sha (pushed to after the merge)"
    return 0
  fi
  if [ -n "$(jq -r --arg b "$branch" '.[] | select((.head.repo.full_name | ascii_downcase) == ($ENV.REPO | ascii_downcase) and .head.ref == $b) | .number' <<<"$open_prs")" ]; then
    log "  skip: an open PR uses this branch as its head"
    return 0
  fi

  children=$(jq -r --arg b "$branch" '.[] | select(.base.ref == $b) | .number' <<<"$open_prs")
  for n in $children; do
    if [ "$DRY_RUN" = "1" ]; then
      log "  would retarget #$n to $newbase"
    elif gh api -X PATCH "repos/$REPO/pulls/$n" -f "base=$newbase" >/dev/null; then
      log "  retargeted #$n to $newbase"
    else
      log "  ERROR: could not retarget #$n; keeping branch"
      failures=$((failures + 1))
      return 0
    fi
    if [ "$newbase" = "$default_branch" ]; then
      enable_auto_merge "$n"
    else
      log "  #$n: new base is $newbase, not $default_branch, auto-merge left off"
    fi
  done

  if [ "$DRY_RUN" = "1" ]; then
    log "  would delete $branch"
    deleted=$((deleted + 1))
    return 0
  fi
  if out=$(gh api -X DELETE "repos/$REPO/git/refs/heads/$enc" 2>&1); then
    log "  deleted $branch"
    deleted=$((deleted + 1))
  elif grep -qE 'HTTP (404|422)|Not Found|Reference does not exist' <<<"$out"; then
    log "  not deleted (already gone or blocked by a rule): $out"
  else
    log "  ERROR: delete failed: $out"
    failures=$((failures + 1))
  fi
}

export REPO
page=1
while [ "$page" -le "$MAX_PAGES" ]; do
  chunk=$(gh api "repos/$REPO/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=$page")
  count=$(jq 'length' <<<"$chunk")
  [ "$count" -gt 0 ] || break
  rows=$(jq -r --arg def "$default_branch" '
    .[] | select(.merged_at != null
                 and .head.repo != null
                 and (.head.repo.full_name | ascii_downcase) == ($ENV.REPO | ascii_downcase)
                 and .head.ref != "main" and .head.ref != $def)
    | [.head.ref, .head.sha, .number, .base.ref] | @tsv' <<<"$chunk")
  while IFS=$'\t' read -r branch sha pr base; do
    [ -n "$branch" ] || continue
    process_branch "$branch" "$sha" "$pr" "$base"
  done <<<"$rows"
  [ "$count" -ge 100 ] || break
  page=$((page + 1))
done

log "done: $deleted branch(es) $([ "$DRY_RUN" = "1" ] && echo 'would be deleted' || echo deleted), $failures error(s)"
[ "$failures" -eq 0 ]

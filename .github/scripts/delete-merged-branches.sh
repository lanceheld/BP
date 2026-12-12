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
#   - open PRs based on the branch are retargeted to the default branch first; if that fails the
#     branch is kept. The retarget is done with GITHUB_TOKEN, which does not re-trigger
#     auto-merge.yml, so auto-merge is enabled here with the same rule.
set -euo pipefail

REPO="${REPO:-${GITHUB_REPOSITORY:-}}"
DRY_RUN="${DRY_RUN:-0}"
MAX_PAGES="${MAX_PAGES:-20}"
[ -n "$REPO" ] || { echo "REPO (owner/name) is required" >&2; exit 2; }

# Repo names are case-insensitive on GitHub (the API reports "lanceheld/BP"), so compare lowercased.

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

# Enable auto-merge on a retargeted child using the same rule as auto-merge.yml:
# same-repo, non-draft PRs only; leave it off if the PR touches protected files.
enable_auto_merge() {
  local n="$1" url head_repo draft protected
  url=$(jq -r --argjson n "$n" '.[] | select(.number == $n) | .html_url' <<<"$open_prs")
  head_repo=$(jq -r --argjson n "$n" '.[] | select(.number == $n) | .head.repo.full_name // ""' <<<"$open_prs")
  draft=$(jq -r --argjson n "$n" '.[] | select(.number == $n) | .draft' <<<"$open_prs")
  if [ "${head_repo,,}" != "${REPO,,}" ]; then
    log "  #$n: from a fork, auto-merge left off"
    return 0
  fi
  if [ "$draft" = "true" ]; then
    log "  #$n: draft, auto-merge left off (auto-merge.yml enables it on ready_for_review)"
    return 0
  fi
  protected=$(gh api --paginate "repos/$REPO/pulls/$n/files" --jq '.[].filename' | grep -E "$PROTECTED_RE" || true)
  if [ -n "$protected" ]; then
    log "  #$n: touches protected files, auto-merge left off (Lance merges by hand): $(tr '\n' ' ' <<<"$protected")"
    return 0
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "  #$n: would enable auto-merge (squash)"
  elif gh pr merge --auto --squash "$url"; then
    log "  #$n: auto-merge enabled"
  else
    log "  #$n: WARNING could not enable auto-merge; auto-merge.yml will on the next push or edit"
  fi
}

process_branch() {
  local branch="$1" sha="$2" pr="$3" enc tip children n
  enc=$(encode_ref "$branch")
  log "branch $branch (merged PR #$pr, head $sha)"

  if ! tip=$(gh api "repos/$REPO/git/ref/heads/$enc" --jq .object.sha 2>/dev/null); then
    log "  skip: branch no longer exists"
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
      log "  would retarget #$n to $default_branch"
      enable_auto_merge "$n"
    elif gh api -X PATCH "repos/$REPO/pulls/$n" -f "base=$default_branch" >/dev/null; then
      log "  retargeted #$n to $default_branch"
      enable_auto_merge "$n"
    else
      log "  ERROR: could not retarget #$n; keeping branch"
      failures=$((failures + 1))
      return 0
    fi
  done

  if [ "$DRY_RUN" = "1" ]; then
    log "  would delete $branch"
    deleted=$((deleted + 1))
    return 0
  fi
  local out
  if out=$(gh api -X DELETE "repos/$REPO/git/refs/heads/$enc" 2>&1); then
    log "  deleted $branch"
    deleted=$((deleted + 1))
  elif grep -qE 'HTTP (404|422)|Not Found|Reference does not exist' <<<"$out"; then
    log "  already gone"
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
    | [.head.ref, .head.sha, .number] | @tsv' <<<"$chunk")
  while IFS=$'\t' read -r branch sha pr; do
    [ -n "$branch" ] || continue
    process_branch "$branch" "$sha" "$pr"
  done <<<"$rows"
  [ "$count" -ge 100 ] || break
  page=$((page + 1))
done

log "done: $deleted branch(es) $([ "$DRY_RUN" = "1" ] && echo 'would be deleted' || echo deleted), $failures error(s)"
[ "$failures" -eq 0 ]

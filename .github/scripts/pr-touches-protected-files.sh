#!/usr/bin/env bash
# The protected-files rule, shared by .github/workflows/auto-merge.yml and
# .github/scripts/delete-merged-branches.sh. Auto-merge may be enabled only on exit 0.
#
# Usage: GH_TOKEN=... .github/scripts/pr-touches-protected-files.sh <owner/name> <pr-number>
#
# Exit codes (the reason is printed on stdout):
#   0   the complete file list was read and no file in it is protected
#   1   treated as protected: a protected file is touched, or the list may be incomplete
#       (its length differs from the PR's changed_files, or changed_files is 3000 or more)
#   2+  error: bad usage, an API call failed, or a response could not be understood
#
# Protected paths (Lance merges these by hand): any CLAUDE.md, .claude/agents/ and .github/.
# A rename counts if either the old or the new path is protected.
#
# Fails closed: every step is checked, and any unexpected exit is turned into exit 2.
set -uo pipefail

PROTECTED_RE='(^|/)CLAUDE\.md$|^\.claude/agents/|^\.github/'
PER_PAGE=100
FILES_CAP=3000 # the "list pull request files" endpoint returns at most this many

finished=0
trap '[ "$finished" = 1 ] || exit 2' EXIT

finish() {
  finished=1
  echo "$2"
  exit "$1"
}

[ "$#" -eq 2 ] || finish 2 "usage: $0 <owner/name> <pr-number>"
repo="$1"
n="$2"
[[ "$repo" == */* ]] || finish 2 "error: repository must be owner/name"
[[ "$n" =~ ^[0-9]+$ ]] || finish 2 "error: PR number must be numeric"

pr=$(gh api "repos/$repo/pulls/$n") || finish 2 "error: could not read PR #$n"
changed=$(jq -r '.changed_files | select(type == "number")' <<<"$pr") ||
  finish 2 "error: unreadable response for PR #$n"
[[ "$changed" =~ ^[0-9]+$ ]] || finish 2 "error: PR #$n has no changed_files count"
[ "$changed" -lt "$FILES_CAP" ] ||
  finish 1 "protected: PR #$n changes $changed files, and the API lists at most $FILES_CAP"

# Page by hand: `gh api --paginate` can stop early without saying so.
page=1
listed=0
matches=""
while :; do
  chunk=$(gh api "repos/$repo/pulls/$n/files?per_page=$PER_PAGE&page=$page") ||
    finish 2 "error: could not list the files of PR #$n (page $page)"
  size=$(jq -r 'if type == "array" and all(.[]; .filename | type == "string")
                then length else error("not a file list") end' <<<"$chunk") ||
    finish 2 "error: unreadable file list for PR #$n (page $page)"
  [[ "$size" =~ ^[0-9]+$ ]] || finish 2 "error: empty response listing PR #$n (page $page)"
  # Match inside jq and print JSON strings, so an odd file name (e.g. with a newline) can
  # neither split a path nor inject a line into the workflow log.
  found=$(jq -r --arg re "$PROTECTED_RE" \
    '.[] | .filename, (.previous_filename // empty) | select(test($re)) | @json' <<<"$chunk") ||
    finish 2 "error: could not check the file list of PR #$n (page $page)"
  [ -z "$found" ] || matches+=" ${found//$'\n'/ }"
  listed=$((listed + size))
  [ "$size" -ge "$PER_PAGE" ] || break
  [ "$listed" -lt "$FILES_CAP" ] || break
  page=$((page + 1))
done

[ -z "$matches" ] || finish 1 "protected: PR #$n touches protected files:$matches"
[ "$listed" -eq "$changed" ] ||
  finish 1 "protected: file list for PR #$n is incomplete or out of date ($listed listed, changed_files is $changed)"
finish 0 "ok: PR #$n touches no protected files ($listed checked)"

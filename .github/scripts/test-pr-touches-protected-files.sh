#!/usr/bin/env bash
# Tests for pr-touches-protected-files.sh and its two callers (the run step of auto-merge.yml
# and delete-merged-branches.sh), with a fake `gh` on PATH serving fixtures. No network.
#
# Usage: .github/scripts/test-pr-touches-protected-files.sh
set -uo pipefail

scripts=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(cd "$scripts/../.." && pwd)
check="$scripts/pr-touches-protected-files.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Fake gh. Reads fixtures from $FIX; a missing fixture is an API failure. Logs every call.
mkdir "$work/bin"
cat >"$work/bin/gh" <<'FAKE'
#!/usr/bin/env bash
echo "gh $*" >>"$FIX/calls"
serve() {
  [ -f "$FIX/$1" ] || { echo '{"message":"Server Error"}'; echo "gh: HTTP 502" >&2; exit 1; }
  if [ -n "${2:-}" ]; then jq -r "$2" "$FIX/$1"; else cat "$FIX/$1"; fi
  exit 0
}
if [ "$1 $2" = "pr merge" ]; then
  exit 0
fi
[ "$1" = api ] || exit 1
[ "$2" != -X ] || exit 0 # retarget (PATCH) and branch delete always succeed
path="$2"
jqf=""
[ "${3:-}" = --jq ] && jqf="$4"
case "$path" in
  repos/o/r) serve repo.json "$jqf" ;;
  repos/o/r/pulls/*/files\?per_page=100\&page=*)
    n=${path#repos/o/r/pulls/}
    serve "files-${n%%/*}-${path##*&page=}.json" "$jqf" ;;
  repos/o/r/pulls\?state=open*) serve open.json "$jqf" ;;
  repos/o/r/pulls\?state=closed*) serve closed.json "$jqf" ;;
  repos/o/r/branches\?*) serve branches.json "$jqf" ;;
  repos/o/r/git/ref/heads/*) serve "ref-${path##*/}.json" "$jqf" ;;
  repos/o/r/pulls/*) serve "pr-${path##*/}.json" "$jqf" ;;
  *) echo "unexpected call: $*" >&2; exit 1 ;;
esac
FAKE
chmod +x "$work/bin/gh"
export PATH="$work/bin:$PATH"

passed=0
failed=0
ok() { passed=$((passed + 1)); echo "PASS $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1"; }

# new_fixture <name>: empty fixture directory, exported as FIX.
new_fixture() {
  export FIX="$work/$1"
  mkdir "$FIX"
  : >"$FIX/calls"
}
# pr <number> <changed_files>
pr() {
  jq -n --argjson n "$1" --argjson c "$2" '{number: $n, changed_files: $c, draft: false,
    html_url: "https://github.com/o/r/pull/\($n)",
    head: {sha: "childsha", repo: {full_name: "O/R"}}}' >"$FIX/pr-$1.json"
}
# files <number> <page> <path>...   ("old>new" is a rename)
files() {
  local out="$FIX/files-$1-$2.json"
  shift 2
  printf '%s\n' "$@" | jq -R 'split(">") | if length == 2
    then {filename: .[1], previous_filename: .[0], status: "renamed"}
    else {filename: .[0], status: "modified"} end' | jq -s . >"$out"
}
mapfile -t a100 < <(seq -f "src/a%g.ts" 100)
b49=("${a100[@]:0:49}")
b49=("${b49[@]/src\/a/src\/b}")

# expect <name> <exit code> <text the output must contain>
expect() {
  local out rc
  out=$("$check" o/r 7 2>/dev/null)
  rc=$?
  if [ "$rc" -eq "$2" ] && [[ "$out" == *"$3"* ]]; then
    ok "$1 (exit $rc): ${out:0:150}"
  else
    bad "$1: wanted exit $2 with '$3', got exit $rc: $out"
  fi
}

echo "== pr-touches-protected-files.sh"
new_fixture plain; pr 7 2; files 7 1 src/a.ts docs/CLAUDE.md.txt
expect "plain PR" 0 "touches no protected files (2 checked)"
new_fixture github; pr 7 2; files 7 1 src/a.ts .github/workflows/x.yml
expect "touches .github/" 1 '".github/workflows/x.yml"'
new_fixture claude; pr 7 1; files 7 1 packages/io/CLAUDE.md
expect "CLAUDE.md in a subfolder" 1 '"packages/io/CLAUDE.md"'
new_fixture rename; pr 7 1; files 7 1 ".claude/agents/qa.md>docs/qa.md"
expect "rename out of .claude/agents/" 1 '".claude/agents/qa.md"'
new_fixture newline; pr 7 1
jq -n '[{filename: ".github/a\n::error::x"}]' >"$FIX/files-7-1.json"
expect "newline in a file name stays escaped" 1 '".github/a\n::error::x"'
new_fixture files-fail; pr 7 2
expect "API failure on a files page" 2 "could not list the files of PR #7 (page 1)"
new_fixture page2-fail; pr 7 150; files 7 1 "${a100[@]}"
expect "API failure on the second files page" 2 "(page 2)"
new_fixture pr-fail; files 7 1 src/a.ts
expect "API failure on the PR endpoint" 2 "could not read PR #7"
new_fixture garbage; pr 7 1; echo '{"message":"nope"}' >"$FIX/files-7-1.json"
expect "files response is not a list" 2 "unreadable file list"
new_fixture empty; pr 7 1; : >"$FIX/files-7-1.json"
expect "empty files response" 2 "empty response"
new_fixture nocount; echo '{}' >"$FIX/pr-7.json"
expect "PR without changed_files" 2 "no changed_files count"
new_fixture mismatch; pr 7 5; files 7 1 src/a.ts src/b.ts
expect "count mismatch (truncated list)" 1 "2 listed, changed_files is 5"
new_fixture huge; pr 7 3000
expect "3000+ changed_files" 1 "changes 3000 files"
new_fixture multi; pr 7 150; files 7 1 "${a100[@]}"; files 7 2 "${b49[@]}" src/b50.ts
expect "150 files over 2 pages, none protected" 0 "(150 checked)"
new_fixture multi-bad; pr 7 150; files 7 1 "${a100[@]}"; files 7 2 "${b49[@]}" .github/x
expect "protected file on page 2" 1 '".github/x"'
new_fixture exact; pr 7 100; files 7 1 "${a100[@]}"; echo '[]' >"$FIX/files-7-2.json"
expect "exactly 100 files" 0 "(100 checked)"

echo "== auto-merge.yml run step"
step="$work/step.sh"
awk '/name: Enable auto-merge unless/ {s=1} s && /run: \|/ {r=1; next}
     r && /^      [-#]/ {exit} r {sub(/^          /, ""); print}' \
  "$root/.github/workflows/auto-merge.yml" >"$step"

# workflow <name> <job exit> <expected gh pr merge call>
workflow() {
  local rc calls
  (cd "$root" && REPO=o/r PR_NUMBER=7 PR_URL=URL bash -e "$step") >"$FIX/out" 2>&1
  rc=$?
  calls=$(grep '^gh pr merge' "$FIX/calls")
  if [ "$rc" -eq "$2" ] && [ "$calls" = "$3" ]; then
    ok "$1: job exit $rc, $calls"
  else
    bad "$1: wanted exit $2 and '$3', got exit $rc and '$calls'"
    cat "$FIX/out"
  fi
}
new_fixture wf-plain; pr 7 1; files 7 1 src/a.ts
workflow "plain PR enables" 0 "gh pr merge --auto --squash URL"
new_fixture wf-protected; pr 7 1; files 7 1 CLAUDE.md
workflow "protected PR disables, job passes" 0 "gh pr merge --disable-auto URL"
new_fixture wf-error; pr 7 1
workflow "API error disables, job fails" 1 "gh pr merge --disable-auto URL"

echo "== delete-merged-branches.sh (merged PR #1 with stacked children)"
# sweep_fixture <name> <child>...
sweep_fixture() {
  new_fixture "$1"
  shift
  echo '{"default_branch":"main"}' >"$FIX/repo.json"
  printf '%s\n' "$@" | jq -s 'map({number: ., base: {ref: "parent"},
    head: {ref: "child\(.)", repo: {full_name: "o/r"}}})' >"$FIX/open.json"
  echo '[{"name":"main"},{"name":"parent"}]' >"$FIX/branches.json"
  jq -n '[{number: 1, merged_at: "2026-01-01T00:00:00Z", base: {ref: "main"},
    head: {ref: "parent", sha: "abc", repo: {full_name: "o/r"}}}]' >"$FIX/closed.json"
  echo '{"object":{"sha":"abc"}}' >"$FIX/ref-parent.json"
}
# sweep <DRY_RUN>
sweep() {
  REPO=o/r DRY_RUN="$1" "$scripts/delete-merged-branches.sh" >"$FIX/out" 2>&1
  sweep_rc=$?
  sed 's/^/     | /' "$FIX/out"
}
has() { if grep -qF -- "$2" "$FIX/$3"; then ok "$1"; else bad "$1: '$2' not in $3"; fi; }
lacks() { if grep -qF -- "$2" "$FIX/$3"; then bad "$1: '$2' in $3"; else ok "$1"; fi; }

# #2 errors, #3 is plain, #4 is protected by a rename.
sweep_fixture dry 2 3 4
pr 2 1; pr 3 1; files 3 1 src/a.ts; pr 4 1; files 4 1 ".github/x>docs/x"
sweep 1
if [ "$sweep_rc" -ne 0 ]; then ok "dry run: sweep fails visibly on a check error"; else bad "dry run exit"; fi
has "dry run: errored child stays off" "ERROR #2: protected-files check failed (exit 2)" out
lacks "dry run: errored child not enabled" "#2: would enable" out
has "dry run: later plain child still enabled" "#3: would enable auto-merge" out
has "dry run: renamed child stays off" "#4: auto-merge left off" out
has "dry run: branch work continues" "would delete parent" out
lacks "dry run: no auto-merge writes" "gh pr merge" calls

# A wet run. Retargeting and deleting hit the same fake paths, which answer success.
sweep_fixture wet 2 3
pr 2 1; pr 3 1; files 3 1 src/a.ts
sweep 0
lacks "wet run: errored child never enabled" "--match-head-commit childsha https://github.com/o/r/pull/2" calls
has "wet run: errored child disabled" "gh pr merge --disable-auto https://github.com/o/r/pull/2" calls
has "wet run: plain child enabled" "gh pr merge --auto --squash --match-head-commit childsha https://github.com/o/r/pull/3" calls

echo
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]

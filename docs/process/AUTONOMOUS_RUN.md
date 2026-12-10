# Autonomous run procedure

A scheduled task starts a fresh cloud session every 4 hours. Each session acts as the **Engineering Manager (EM)** persona. It follows this procedure, dispatching the other personas in `.claude/agents/` as subagents. Work is tracked entirely in GitHub (issues, labels, PRs), so every run starts cold and picks up from there.

Use the GitHub **REST** API through `gh api` (GraphQL is not available in these sessions).

## 1. Orient (≤ 5 min)
1. Read `CLAUDE.md`, the roadmap #60, and the latest status comment on #60.
2. List open PRs and issues labeled `status:in-progress`, `status:in-review` or `status:blocked`.

## 2. Finish before starting
Priority order:
1. **An open PR from an earlier run** that isn't merged: fix CI failures, address review comments, get the missing reviews, merge it.
2. **A claimed issue whose claim is older than 6 hours** (the earlier run stopped): take it over, noting this in a comment.
3. Only then pick new work.

A claim younger than 6 hours belongs to a run that may still be active. Leave it alone.

## 3. Pick new work
Choose the next issue that:
- is open and not labeled `needs-human`, `status:blocked` or `status:in-progress`;
- has every issue in its **Depends on** section closed;
- is in the lowest-numbered open milestone (M0 before M1, …), preferring issues on the critical path in #60, then the lowest issue number.

If the issue is too big for one PR, plan slices and do the first slice now. Tick the issue's checkboxes as slices land, and keep the issue open until all are done.

Claim it: add `status:in-progress` and the lead `persona:*` label (see #63), and comment `Claimed by autonomous run <UTC timestamp>`.

## 4. Do the work through the personas
| Situation | Persona |
|---|---|
| Acceptance criteria unclear or missing | `pm` refines the issue first |
| Schema, package boundaries, renderer core, file format, plugin API | `architect` writes a short design note (in the PR description or `docs/`) before coding |
| Anything visible in the UI | `uiux` writes the interaction/look spec and reviews the result |
| Implementation + unit/render tests | `engineer` |
| E2E tests from the issue's **Tests** section | `qa` |
| `packages/io`, `packages/platform`, plugins, updater, CI workflows, new dependencies | `security` reviews |
| User-facing text, docs | `writer` |

Branch: `<persona>/<issue>-<slug>`. Open the PR early as a draft. The body says `Closes #N` (or `Part of #N` for a slice) and ends with the PR attribution line.

## 5. Review and merge
- Each required reviewer posts a PR comment titled `## <Persona> review: APPROVE` or `## <Persona> review: CHANGES REQUESTED` with its checklist (see `.github/pull_request_template.md`).
- **QA review is always required.** Other reviews follow the table above.
- **Merge rule:** squash-merge (`PUT /repos/lanceheld/bp/pulls/{n}/merge` with `merge_method=squash`) only when:
  - CI is green. Until #4 is merged, instead run `pnpm lint && pnpm typecheck && pnpm test` (and `pnpm e2e` once it exists) locally and paste the summary into the PR.
  - All required reviews say APPROVE, and no CHANGES REQUESTED is still unaddressed.
- After the merge: delete the branch, update labels (`status:in-review` → closed, or back to `status:ready` for a partial slice), and tick roadmap checkboxes in #60 for closed issues.

## 6. Report
At the end of every run:
1. Post **one short status comment on #60**: what merged (PR links), what's in progress, what's next, and any `needs-human` items.
2. End the session with the same summary as the final message (this is what is sent as the push notification and email).

## Limits and safety
- **Scope:** finish at most one issue, or one slice, per run, plus any cleanup from step 2. Stop starting new work after about 3 hours.
- **Never** push to `main`, force-push, rewrite published history, change repo settings, or delete branches you didn't create.
- **Never** weaken checks to get green: no skipping or deleting tests, no lowering coverage thresholds, no disabling lint rules or CI jobs. A test that keeps flaking gets the `flaky` label and an issue. Changes to `.github/workflows` require a Security review.
- **Never** commit secrets. Never create accounts, buy services, or set up signing certificates, app-store or cloud credentials. Those need Lance: label the issue `needs-human`, explain what's needed, and move on.
- Follow the clean-room rules (#2): no Adobe code, icons, logos, fonts or trademarks.
- If something looks wrong or risky and the procedure doesn't cover it, stop, label it `needs-human`, and report it in the summary.

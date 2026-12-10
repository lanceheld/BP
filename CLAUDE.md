# BP — instructions for agents

BP is a cross-platform reimplementation of Adobe XD. It matches XD's look and feel, menus, toolbars and hotkeys as closely as possible, and saves to local disk only (no cloud storage).

## Read first

- Roadmap and critical path: issue #60
- Clean-room and branding rules: issue #2. Never copy Adobe code, icons, logos, fonts or trademarks. Matching layout, behavior and shortcuts is fine.
- Tech stack: issue #1 (Tauri 2 + React/TypeScript + CanvasKit; web build used as the E2E target)
- Testing conventions: issue #62. Every change ships with the tests listed in its issue's **Tests** section.
- Agent personas and workflow: issue #63, with definitions in `.claude/agents/`
- Autonomous run procedure: `docs/process/AUTONOMOUS_RUN.md`

## Ground rules

- Work on a branch named `<persona>/<issue-number>-<slug>` and land it through a PR that says "Closes #N".
- Never push directly to `main`, force-push to `main`, rewrite published history or change repository settings.
- Merge policy: **agents never merge PRs.** Lance merges. When a PR has green CI (or, before #4 exists, a passing local lint/typecheck/test run pasted into the PR) and all required persona reviews (see #63) approve, the EM adds the `ready-to-merge` label and moves on to other work.
- PR comments are never ignored: the engineer fixes them in code, replies with what changed (and the commit SHA), then resolves the conversation. See `.claude/agents/engineer.md`.
- Don't wait on merges: stack dependent work on open PRs (base = the parent PR's branch). See **Stacked PRs** in `docs/process/AUTONOMOUS_RUN.md`.
- Keep PRs small and focused on one issue (split large issues into several PRs; tick the issue's checkboxes as you go).
- Never commit secrets, credentials or signing keys.
- Anything that needs a human decision (scope change, legal or branding question, paid service, account or secret): label the issue `needs-human`, explain what's needed in a comment, and move on to other work.

## Commands

Available now: `pnpm lint` (oxlint), `pnpm format` / `pnpm format:check` (Prettier), `pnpm audit`. CI (`.github/workflows/test.yml`, job **Lint and test**, a required status check) runs them on every PR.

Once #3 lands:

- `pnpm i`: install
- `pnpm dev`: run the desktop app; `pnpm dev:web` runs the web build
- `pnpm lint && pnpm format:check && pnpm typecheck && pnpm test`: required before every PR
- `pnpm e2e`: Playwright against the web build

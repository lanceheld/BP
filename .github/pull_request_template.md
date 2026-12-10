## What & why

<!-- Closes #N  (or: Part of #N) -->

## Design note

<!-- Required when the Architect or UI/UX persona is involved; otherwise "n/a" -->

## Tests

- [ ] Unit/render tests from the issue's **Tests** section
- [ ] E2E tests from the issue's **Tests** section
- [ ] CI (`Lint and test`) is green; `pnpm lint && pnpm format:check` (plus `pnpm typecheck && pnpm test` once #3 adds them) pass locally. Paste a local summary only for checks CI doesn't run yet

## Required reviews (posted as PR comments)

- [ ] QA (always)
- [ ] UI/UX (UI changes)
- [ ] System Architect (schema, package boundaries, renderer core, file format, plugin API)
- [ ] Security (packages/io, packages/platform, plugins, updater, workflows, new dependencies)
- [ ] Tech Writer (user-facing text or docs)

## Clean-room check (#2)

- [ ] No Adobe code, icons, logos, fonts or trademarks

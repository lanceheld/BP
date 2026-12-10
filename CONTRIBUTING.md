# Contributing to BP

BP is a clean-room, look-alike reimplementation of Adobe XD. It aims to match XD's layout, menus, toolbars and keyboard shortcuts as closely as possible, while every line of code and every asset is our own. BP is local-only: documents are saved to the user's disk and there is no cloud storage.

Contributions come from people and from Claude Code agents working through the personas in `.claude/agents/`. The same rules apply to both.

## Clean-room and branding rules

These rules come from issue #2. They decide where our knowledge of XD may come from and what may end up in the repository and in shipped builds.

### Where specs may come from
- **Allowed:** watching how XD behaves when you use it, XD's public documentation (read for understanding, never copied), and users' own `.xd` files for interoperability (see below).
- **Not allowed:** decompiling, disassembling or otherwise inspecting XD's binaries; copying XD's code, binaries, resources (icons, images, fonts, sounds, templates) or documentation text.

### What may match XD
- Colors, spacing, sizes and other layout metrics may be measured from XD so BP looks and feels the same.
- Menu names, menu structure, panel layout and keyboard shortcuts may match XD. They describe behavior, not copied material.

### What must be our own
- **Icons:** an original icon set drawn on a 24px grid in a 1.5px stroke style, similar in weight to XD's. Never extract, trace or redraw XD's icons from screenshots.
- **Font:** XD's UI font (Adobe Clean) is proprietary. BP uses **Source Sans 3** (SIL Open Font License) as a close match and ships its license with the app.
- **Names and marks:** no Adobe or XD names, logos or product marks in BP's UI, installer, app icon, store listings or file-association icons. BP has its own app icon.
- **Text:** docs, tooltips, dialogs and error messages are written from scratch. Don't paraphrase Adobe's help pages; describe what BP does in our own words.

### Naming Adobe XD
- In internal docs, issues and PRs it's fine to name "Adobe XD" to describe what we match or what we're compatible with.
- In user-facing text, refer to XD only to describe compatibility, in plain words such as "opens .xd files", with no logos or styling that suggests a connection. The About window carries the disclaimer that BP is not affiliated with or endorsed by Adobe (#61).

### `.xd` import
- `.xd` import (#51) exists so users can open their own existing files. It is not a way to obtain Adobe content.
- Test fixtures for the importer must be files we create ourselves. Never commit third-party `.xd` files, Adobe sample files, UI kits or templates.

### Reference screenshots
> **Reviewers (PM, UI/UX): please confirm this rule.**

Screenshots and recordings of XD used for parity work (#56) are kept **outside the repository**. They are never committed, never used as golden images, and never shipped in the app, installers or docs. Golden images and doc screenshots always show BP.

### Third-party assets and licenses
- Every font, icon, image and library we add must have a license compatible with BP's distribution, recorded when it's added.
- That record feeds the Licenses / Acknowledgements list in the About window (#61). A PR that adds a dependency or asset without a known license is not ready to merge.

### If in doubt
Don't guess. Label the issue or PR `needs-human`, explain the question in a comment, and work on something else until Lance decides.

## Workflow

- **Read first:** `CLAUDE.md` (agent ground rules), `docs/process/AUTONOMOUS_RUN.md` (the autonomous run procedure) and `docs/ARCHITECTURE.md` (package layout and data flow). If these aren't on `main` yet, they arrive with PRs #64 and #65.
- **Branches:** `<persona>/<issue-number>-<slug>`, for example `writer/2-clean-room-guidelines`.
- **Pull requests:** small and focused on one issue. The description says `Closes #N` (or `Part of #N` for a slice) and follows the PR template, including the clean-room check.
- **Reviews:** each required persona review is posted as a PR comment, `## <Persona> review: APPROVE` or `## <Persona> review: CHANGES REQUESTED`. QA always reviews; the other required reviewers depend on what the PR touches (see #63).
- **Merging:** agents never merge. Lance merges. Nobody pushes directly to `main`, force-pushes to it or rewrites published history.
- **Tests:** every change ships with the tests listed in its issue's **Tests** section, following the conventions in #62.
- **Commands** (available once the monorepo scaffold, #3, lands):
  - `pnpm lint && pnpm typecheck && pnpm test` before every PR
  - `pnpm e2e` for the Playwright tests against the web build
- **Secrets:** never commit secrets, credentials or signing keys.

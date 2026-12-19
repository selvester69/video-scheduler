## this file logs all the changes done in each step

## 2026-12-19 — Consolidated Studio workspaces and modular frontend

- Replaced the 15-section sidebar with seven workspaces and contextual sub-navigation while preserving section hashes; added a schedule month calendar with day filtering and edit-to-reschedule actions.
- Moved the Studio stylesheet and app entry script into static assets and introduced native modules for API/auth, state, accessible confirmations, workspace routing, and workspace-specific behavior.
- Added live YouTube title/description/tags and Instagram caption counters with matching submit validation; wired shared YouTube hashtags and tags into the upload payload.
- Replaced native confirmation prompts with a shared dialog, added read-only per-rule slot previews with links to edit assigned jobs, and hid the unfinished raw JSON workflow editor.
- Updated Playwright specs and configured E2E runs to use a loopback-only API with disposable SQLite and media storage; documented frontend and test commands.
- Validation: `npm test` passed (64/64); `npm run test:e2e` passed (26 passed, 3 skipped because no connected platform accounts); JavaScript syntax, unique HTML IDs, and `git diff --check` passed.
- Files: `public/index.html`, `public/css/studio.css`, `public/js/`, `src/config.js`, `src/server.js`, `e2e/`, `playwright.config.js`, `.gitignore`, `README.md`.

## 2026-12-19 — Instagram OAuth and Insights

- Corrected Instagram long-lived token exchange to use Meta's `ig_exchange_token` grant and requested the `instagram_business_manage_insights` permission.
- Added Instagram Reel Insights retrieval and an authenticated analytics endpoint, with dashboard controls and display for Instagram metrics.
- Updated the README with the permission and Insights behavior.
- Validation: existing test suite passed (64 tests); mocked Instagram OAuth/Insights checks and syntax checks passed.
- Files: `src/services/instagram.js`, `src/routes/analytics.js`, `public/index.html`, `README.md`.

## 2026-12-19 — Grouping sidebar navigation

- Grouped existing navigation links into Home & Upload, Schedule, Automations, Library, Connections, and Settings & Ops. Existing section hashes and destinations remain unchanged.
- Automatically expands the current section's group as routes change.
- Validation: `npm test` passed (64 tests); inline JavaScript parsed, all 14 navigation links target existing sections, browser navigation verified, and `git diff --check` passed.
- Files: `public/index.html`.

## 2026-12-19 — Mobile navigation drawer

- Replaced the narrow-screen icon rail with a labeled slide-over sidebar, scrim dismissal, Escape-key close, focus restoration, and hidden-menu focus/accessibility handling.
- Validation: `npm test` passed (64 tests); inline JavaScript parsed; browser-checked the 390px mobile layout, group expansion, link navigation, drawer close, and Escape-key focus restoration.
- Files: `public/index.html`.

## 2026-12-19 — Multi-platform Connections shortcut

- Changed the header connection action to open the Connections page instead of starting YouTube OAuth. Platform-specific connect and reauthorization actions remain available there.
- Validation: `npm test` passed (64 tests); inline JavaScript parsed, header link target verified, and `git diff --check` passed.
- Files: `public/index.html`.

## 2026-12-19 — Clickable Castline home link

- Made the Castline brand link to the Studio Desk (`/#desk`) on both the app and login pages.
- Validation: verified both brand links target `/#desk`, inline scripts parse, and `git diff --check` passes.
- Files: `public/index.html`, `public/login.html`.

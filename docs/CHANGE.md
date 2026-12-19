## this file logs all the changes done in each step

## 2026-12-19 — Instagram OAuth and Insights

- Corrected Instagram long-lived token exchange to use Meta's `ig_exchange_token` grant and requested the `instagram_business_manage_insights` permission.
- Added Instagram Reel Insights retrieval and an authenticated analytics endpoint, with dashboard controls and display for Instagram metrics.
- Updated the README with the permission and Insights behavior.
- Validation: existing test suite passed (64 tests); mocked Instagram OAuth/Insights checks and syntax checks passed.
- Files: `src/services/instagram.js`, `src/routes/analytics.js`, `public/index.html`, `README.md`.

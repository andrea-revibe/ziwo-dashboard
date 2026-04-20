# Ziwo Calls Dashboard — Remaining Scope

> **Status (2026-04-16):** POC shipped and deployed to GitHub Pages. Data served from Google Sheets. Local CSV files kept as parallel backup.
>
> **Done:** scaffold, data loading (Sheets + local fallback), all 7 filters, 5 KPI cards, hierarchical theme explorer (Category → Subcategory → Qualifier Theme), paginated filtered table, single-call detail view, Calls-Over-Time + Category doughnut charts, AI modal stub (canned output), GitHub Pages deployment, Google Sheets data source.
>
> **Next:** automate Sheets append from analytics pipeline, 3 remaining charts, real Gemini wiring, cleanup of local-only code paths.

## Next steps (priority order)

### 1. Automate Google Sheets append

The analytics script at `~/Desktop/ziwo-call-analytics/` currently writes CSVs locally. Add a step that appends new rows to the published Google Sheet after each run.

Recommended approach: `gspread` (Python) with a Google Service Account. The Sheet is shared with the service account email. The pipeline runs manually on the dev machine.

### 2. Remaining charts (3 of 5)

- **Top Themes** (horizontal bar) — `qualifier_theme` sorted by frequency, top 10.
- **Friction vs. Subcategory** (stacked bar) — x-axis: subcategory; stacks: friction 0/1/2.
- **Queue Misrouting** (polar area) — per `queue_intent`, show % where `queue_matches_category = No`. This is calls-specific and the most dashboard-original view.

### 3. Real Gemini wiring

Replace the `buildStubSummary()` in `call-intelligence.js` with actual Gemini API calls. Pattern: `RevibeD-main/tickets/js/ticket_intelligence.js`. Key stored in `localStorage.cx_gemini_key` (shared with tickets module).

Two prompts planned:
- **Executive Summary** — filtered calls' summaries + intent triples → 4-paragraph markdown report.
- **Bucket Analyst** — given a theme or subcategory, summarize recurring issues in 3–4 sentences.

### 4. Cleanup after full Sheets migration

Once Sheets append is automated and stable:
- Remove `data/` folder from the repo entirely (currently `.gitignore`d).
- Simplify `data-loader.js` — remove `loadFromLocal()`, `MANIFEST_URL`, `DATA_BASE`, `fetchCsv()`.
- Simplify `app.js` — remove manifest-specific header logic.
- Consider removing `serve.sh` (no longer needed if Sheets is the sole source).

## Deferred (build if requested)

- **Web Worker extraction** — `filter-engine.js` already matches the worker contract. Extract if dataset grows beyond ~5k rows.
- **IndexedDB cache** — keyed by `filename + generated_at`. Not needed at current data volumes.
- **Firebase Auth** — gate to `@revibe.me` domain. Copy pattern from `RevibeD-main/tickets/js/firebase-service.js`.
- **Deep-analysis cards** — 6 theme-group cards (Delivery, Cashback, Payment, Device, Warranty, Cross-channel) with drill-down modals.
- **Detail view drawer** — replace `window.open` with an in-page right-side drawer for faster call flipping.
- **Per-agent filtering** — CSV has agent columns; add sidebar filter if agent-level slicing is requested.

## Local CSV fallback strategy

The `data/` folder is `.gitignore`d but maintained locally by the analytics pipeline. To revert to local CSVs:

1. Set `SHEETS_URL = null` in `calls/js/data-loader.js`
2. Run `bash serve.sh` (local server required for `fetch()`)
3. Open `http://localhost:8000/calls/`

The manifest at `data/index.json` and per-day CSVs at `data/calls_YYYY-MM-DD.csv` continue to be written by `/export-dashboard` in `ziwo-call-analytics`.

## Reference repos

- `~/Desktop/RevibeD-main/` — tickets/disputes dashboard this one mirrors. `tickets/index.html` is the richer template.
- `~/Desktop/ziwo-call-analytics/` — the pipeline that produces CSVs and appends to Sheets. Schema + classification rules live at `transcript-analysis-methodology.md`.

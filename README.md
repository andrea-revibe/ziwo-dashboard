# Ziwo Calls Dashboard

Browser-based analytics dashboard for Revibe customer calls. Consumes CSV exports from the sibling `ziwo-call-analytics` pipeline (at `~/Desktop/ziwo-call-analytics/`) and visualises category / subcategory / qualifier-theme patterns, friction, sentiment, and resolution.

Pure static site: HTML + Tailwind (CDN) + Chart.js + PapaParse. No build step, no backend.

## Run locally

```bash
bash serve.sh              # starts python -m http.server 8000 from this dir
```

Then open `http://localhost:8000/` (gateway) and click **Calls Analytics**.

Browsers refuse `fetch()` and Web Workers from `file://` URLs, so the static server is required — it is not a backend.

## Layout

```
ziwo-dashboard/
├── index.html                     Gateway landing page
├── serve.sh                       Local static server helper
├── css/revibe.png                 Logo (shared with RevibeD-main)
├── data/
│   ├── index.json                 Manifest written by /export-dashboard
│   └── calls_YYYY-MM-DD.csv       One file per processed day
├── calls/
│   ├── index.html                 Main dashboard
│   ├── js/
│   │   ├── app.js                 Main-thread controller, state, boot
│   │   ├── data-loader.js         Manifest + CSV fetch, dedupe, coerce
│   │   ├── filter-engine.js       Pure filter + KPI aggregation
│   │   ├── theme-explorer.js      Category → Subcategory → Qualifier Theme drill
│   │   ├── call-table.js          Paginated filtered table
│   │   ├── charts.js              Chart.js visualisations
│   │   └── call-intelligence.js   AI modal (currently a stub)
│   └── views/call_view.html       Single-call detail page (new tab)
├── PLAN.md                        Full implementation plan + open decisions
├── CLAUDE.md                      Notes for future Claude Code sessions
└── README.md                      This file
```

## Data contract

CSVs are produced by `/export-dashboard` in the `ziwo-call-analytics` repo. Schema + classification rules documented at:

```
~/Desktop/ziwo-call-analytics/transcript-analysis-methodology.md
```

Manifest format is in `PLAN.md` §"Open decisions" #1.

## Status

POC complete — see `CLAUDE.md` for what's intentionally stubbed. Deferred: real Gemini wiring, IndexedDB cache, 3 of the 5 planned charts, Firebase auth, hosting.

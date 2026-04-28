# Ziwo Calls Dashboard

Browser-based analytics dashboard for Revibe customer calls. Visualises category / subcategory / qualifier-theme patterns, friction, sentiment, and resolution.

Pure static site: HTML + Tailwind (CDN) + Chart.js + PapaParse. No build step, no backend.

## Live URL

https://andrea-revibe.github.io/ziwo-dashboard/

Data is fetched from a published Google Sheet at load time — no CSV files are committed to the repo.

## Local development

Only needed when working with the local CSV fallback (set `SHEETS_URL = null` in `calls/js/data-loader.js`):

```bash
bash serve.sh              # starts python -m http.server 8000 from this dir
```

Then open `http://localhost:8000/` (gateway) and click **Calls Analytics**.

## Layout

```
ziwo-dashboard/
├── index.html                     Gateway landing page
├── serve.sh                       Local static server helper (.gitignored)
├── css/revibe.png                 Logo
├── data/                          Local CSV backup (.gitignored)
│   ├── index.json                 Manifest written by /export-dashboard
│   └── calls_YYYY-MM-DD.csv       One file per processed day
├── calls/
│   ├── index.html                 Main dashboard
│   ├── js/
│   │   ├── app.js                 Main-thread controller, state, boot
│   │   ├── data-loader.js         Google Sheets fetch (primary) or local CSV fallback
│   │   ├── filter-engine.js       Pure filter + KPI aggregation
│   │   ├── theme-explorer.js      Top-level category tiles (click → category-modal)
│   │   ├── category-modal.js      Subcategory → Qualifier Theme → calls drill-down
│   │   ├── call-table.js          Paginated filtered table (desc by started_at) + call_id search
│   │   ├── charts.js              Chart.js visualisations
│   │   ├── ai-aggregator.js       Pure JS — overview payload + theme-level problem pool builder
│   │   ├── ai-clustering.js       Pure JS — free-form + taxonomy-first top-level pipelines, drill-down helpers, THEME_TAXONOMIES
│   │   ├── ai-settings.js         Gemini API key storage (localStorage) + key-entry UI
│   │   ├── ai-gemini.js           Gemini REST wrapper: overview + cluster + narrative + mechanism classify + exploratory sub-cluster
│   │   ├── ai-cache.js            LRU localStorage cache (v2: clusters + otherCluster + sparseClusters + subclusters)
│   │   ├── evidence-drawer.js     420px slide-over listing the calls behind a cluster / sub-cluster / coverage chip
│   │   └── call-intelligence.js   AI modal orchestrator (overview + taxonomy-first & free-form theme flows + drill-down)
│   └── views/call_view.html       Single-call detail page (new tab)
├── PLAN.md                        Remaining scope + open decisions
├── CLAUDE.md                      Notes for future Claude Code sessions
└── README.md                      This file
```

## Data flow

```
ziwo-call-analytics pipeline (manual run)
        │
        ├──► Google Sheets (append new rows)     ← primary, used by GitHub Pages deployment
        │
        └──► ~/Desktop/ziwo-dashboard/data/      ← local backup (.gitignored)
                │
                ▼
        calls/js/data-loader.js
            → fetches published Sheet CSV URL (or local CSVs if SHEETS_URL is null)
            → PapaParse → dedupe by call_id → coerce numeric fields
                │
                ▼
        filter-engine.js → KPIs + charts + table
```

## Data contract

CSVs are produced by `/export-dashboard` in the `ziwo-call-analytics` repo. Schema + classification rules documented at:

```
~/Desktop/ziwo-call-analytics/transcript-analysis-methodology.md
```

## Status

POC complete — see `CLAUDE.md` for what's intentionally stubbed and `PLAN.md` for remaining scope.

# Ziwo Calls Dashboard — Implementation Plan

> **Status (2026-04-15):** POC shipped. See `CLAUDE.md` for build map and intentional deviations. This document remains the reference for the full scope — sections below are a mix of *done*, *deferred*, and *future*.
>
> **Done:** scaffold, data loading, all 7 filters, 5 KPI cards, hierarchical theme explorer (Category → Subcategory → Qualifier Theme), paginated filtered table, single-call detail view, Calls-Over-Time + Category doughnut charts, AI modal stub (canned output), `serve.sh`.
>
> **Deferred:** Web Worker extraction, IndexedDB cache, 3 remaining charts (themes bar, friction-vs-subcategory stacked, queue misrouting polar), deep-analysis cards (superseded by the hierarchical explorer), real Gemini wiring, Firebase Auth, production hosting.

This document describes how to build a call-analytics dashboard that mirrors the design and behavior of the existing Revibe tickets/disputes dashboard (`~/Desktop/RevibeD-main/`). The dashboard consumes the CSV exports produced by the sibling `ziwo-call-analytics` pipeline.

## Scope

**In scope for POC:**

- A single `calls/` module matching the architecture of `tickets/`.
- Landing gateway that opens the module (so we can add more modules later without rework).
- Load **all available daily CSVs** at startup, merged into one in-memory dataset (~5,000 rows at full project scope of 10 days × ~500 calls).
- **Date Range filter** (start, end) as the primary time slicer — no manual file picking.
- KPIs, charts, filterable table, single-call detail view, AI-generated summary.

**Out of scope for POC (but noted below):**

- Firebase auth / domain restriction.
- Firestore sync for shared team data.
- Encrypted data-source URLs.
- Pagination on the filtered table beyond what's needed for ≤5,000 rows.
- Incremental/streaming ingest (dataset is small enough to reload on sync).

## Source architecture we're replicating

Confirmed by reading `RevibeD-main/tickets/` and the architecture guide:

| Concern        | Source pattern                                                                                                                                            | Our adoption                            |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Framework      | None — vanilla HTML + Tailwind CDN + Chart.js                                                                                                             | Same                                    |
| Data ingest    | `fetchData()` in `index.html` via PapaParse (CSV)                                                                                                         | Same, reading from `./data/calls_*.csv` |
| Filtering      | `js/data.worker.js` Web Worker; main thread posts `{database, filterParams}`, worker returns `{filteredData, kpiData, chartData, currentRecommendations}` | Same, but with call-specific filters    |
| Visualization  | Chart.js with 5 charts, destroyed + redrawn on filter change                                                                                              | Same                                    |
| Detail view    | New window opened via `window.open('views/xxx.html')` with data stashed in `localStorage`                                                                 | Same                                    |
| AI integration | Modal loaded lazily from `modals/`, direct client-side Gemini fetch with key in `localStorage`                                                            | Same pattern reused                     |
| Styling        | Tailwind dark theme, Montserrat font, glassmorphism cards (blur + rgba backgrounds), FontAwesome icons                                                    | Same — identical palette/typography     |
| Caching        | IndexedDB for per-region data cache                                                                                                                       | Same, keyed by CSV filename             |

**Decision:** tickets/ is the template (3168 lines, richest feature set). `disputes/list.html` is simpler but misses the AI/KPI/chart patterns we want. We inherit from tickets/ and strip what doesn't apply (CSAT stacked chart, 7-region dataset splits, sentiment-only KPIs).

## Proposed directory structure

```
ziwo-dashboard/
├── index.html                     # Gateway landing (1 module card for now)
├── css/
│   ├── style.css                  # Minimal global (Tailwind does most)
│   └── revibe.png                 # Logo copied from RevibeD-main/css/
├── data/
│   └── calls_YYYY-MM-DD.csv       # Produced by ziwo-call-analytics /export-dashboard
├── calls/
│   ├── index.html                 # Main module dashboard (the replica of tickets/index.html)
│   ├── js/
│   │   ├── data.worker.js         # Filtering + KPI aggregation
│   │   ├── call_intelligence.js   # Gemini wrappers for summaries
│   │   └── app.js                 # (Optional) extracted main-thread controller; keeps index.html shorter
│   ├── modals/
│   │   ├── settingsModal.html     # CSV file picker, Gemini API key input
│   │   ├── callIntelligenceModal.html  # AI-generated executive summary
│   │   └── themeDetailsModal.html      # Drill-down for a theme or subcategory (calls in that bucket)
│   └── views/
│       └── call_view.html         # Single-call detail page (opened in new window)
├── DASHBOARD_PLAN.md              # This file
└── README.md                      # Already exists as stub — will be expanded
```

The analytics repo writes CSVs directly into `data/`. No cross-project build step.

## Data flow

```
ziwo-call-analytics pipeline  (one run per day)
        │
        ▼
~/Desktop/ziwo-dashboard/data/
    ├── index.json                    ← manifest, rewritten on every export
    ├── calls_2026-04-10.csv
    ├── calls_2026-04-11.csv
    └── ... (one per processed day)
        │
        ▼
calls/index.html — fetchData()
    1. fetch ./data/index.json            (list of files + generated_at)
    2. fetch each listed CSV in parallel  (PapaParse)
    3. concat rows into one array
    4. dedupe by call_id (keep latest extracted_at)
    5. cache per-file in IndexedDB, keyed by filename + manifest.generated_at
        │
        ▼  user sets date range + other filters
        │
        ▼
data.worker.js (Web Worker)
   input:  { calls, filterParams }         ← calls = full merged dataset
   output: { filteredCalls, kpiData, chartData, recommendations }
        │
        ▼
main thread renders KPIs + 5 Chart.js canvases + filtered table
        │
        ▼  user clicks a call row
        │
        ▼
localStorage.setItem('current_call_view', call)
window.open('views/call_view.html')
```

**Refresh:** the "Sync All Data" button re-fetches `index.json`. If `generated_at` has advanced since last load, invalidate the IndexedDB cache and reload. Matches the tickets module's sync pattern.

**Missing / malformed files:** isolated to that file — log in the console, surface in a small banner, continue with the rest of the dataset.

## Column mapping (tickets → calls)

The tickets dashboard reads these fields; we map them to the calls CSV schema:

| Tickets field        | Calls equivalent                           | Notes                                                                              |
| -------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------- |
| `ticket_id`          | `call_id`                                  | Primary key                                                                        |
| `First message date` | `started_at`                               |                                                                                    |
| `last message date`  | — (derivable from `started_at + duration`) | Rarely needed in dashboard                                                         |
| `Primary Category`   | `category`                                 | Deterministic, from `mece.py`                                                      |
| `Intent`             | `intent_action`                            | Enum                                                                               |
| `Resolution`         | `resolution`                               | Yes/No                                                                             |
| `Sentiment`          | `sentiment`                                | 5-way enum                                                                         |
| `C-sat`              | —                                          | No CSAT in calls; use `friction_score` (0–2) as analog                             |
| `alhena_msgs`        | —                                          | Not applicable to voice; display `talk_time` instead                               |
| `Requested Agent`    | —                                          | Not applicable; `resolution=No` + `intent_action=Escalation` covers similar signal |
| `transcript`         | `transcript`                               | Same                                                                               |
| 6 issue categories   | `qualifier_theme` (grouped)                | See "Deep-analysis cards" below                                                    |

New fields that don't exist in tickets but matter for calls:

- `queue_intent`, `queue_matches_category` — for the misrouting view.
- `country`, `language` — finer-grained regional filtering.
- `duration`, `talk_time`, `ring_time` — duration bucketing.
- `subcategory` — one level below `category`.
- `agent_first_name`, `agent_last_name`, `agent_cc_login` — agent-level slicing (filter only; no per-agent QA).

## Filters (sidebar)

Replace the tickets sidebar 1:1 with call-appropriate filters:

| Filter                   | Values                                            | Default             |
| ------------------------ | ------------------------------------------------- | ------------------- |
| Date Range (start, end)  | any date between the manifest's min and max       | full manifest range |
| Country                  | All, UAE, KSA, ZA                                 | All                 |
| Language                 | All, EN, AR                                       | All                 |
| Queue                    | All, Want to Buy, Order Tracking, Warranty, Other | All                 |
| Category                 | All + the 6 MECE categories                       | All                 |
| Friction only (toggle)   | On shows `friction_score ≥ 1`                     | Off                 |
| Unresolved only (toggle) | On shows `resolution = No`                        | Off                 |

The "Apply Filters" button posts to the worker; nothing applies without a click (matching tickets behavior).

## KPI cards (5, top row)

Mirrors tickets' 5-KPI layout (`lg:grid-cols-5`):

1. **Total Calls** — count of filtered rows. (Purple border, matches Total Tickets.)
2. **Unresolved Rate** — % where `resolution = No`. (Red border, matches Escalation.)
3. **Sentiment Mix** — stacked progress bar of Positive (Satisfied) / Neutral+Inquisitive / Negative (Frustrated+Angry). (Green, matches Sentiment Overview.)
4. **Avg Talk Time** — mean `talk_time` in seconds. (Blue border, replaces Avg Bot Msgs.)
5. **High-Friction Share** — % with `friction_score = 2`. (Yellow border, replaces Avg CSAT.)

## Charts (Chart.js)

Five charts, matching tickets layout:

1. **Calls Over Time** (`#volumeChart`, line chart, 2/3 width) — x-axis: **date** (one point per day). Single granularity for POC; filtering to a single day still shows one data point. Hour-level bucketing is deferred as a follow-up.
2. **Category Distribution** (`#categoryChart`, doughnut, 1/3 width) — top 6 MECE categories.
3. **Top Themes** (`#themeChart`, horizontal bar) — `qualifier_theme` sorted by frequency, shows top 10 with % labels. Replaces "Top Intents."
4. **Friction vs. Subcategory** (`#frictionChart`, stacked bar) — x-axis: subcategory; stacks: friction 0 / 1 / 2. Replaces CSAT vs Sentiment Validation.
5. **Queue Misrouting** (`#misroutingChart`, polar area) — per named `queue_intent` (Want to Buy, Order Tracking, Warranty), show % `queue_matches_category = No`. **This is calls-specific and the most dashboard-original view.**

All charts destroyed + redrawn on filter change (pattern from tickets lines 1475–1479).

## Deep-analysis cards (6, middle section)

Mirrors the tickets' `xl:grid-cols-3` 6-card block. Grouped by the theme-group buckets already defined in `transcript-analysis-methodology.md`:

1. **Delivery & Logistics** — themes: Delivery Delays, Address Issues, Quality Check Wait, Status Inquiry, Shipping Provider Issue.
2. **Cashback & Promotions** — Missing Cashback, Promotions & Vouchers.
3. **Payment** — Installment Payments, Payment Failures, Cash on Delivery, Pricing Inquiry.
4. **Device Issues** — Battery & Charging, Screen Issues, SIM & Connectivity, Hardware Defects, Product Complaint.
5. **Warranty & Returns** — Claim Status, Coverage Inquiry, Return Process, Refund Processing.
6. **Cross-channel** — Chatbot Handoff, Website Couldn't Find Answer, App Problem. (Unique to calls; replaces the tickets "Pricing Issues" card.)

Each card shows: count, % of total filtered, avg friction in that bucket, "View Calls" button opening a drill-down modal (like the ticket-category modal).

## Detail view

Pattern from `tickets/views/ticket_view.html`: click a call row → `window.open('calls/views/call_view.html', '_blank')` with the selected row stashed in `localStorage.current_call_view`.

Layout of `call_view.html` — three panels:

- **Left: Classification** — `category / subcategory`, `intent_action | intent_object | intent_qualifier`, `qualifier_theme`, `sentiment`, `resolution`, `friction_score`.
- **Right: Metadata** — `call_id`, `started_at`, `duration`, `talk_time`, `ring_time`, `agent` (name + cc_login), `queue_name`, `country`, `language`, `queue_intent`, `queue_matches_category`.
- **Bottom: Summary + Transcript** — `call_summary` (2-sentence LLM summary) followed by the full `transcript` in a monospaced block with speaker labels (`Agent:` / `Customer:`) visually distinguished.

## AI integration — "Call Intelligence"

Adopt the ticket-intelligence pattern (`tickets/js/ticket_intelligence.js`) wholesale:

- **Modal**: `calls/modals/callIntelligenceModal.html`, lazy-loaded.
- **Script**: `calls/js/call_intelligence.js`.
- **Invocation**: client-side `fetch` to `generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`.
- **Key storage**: `localStorage.cx_gemini_key` (same key name as tickets, so the user only enters it once across modules).
- **Prompts**:
  1. **Executive Summary** — takes the currently filtered calls' summaries + intent triples, produces a 4-paragraph markdown report (themes, risk areas, recommendations).
  2. **Bucket Analyst** — given a theme or subcategory, summarize recurring customer issues in 3–4 sentences. Driven from the "View Calls" button on each deep-analysis card.
- **Output rendering**: simple `**bold**` → `<strong>` transform, newlines preserved. Saved reports go to IndexedDB (`REPORTS` store, same schema as tickets).

**Cost discipline:** the bucket analyst is triggered manually, not auto-run; the executive summary caches per filter-fingerprint so re-clicks don't re-bill.

## Authentication (out of scope, but specified for later)

The production auth in tickets (lines 688–715 of `tickets/index.html` + `js/firebase-service.js`) uses Firebase Auth with:

- **Sign-in**: Google popup (`signInWithPopup`) gated to `@revibe.me` email domains.
- **Session persistence**: Firebase's built-in `LocalStorage` persistence.
- **Firestore rules**: enforce domain restriction server-side (client-side check is UX only).
- **Gemini API key**: currently client-side in `localStorage`. For a multi-user production rollout, move to Firebase Cloud Config or a thin proxy service so the key never ships to the browser.

**POC gets**: a Settings modal with a plain text input for the key, saved to `localStorage`. Nothing auth-gated.

**To add auth later (checklist):**

1. Copy `tickets/js/firebase-service.js` → `calls/js/firebase-service.js`. Keep the same Firebase project (`revibe-a389c`) so auth state is shared across modules.
2. Add the Firebase SDK imports and `firebaseConfig` block to `calls/index.html` (pattern at tickets lines 688–715).
3. Add the auth status button + sign-in modal to the sidebar.
4. Wrap `fetchData()` in an auth guard that redirects to the gateway if unauthenticated.
5. Move Gemini API key out of `localStorage` into a protected Cloud Config or proxy endpoint.

## Implementation phases

**Phase 1 — Scaffold (≈2 hours).** Create directory structure, copy `css/revibe.png` and a pared-down `css/style.css` from RevibeD-main, build the gateway `index.html` with one "Calls Analytics" card, create `calls/index.html` with header + sidebar shell but no data wiring. Confirm the page loads under `python -m http.server 8000` at `http://localhost:8000/`.

**Phase 2 — Data loading (≈3 hours).** Fetch `./data/index.json`, then fetch each listed CSV in parallel with PapaParse. Concat into one array, dedupe by `call_id`. Cache each file's parsed rows in IndexedDB keyed by `filename + manifest.generated_at` (so a re-exported file invalidates its cache naturally). Add a "Sync All Data" button that re-fetches the manifest and reloads when `generated_at` has advanced. Show a small banner listing any files that failed to load. Dump merged-row count to the header on load.

**Phase 3 — Filter + worker loop (≈3 hours).** Write `calls/js/data.worker.js`. Input: `{calls, filterParams}`. Output: `{filteredCalls, kpiData, chartData}`. Implement the 7 filters (Date Range, Country, Language, Queue, Category, Friction-only, Unresolved-only). Wire the sidebar "Apply Filters" button to `postMessage`. Default the Date Range picker to `manifest.min_date` → `manifest.max_date` (full range) so the initial view shows everything. No charts yet — just render the filtered count into the main area.

**Phase 4 — KPIs + charts (≈3 hours).** Render the 5 KPI cards and 5 Chart.js canvases. Match the destroy-and-recreate pattern from tickets. Test that filter changes propagate correctly.

**Phase 5 — Filtered table + detail view (≈2 hours).** Below the charts, render a paginated table of filtered calls (columns: `started_at`, `queue_name`, `intent_action`, `qualifier_theme`, `sentiment`, `resolution`, `friction_score`). Click a row → `call_view.html` in a new tab. No sort for POC; pagination at 50 rows/page.

**Phase 6 — Deep-analysis cards + theme drilldown modal (≈2 hours).** 6 cards computed from `qualifier_theme` grouped per methodology.md. Clicking "View Calls" opens the existing tickets-style category modal, adapted to show the top N qualifier rows in that theme group.

**Phase 7 — AI integration (≈3 hours).** Build `call_intelligence.js` + its modal. Executive Summary + Bucket Analyst prompts. Settings modal for the Gemini API key. Save reports to IndexedDB.

**Phase 8 — Polish (≈1–2 hours).** Apply Tailwind palette + Montserrat + FontAwesome to match RevibeD-main exactly. Loading states. Empty-state messages. Error handling when CSV missing. Confirm it feels visually indistinguishable from `tickets/` other than labels.

**Total estimate: 18–22 hours of focused work.** First three phases get us a functional (if stark) dashboard; the rest is parity and polish.

## Open decisions

These are the decisions I need your input on before Phase 1 starts. Each affects how the scaffolding is built.

1. **Manifest format.** `data/index.json` is the contract between the analytics repo and the dashboard. Proposed shape:

   ```json
   {
     "generated_at": "2026-04-14T15:30:00Z",
     "min_date": "2026-04-01",
     "max_date": "2026-04-10",
     "files": [
       {
         "filename": "calls_2026-04-10.csv",
         "date": "2026-04-10",
         "row_count": 177,
         "size_kb": 1481
       }
     ]
   }
   ```

   The `/export-dashboard` slash command in the analytics repo needs a small addition: after writing the CSV, scan `~/Desktop/ziwo-dashboard/data/` for all `calls_*.csv`, regenerate the manifest. OK to add that behavior to the command spec?

2. **Local dev server.** Can I assume the user runs `python -m http.server 8000` from `ziwo-dashboard/` and opens `http://localhost:8000`? File:// URLs break Web Workers and `fetch()`, so this is required. Alternative: a tiny Node/Express script. Vanilla Python is fewer dependencies.

3. **Volume-chart bucketing.** _Resolved:_ day-level granularity only for POC. Auto-bucketing (hours when span is short) is deferred to a follow-up.

4. **Deep-analysis card selection.** Are the 6 groups above (Delivery, Cashback, Payment, Device, Warranty, Cross-channel) the right ones? The only swap vs methodology.md's Stage-2 groups is that I merged "Misc" into whichever group fits, and dropped "Purchase" and "Account & platform" as their own cards since they overlap with the main Category view.

5. **Detail view target.** `window.open` to a new tab (like tickets) vs a right-side drawer/modal inside the main page. New tab mirrors the source exactly; the drawer is a better UX for flipping through many calls quickly. Recommendation: **new tab** for Phase 1 fidelity, drawer as a follow-up improvement.

6. **Gemini key reuse.** The tickets module stores the API key as `localStorage.cx_gemini_key`. Reusing that key name means if someone has already entered it in tickets, calls picks it up automatically. Keep shared, or namespace as `calls_gemini_key`? Recommendation: **shared** — less user friction, consistent with the monorepo architecture intent.

7. **Per-agent filtering.** Nothing in the current methodology puts agents in scope, but the CSV has agent columns. Include an "Agent" filter in the sidebar (purely as a slicer, not a score), or omit to stay aligned with "agent QA is out of scope"? Recommendation: **omit from POC** — add later if requested.

## Questions (beyond the open decisions)

- Is the RevibeD-main repo source of truth or a snapshot? If it evolves, do we need a process to keep this module in sync, or is a one-time copy fine?
- Does Revibe already have a Firebase project we'd reuse, or is a new one required for the calls module when we add auth?
- Who else will use this dashboard? Just you, or a wider CX/ops team? The "just you" answer stays with `localStorage` keys; the wider-team answer pushes us toward earlier auth work.
- Is there an expected cadence for the data refresh? Daily, after each analytics run, manual? Informs whether we need a "Last updated" timestamp and sync button.

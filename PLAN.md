# Ziwo Calls Dashboard — Remaining Scope

> **Status (2026-04-23):** POC shipped and deployed to GitHub Pages. Data served from Google Sheets. Local CSV files kept as parallel backup.
>
> **Done:** scaffold, data loading (Sheets + local fallback), 6 filters (Object Bucket removed), 5 KPI cards (Total / Unresolved % / Avg Friction / Escalation % / Avg Talk Time as m/s), category tiles on the main page, two-pane category drill-down modal (Subcategory → Qualifier Theme → calls, sortable, 10/page), paginated filtered table (desc by started_at), single-call detail view, Calls-Over-Time + Category doughnut charts (rendered above the theme section), **two-level AI insights (overview + theme) with BYO Gemini key, grounded aggregates, and localStorage cache — theme flow is taxonomy-first for themes with a defined taxonomy (currently Refund Processing) with free-form fallback for others, plus on-demand drill-down and "Coverage" chips for unclassified / below-threshold buckets**, GitHub Pages deployment, Google Sheets data source.
>
> **Next:** automate Sheets append from analytics pipeline, 3 remaining charts, cleanup of local-only code paths, more theme taxonomies as they cross the 40-call threshold.

## Next steps (priority order)

### 1. Automate Google Sheets append

The analytics script at `~/Desktop/ziwo-call-analytics/` currently writes CSVs locally. Add a step that appends new rows to the published Google Sheet after each run.

Recommended approach: `gspread` (Python) with a Google Service Account. The Sheet is shared with the service account email. The pipeline runs manually on the dev machine.

### 2. Remaining charts (3 of 5)

- **Top Themes** (horizontal bar) — `qualifier_theme` sorted by frequency, top 10.
- **Friction vs. Subcategory** (stacked bar) — x-axis: subcategory; stacks: friction 0/1/2/3.
- **Queue Misrouting** (polar area) — per `queue_intent`, show % where `queue_matches_category = No`. This is calls-specific and the most dashboard-original view.

### 3. ~~Real Gemini wiring~~ ✅ Shipped (taxonomy-first + drill-down)

Two-level insights live in `calls/js/ai-*.js` (aggregator / clustering / settings / gemini / cache) + `evidence-drawer.js` + `call-intelligence.js` as the view orchestrator. Overview fires from the global AI button; theme fires from a button in `category-modal.js`'s right-pane header (visible only when a qualifier theme is selected).

**Overview** is one Gemini call over pre-computed KPI aggregates.

**Theme** branches on `getThemeTaxonomy(theme)`:

- **Taxonomy-first** (themes listed in `THEME_TAXONOMIES` in `ai-clustering.js` — currently just `Refund Processing`): one structured-output classification call over the full problem pool assigns each call to a fixed mechanism bucket (e.g. `processing_delay`, `amount_dispute`, `refund_method`, `third_party_provider`, `other`). Top-level Key Issues bullets ARE the taxonomy buckets. Buckets with n<5 render as "Below threshold" chips in the Coverage strip; `other` renders as an "Unclassified" chip. A second narrative call produces one bullet per non-other narrative bucket. **This flow is stable across runs — pre/post-project comparisons are meaningful because bucket identities don't drift.**
- **Free-form** (every other theme): original two-call pipeline unchanged — `clusterProblemPool` (structured JSON) with `validateClusters` enforcing ≥10 call_ids per cluster, hallucination/generic-label stripping, ≤8 cap → narrative with `[[CID:cl_N]]` markers.

**Drill-down** (both flows, any cluster ≥40 calls): a `▸ Drill deeper` button on each cluster card runs an on-demand Gemini call that breaks the cluster's calls into sub-buckets. Taxonomy-first mode always uses exploratory (free-form) sub-clustering since the taxonomy is already consumed at top level; results carry a "not stable across runs" warning banner. Sub-cluster results are cached into the parent entry so cache hits restore the drilled state without re-hitting Gemini.

**Grounding:** JS counts, the model narrates. Every number in the narrative prompt (n, resolution_mix, avg_friction, escalation_pct, country_split, top_intent, sample_summaries, top_partial_reasons) is pre-computed from raw data; the prompt forbids inventing numbers or quoting text not in the payload.

Markers are rewritten into inline "▸ N calls" buttons plus JS-computed stat chips and partial-reason chips. Cluster ids take two forms — `cl_N` (free-form) and `tax_<slug>` (taxonomy); the `renderKeyIssuesSection` regex accepts both. All evidence buttons open `evidence-drawer.js` (420px slide-over, severity-sorted, expand-in-place, "open full call view" preserved). Short-circuits: pool <10 or zero narrative clusters survive → insufficient-evidence view (no API call); narrative failure → raw cluster list with working evidence buttons (not cached). Results cached per filter signature in `ai_cache:v2` with `clusters`, `otherCluster`, `sparseClusters`, and `subclusters`.

**Deferred extensions** (build if requested):
- **Taxonomies for more themes** — add to `THEME_TAXONOMIES` in `ai-clustering.js` as a theme's problem pool stays consistently ≥40 calls and mechanism patterns become clear.
- **Cloudflare Worker proxy** — moves the key server-side, removes per-user entry, lets you add origin allowlist + rate limits. ~20 lines.
- **Pre-generation from the pipeline** — have `ziwo-call-analytics/` generate + push nightly reports into a JSON blob or a Sheet tab so the dashboard becomes read-only for AI output (no user-triggered cost).
- **Follow-up chat** — turn the modal into a chat surface instead of a one-shot report. ~10× the implementation complexity.
- **Per-call "explain this call"** — AI button on a single call row in `call_view.html` / category modal.
- **Richer narrative reasoning** — temporal profile, cross-cluster comparison, agent-behaviour signals. Partial-reason frequency distribution and mechanism-taxonomy root causes are now in place via the taxonomy-first pipeline + top_partial_reasons chips.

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
- **Deep-analysis cards** — 6 theme-group cards (Delivery, Cashback, Payment, Device, Warranty, Cross-channel). Drill-down modal pattern is now in place via `category-modal.js` and can be extended if these curated groupings are wanted in addition to the raw-category tiles.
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

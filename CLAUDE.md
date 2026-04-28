# Notes for future Claude sessions

Context to load before iterating on this dashboard. Read `README.md` for layout and `PLAN.md` for remaining scope.

## What this is

Static HTML/JS/Tailwind dashboard for Revibe customer-support call analytics. Mirrors the architecture of `~/Desktop/RevibeD-main/tickets/` (the reference implementation — richer than `disputes/`).

No framework, no build step, no backend.

## Deployment

- **Hosted on GitHub Pages** at `https://andrea-revibe.github.io/ziwo-dashboard/`.
- **Data served from Google Sheets** (published as CSV). The dashboard fetches from the Sheets URL at load time — no CSV files are committed to the repo.
- **Local backup**: The `data/` folder (CSVs + `index.json` manifest) is `.gitignore`d but kept locally as a parallel backup. The analytics pipeline writes here too.
- **Fallback to local CSVs**: Set `SHEETS_URL = null` in `calls/js/data-loader.js` to switch back to manifest-based local loading. Requires a local static server (`serve.sh`).

## Architecture

`calls/js/` is one module per concern. All modules register under `window.<ModuleName>` — no ES modules, no bundler. Load order is set by `<script>` tags in `calls/index.html`.

- `data-loader.js` — fetches manifest + CSVs, dedupes by `call_id`, coerces numeric fields. Returns `{ calls, manifest, errors }`.
- `filter-engine.js` — pure functions over in-memory calls. Contract: `run({ calls, filterParams }) → { filteredCalls, kpiData }`. **Deliberately structured to drop into a Web Worker later without call-site changes** — do not inline its logic into `app.js`.
- `theme-explorer.js` — the on-page entry surface. Renders **only category tiles** (top level) with share%, avg friction, unresolved %, escalation %. Clicking a tile hands off to `CategoryModal.open(name)`. Exports `metrics`, `groupByField`, `frictionTone`, `escalationTone`, `unresolvedTone`, `getLastFilteredCalls` for reuse.
- `category-modal.js` — the drill-down modal (opened from a category tile). Two-pane layout: left pane drills subcategory → qualifier theme with sort controls, right pane shows paginated call list (10/page, Show More) once a theme is selected. Row click → `CallTable.open(call_id)` (reuses the existing localStorage + new-tab pattern). State is module-local; modal DOM is ephemeral (created on open, removed on close — same pattern as `call-intelligence.js`).
- `call-table.js` — paginated filtered table, 50/page, sorted **descending by `started_at`** (newest first) on every render. First column is `call_id` (monospace, dimmed). Header hosts a **call_id search box** that substring-filters the already-filtered rows locally (case-insensitive, live on input, with a clear-X and an "N of M match" counter). Search state is module-local (`searchQuery`) and is cleared by `reset()` — which `app.js` calls whenever sidebar filters are re-applied, so each filter apply starts clean. Row click → `localStorage.current_call_view` + `window.open('views/call_view.html')`. The search is deliberately scoped to the table only — KPIs, charts, and the theme explorer don't react to it.
- `charts.js` — Chart.js wrappers. Destroys + recreates on every render (pattern from `RevibeD-main/tickets/`). Currently 2 of 5 planned charts. Rendered **above** the theme-explorer section.
- `ai-aggregator.js` — pure JS. Builds `buildOverviewPayload` (cross-category + cross-country), `buildProblemPool` (theme-level — keeps calls with resolution No/Partial or friction≥2, stratified-capped at 500, returns `skipReason='insufficient-evidence'` below 10). Exports `baseMetrics` (reused by the narrative payload + the insufficient-evidence view) and `filterSignature` (used by the cache).
- `ai-clustering.js` — pure JS. Owns two top-level pipelines and one drill-down pipeline:
  - **Free-form (un-themed themes):** `buildClusterPayload` packs the pool for the Gemini structured-output clustering call; `validateClusters` drops clusters <10 call_ids, strips hallucinated/duplicate ids, drops generic labels ("Other"/"Misc"), caps to ≤8, and recomputes stats from raw data. Cluster ids take the form `cl_N`.
  - **Taxonomy-first (themes listed in `THEME_TAXONOMIES`):** `buildTaxonomyClusterPayload` packs the whole pool for a single-shot mechanism-classification call; `validateTaxonomyClusters` returns `{ narrativeClusters, sparseClusters, otherCluster }` — narrative clusters have n ≥ `MIN_TAXONOMY_CLUSTER_CALLS` (5), sparse buckets are 1–4 calls (rendered as chips), `other` is unclassified calls. Cluster ids take the form `tax_<slug>` (e.g. `tax_processing_delay`) and are STABLE across runs — that's the whole point, so pre/post-project comparisons work.
  - **Drill-down (either pipeline, cluster n ≥ `DRILL_MIN_PARENT_CALLS`=40):** `buildMechanismPayload`/`validateTaxonomySubclusters` for stable taxonomy-drill, `buildExploratoryPayload`/`validateExploratorySubclusters` for free-form drill. The call-intelligence module decides which to use (see its entry).
  - `buildNarrativePayload` feeds any validated cluster list into the narrative prompt. `THEME_TAXONOMIES` is a plain JS const at the top of the file — add a new theme by adding an entry with `{ id, label, hint }` per bucket (and an `other` entry).
- `ai-settings.js` — Gemini API key storage (`localStorage.cx_gemini_key`, shared with the RevibeD-main tickets module) + key-entry view HTML. No network.
- `ai-gemini.js` — thin REST wrapper around `generativelanguage.googleapis.com`. Five prompts: overview (single-call), free-form cluster (structured JSON), theme narrative, mechanism classify (structured — handles both whole-pool taxonomy classification AND within-cluster taxonomy drill; parent-cluster context is conditional), exploratory sub-cluster (structured, free-form sub-patterns). `callGeminiStructured` retries once with a doubled token budget on `MAX_TOKENS` (JSON truncation = parse error). Model constant `GEMINI_MODEL = 'gemini-2.5-flash'`.
- `ai-cache.js` — localStorage LRU cache (max 20 entries) keyed by the aggregator's filter signature. Store key is `ai_cache:v2`. Entries carry `{ markdown, clusters, otherCluster, sparseClusters, subclusters, n_calls, filter_snapshot, generated_at }`. `setSubclusters(sig, clusterId, subs)` patches an existing entry in place when the user clicks Drill deeper, without touching `generated_at`. `AICache.formatAge()` produces the "Generated X ago" string.
- `evidence-drawer.js` — 420px slide-over (z-[60]/z-[61]) anchored to the right, opens on top of the AI modal when any `ai-evidence-btn` (cluster / sub-cluster / coverage chip) is clicked. Rows sorted by severity (No > Partial > friction=3 > friction=2 > others) then date desc. Click-expands a row in place; only one expanded at a time. "Open full call view ↗" preserves the existing localStorage + new-tab pattern. ESC and close button both tear down the keydown listener.
- `call-intelligence.js` — modal orchestrator. Overview path is one Gemini call. Theme path branches on `getThemeTaxonomy(theme)`:
  - **Taxonomy-first** (theme in `THEME_TAXONOMIES`): `poolCheck → classifyMechanisms (whole pool) → validateTaxonomyClusters → narrate narrative clusters → result`. Top-level bullets ARE the taxonomy buckets; `other` + sparse buckets render as a "Coverage" chip strip below the Context section. Drill-deeper inside a taxonomy bucket is **exploratory** (free-form) because the taxonomy is already consumed at the top level.
  - **Free-form** (theme not in `THEME_TAXONOMIES`): `poolCheck → clusterProblemPool → validateClusters → narrate → result`. Drill-deeper inside a free-form cluster can use the theme's taxonomy if one is ever added later; otherwise exploratory.
  - Both paths short-circuit to **insufficient-evidence** (pool <10 or zero narrative clusters survive validation) and to **narrative-failure fallback** (raw cluster list with working evidence buttons, not cached).
  - Narrative output contains `[[CID:<cluster_id>]]` markers at the start of each Key Issues bullet. `renderKeyIssuesSection` parses them with `/^\s*[-*]\s+\[\[CID:([A-Za-z0-9_\-]+)\]\]\s*(.+)$/` — the regex MUST accept both `cl_N` and `tax_*` id shapes (a prior version matched `cl_\d+` only and silently ate taxonomy-mode Key Issues sections). Unmatched bullets render as plain markdown under a warning chip so nothing disappears silently.
  - Each rendered cluster card carries: narrative sentence, `▸ N calls` evidence button, JS-computed stat chips (friction, % of pool, escalation %, resolution split), top partial-reason chips, and a `▸ Drill deeper` button when n ≥ 40. Sub-clusters render inline under their parent, with a yellow "not stable across runs" banner in exploratory mode.
  - Validated clusters + sub-clusters + `other` + sparse buckets are all stashed on `window.__aiLastClusters` keyed by their id so the drawer resolves `call_ids` uniformly. `close()` also closes the drawer and aborts the drill controller to avoid orphans.
  - Public API: `CallIntelligence.open(calls, { level, context, filterParams })`. Mounted on top of `CategoryModal` when fired from the theme-level button.
- `app.js` — boot, global `state`, filter wiring, orchestrates the render pipeline (`applyFiltersAndRender`). Exposes `readFilterParams` on `window.__callsApp` so the AI path can pass current filter state.

State lives in `app.js` under `state = { manifest, calls, filteredCalls, kpiData }`. Exposed on `window.__callsApp` for debugging.

## POC deviations from `PLAN.md` (on purpose)

- **No Web Worker.** With ~178 rows/day the overhead dwarfs any benefit. `filter-engine.js` matches the worker's input/output contract so extraction is trivial if the dataset grows.
- **No IndexedDB cache.** Reload is fast enough. The plan's `filename + generated_at` cache key is still the right approach when it lands.
- **Charts: 2 of 5 built.** Calls-over-time (line) + Category distribution (doughnut). Deferred: themes bar, friction-vs-subcategory stacked bar, queue misrouting polar.
- **AI wiring shipped — taxonomy-first at theme level (with free-form fallback).** Overview (global button) is one Gemini call over pre-computed KPI JSON. Theme (CategoryModal button) has two flows, chosen automatically by `getThemeTaxonomy(theme)`:
  - **Taxonomy-first** (themes with an entry in `THEME_TAXONOMIES` in `ai-clustering.js` — currently just `Refund Processing`): one classification call over the full problem pool → every call gets a fixed mechanism bucket (`processing_delay`, `amount_dispute`, `refund_method`, `third_party_provider`, `other`). Top-level Key Issues cards ARE the taxonomy buckets, labels verbatim from the taxonomy, stats recomputed from raw data. Buckets with <5 calls render as "Below threshold" chips in the Coverage strip; `other` renders as an "Unclassified" chip. Followed by the narrative call. This flow is **stable across runs** — that's the point, so pre/post-project comparisons are meaningful (the free-form flow drifted: "Delayed Refund Processing" one run, "Refund Delays" the next, with calls shifting between buckets).
  - **Free-form** (every other theme): unchanged from the original design. `clusterProblemPool` (structured JSON) → `validateClusters` enforces ≥10 call_ids per cluster, drops hallucinated/duplicate ids and generic labels, caps to ≤8 → narrative call with `[[CID:cl_N]]` markers.
  - **Drill-down** (both flows, any cluster ≥40 calls): a one-shot on-demand Gemini call that classifies the cluster's calls into sub-mechanisms. In taxonomy-first mode drill is always exploratory (free-form, with a yellow "not stable" banner) because the taxonomy is already consumed at the top level. In free-form mode it uses the theme's taxonomy if one exists, else exploratory. Sub-cluster results are cached into the parent entry's `subclusters` map so cache hits restore the drilled state.
  - **Grounding pattern (both flows):** JS counts, the model narrates. `buildNarrativePayload` passes every number (n, resolution_mix, avg_friction, escalation_pct, country_split, top_intent, sample_summaries, top_partial_reasons) pre-computed from raw data; the prompt forbids inventing numbers or quoting text not in `sample_summaries`/`partial_reason`.
  - BYO Gemini key in `localStorage.cx_gemini_key`; results cached per filter signature under `ai_cache:v2`. Insufficient-evidence and narrative-failure short-circuits described in the `call-intelligence.js` architecture entry.
  - Deferred: follow-up chat, per-call "explain this call", Cloudflare Worker proxy, scheduled pre-generation from the analytics pipeline, taxonomies for themes other than Refund Processing (define when a new theme's problem pool stays consistently ≥40 calls).
- **No auth, no Firebase.** Public GitHub Pages site. Auth deferred until team rollout is requested.

## Data

**Primary source**: Google Sheets, published as CSV at the URL in `data-loader.js`. New rows are appended to the sheet after each analytics run.

**Local backup**: `data/index.json` (manifest) + `data/calls_YYYY-MM-DD.csv` files, produced by `/export-dashboard` in `~/Desktop/ziwo-call-analytics/`. These are `.gitignore`d — they exist only on the dev machine.

**Schema + classification rules are canonically defined** at `~/Desktop/ziwo-call-analytics/transcript-analysis-methodology.md` — always check there for field meanings, enum values, and MECE category rules before inventing anything.

Key columns that drive the dashboard:
- `category` / `subcategory` / `qualifier_theme` — the three-level taxonomy. **The primary insight surface** — exposed via the category-modal drill-down.
- `friction_score` (0–3) — replaces CSAT. Resolution contributes (Partial = +1, No = +2) to the score. Two "high friction" thresholds live in the code and do NOT match on purpose: the **KPI / tile / AI priority-pool** cutoff is `>= 3` (the max, rare), while the **"High-friction only" sidebar checkbox** filters `>= 2` (includes the meaningful-friction bucket so the filter actually returns useful volume).
- `escalation_requested` ('0'/'1' as string) — drives the Escalation % KPI and the per-card escalation chip in the modal.
- `resolution` (Yes / Partial / No) — drives the Unresolved KPI (strictly `No`), a separate Partial % stat on tiles/modal, and the 3-way Resolution filter. Partial never counts as unresolved.
- `partial_reason` — free-text, non-empty only when `resolution === 'Partial'`. Shown in `call_view.html`, in the evidence drawer's expanded row, and included verbatim on `Partial` rows in the theme-level cluster payload (it's one of the strongest signals for cluster cohesion alongside `call_summary`).
- `sentiment` — 5-way: Satisfied, Neutral, Inquisitive, Frustrated, Angry.
- `order_number` — comma-separated list of one or more order IDs. Rendered as individual chips in `call_view.html` Metadata and in the category-modal call row.
- `queue_intent` + `queue_matches_category` — misrouting signal; present in the CSV but **not displayed** on the dashboard or in `call_view.html`. The queue-misrouting chart is the remaining calls-specific chart planned but not built yet.
- `intent_action` / `intent_object` / `intent_qualifier` — three-part intent triple.
- `call_summary` — per-call narrative text. **The primary signal for theme-level clustering** — passed (capped at 400 chars) for every call in the problem pool so Gemini can group by shared pain point. Also rendered full-length in the evidence drawer's expanded row.
- `country` — currently UAE / KSA / ZA. Drives the cross-country comparison section in the overview-level AI report, but **only when** the country filter is "All" **and** ≥2 countries are present in the filtered slice.

Tone thresholds (used by tile cards and modal cards):
- Avg friction (0–3 scale): green < 1.05, yellow < 1.95, red ≥ 1.95
- Unresolved %: green < 20%, yellow 20–50%, red > 50%
- Escalation %: green < 5%, yellow 5–10%, red > 10%
- Partial % has no calibrated tone threshold yet — rendered in neutral gray beside Unresolved.

## Gotchas (learned the hard way)

- **Gemini 2.5 Flash "thinking" eats `maxOutputTokens`.** By default 2.5 Flash enters thinking mode and thinking tokens count against the output budget — the user-visible answer gets truncated mid-sentence even when the token limit looks generous. `ai-gemini.js` sets `thinkingConfig: { thinkingBudget: 0 }` to disable it. If you ever swap models or bump token limits, keep this in mind. `finishReason === 'MAX_TOKENS'` is logged as a warning when it happens.
- **Gemini sometimes outputs `*` bullets despite being told to use `-`.** The markdown renderer in `call-intelligence.js` accepts both — don't tighten it back to `-` only.
- **Truncated/bad AI output sits in the localStorage cache** under the filter signature. After a fix, clicking the AI button shows the old cached report; use the Regenerate button or `AICache.clear()` in devtools to force a fresh call.
- **Cache key is `ai_cache:v2`.** v1 (markdown-only, sample-based theme reports) was abandoned when the cluster pipeline landed — don't migrate it. If the cached schema changes again, bump the version string; old entries are ignored silently.
- **`[[CID:<cluster_id>]]` markers in narrative output are load-bearing, and the regex must match BOTH id shapes.** The narrative prompt requires a `[[CID:<cluster_id>]]` marker at the start of every Key Issues bullet. Cluster ids are `cl_N` (free-form flow) or `tax_<slug>` (taxonomy flow, e.g. `tax_processing_delay`). The parser regex in `renderKeyIssuesSection` is `/^\s*[-*]\s+\[\[CID:([A-Za-z0-9_\-]+)\]\]\s*(.+)$/` — **never** tighten it back to `cl_\d+` only, that silently drops the ENTIRE Key Issues section in taxonomy mode. If a bullet can't be matched it now renders as plain markdown under a warning chip rather than disappearing.
- **Adding a taxonomy for a new theme:** edit `THEME_TAXONOMIES` in `ai-clustering.js`. Each entry is `{ id: 'snake_case', label: 'Display Name', hint: 'specific guidance for the classifier — examples of phrases and what distinguishes this bucket from the others' }`. Include an `other` entry last — the validator folds unclassified calls into it automatically when present. Once `THEME_TAXONOMIES[theme]` exists, the modal automatically switches that theme to the taxonomy-first flow on the next (re)generate.
- **Evidence drawer uses `window.__callsApp.state.calls`** (full dataset, not `filteredCalls`) to resolve cluster call_ids. This is deliberate — a filter change after the AI report is generated shouldn't orphan the drawer.
- **Coverage chips vs. narrative bullets:** in taxonomy mode, non-`other` buckets with 1–4 calls are deliberately kept out of the narrative (too thin to say anything useful) but rendered as "Below threshold" chips in the Coverage strip so shrinking buckets stay visible for pre/post comparison. If a bucket hits 0 it disappears — that's fine because the taxonomy itself provides the stable frame.

## Conventions

- **Tailwind classes only**, no bespoke CSS beyond `<style>` blocks in the two HTMLs (glassmorphism + background).
- Accent palette: `purple` (primary), `blue` (info), `green` (good), `yellow` (warning), `red` (bad).
- All user-rendered strings go through an `esc()` helper — never concatenate raw CSV values into innerHTML.
- Numeric fields in CSV rows come as **strings from PapaParse** unless `data-loader.js` coerces them (`duration`, `talk_time`, `ring_time`, `friction_score` are coerced; the rest stay strings).
- Call IDs are strings even though they look numeric — do not `Number()` them.

## Running

**Production**: https://andrea-revibe.github.io/ziwo-dashboard/

**Local dev** (only needed when using local CSV fallback):
```bash
bash serve.sh
```
Stops on Ctrl+C. Port env override: `PORT=9000 bash serve.sh`.

## Reference repos

- `~/Desktop/RevibeD-main/` — the tickets/disputes dashboard this one mirrors. `tickets/index.html` is the richer template.
- `~/Desktop/ziwo-call-analytics/` — the pipeline that produces the CSVs. Analysis methodology lives there.

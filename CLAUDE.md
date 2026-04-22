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
- `call-table.js` — paginated filtered table, 50/page, sorted **descending by `started_at`** (newest first) on every render. Row click → `localStorage.current_call_view` + `window.open('views/call_view.html')`.
- `charts.js` — Chart.js wrappers. Destroys + recreates on every render (pattern from `RevibeD-main/tickets/`). Currently 2 of 5 planned charts. Rendered **above** the theme-explorer section.
- `ai-aggregator.js` — pure JS. Builds `buildOverviewPayload` (cross-category + cross-country), `buildProblemPool` (theme-level — keeps calls with resolution No/Partial or friction≥2, stratified-capped at 500, returns `skipReason='insufficient-evidence'` below 10). Exports `baseMetrics` (reused by the narrative payload + the insufficient-evidence view) and `filterSignature` (used by the cache).
- `ai-clustering.js` — pure JS. Owns the theme-level fact-based pipeline: `buildClusterPayload` (packs pool for the Gemini structured-output call), `validateClusters` (drops clusters with <10 call_ids, strips hallucinated/duplicate ids, drops generic labels like "Other", caps to ≤8, recomputes stats from raw data), `buildNarrativePayload` (feeds validated clusters + JS-computed stats into the narrative prompt). The ≥10-call rule is enforced here, not in the prompt.
- `ai-settings.js` — Gemini API key storage (`localStorage.cx_gemini_key`, shared with the RevibeD-main tickets module) + key-entry view HTML. No network.
- `ai-gemini.js` — thin REST wrapper around `generativelanguage.googleapis.com`. Three prompts: overview (single-call), cluster (structured JSON output via `responseSchema`), theme narrative (cluster-driven, marker-based evidence tokens). `callGeminiStructured` retries once with a doubled token budget on `MAX_TOKENS` (JSON truncation = parse error). Model constant `GEMINI_MODEL = 'gemini-2.5-flash'`.
- `ai-cache.js` — localStorage LRU cache (max 20 entries) keyed by the aggregator's filter signature. Store key is `ai_cache:v2` — entries carry `clusters` alongside `markdown` so drawer evidence buttons work on cache hits. `AICache.formatAge()` produces the "Generated X ago" string.
- `evidence-drawer.js` — 420px slide-over (z-[60]/z-[61]) anchored to the right, opens on top of the AI modal when a "▸ N calls" button is clicked. Rows sorted by severity (No > Partial > friction=3 > friction=2 > others) then date desc. Click-expands a row in place; only one expanded at a time. "Open full call view ↗" preserves the existing localStorage + new-tab pattern. ESC and close button both tear down the keydown listener.
- `call-intelligence.js` — modal orchestrator. Overview path is one Gemini call. Theme path is a two-call state machine: `poolCheck → clustering → narrating → result`, with short-circuits to an **insufficient-evidence** view (pool <10 OR zero clusters survive validation) and a **narrative-failure fallback** (raw cluster list with working evidence buttons, not cached). Narrative output contains `[[CID:cl_N]]` markers; `renderNarrativeMarkdown` strips them and inserts evidence buttons via an `§§EV:cl_N§§` placeholder. Validated clusters are stashed on `window.__aiLastClusters` keyed by `cluster_id` so the drawer can resolve `call_ids`. `close()` also closes the drawer to avoid orphans. Public API: `CallIntelligence.open(calls, { level, context, filterParams })`. Mounted on top of `CategoryModal` when fired from the theme-level button.
- `app.js` — boot, global `state`, filter wiring, orchestrates the render pipeline (`applyFiltersAndRender`). Exposes `readFilterParams` on `window.__callsApp` so the AI path can pass current filter state.

State lives in `app.js` under `state = { manifest, calls, filteredCalls, kpiData }`. Exposed on `window.__callsApp` for debugging.

## POC deviations from `PLAN.md` (on purpose)

- **No Web Worker.** With ~178 rows/day the overhead dwarfs any benefit. `filter-engine.js` matches the worker's input/output contract so extraction is trivial if the dataset grows.
- **No IndexedDB cache.** Reload is fast enough. The plan's `filename + generated_at` cache key is still the right approach when it lands.
- **Charts: 2 of 5 built.** Calls-over-time (line) + Category distribution (doughnut). Deferred: themes bar, friction-vs-subcategory stacked bar, queue misrouting polar.
- **AI wiring shipped — fact-based at theme level.** Overview (global button) is one Gemini call over pre-computed KPI JSON. Theme (CategoryModal button) runs a two-call pipeline: (1) a structured-output **cluster** call over a problem pool (resolution No/Partial or friction≥2, stratified-capped at 500), (2) a **narrative** call that must produce exactly one Key Issues bullet per validated cluster, in order, with a `[[CID:cl_N]]` marker. `ai-clustering.validateClusters` enforces ≥10 call_ids per cluster, drops hallucinated/duplicate ids and generic labels ("Other"/"Misc"), caps to ≤8 clusters, and recomputes every stat from raw data so the model narrates numbers, never invents them. If the pool <10 or no cluster survives validation, the modal renders an **insufficient-evidence** view (KPI tiles + explanation, no API call). Each rendered bullet carries a "▸ N calls" button that opens the evidence drawer. BYO Gemini key in `localStorage.cx_gemini_key`; results cached per filter signature with clusters so cache hits keep evidence buttons working. Deferred: follow-up chat, per-call "explain this call", Cloudflare Worker proxy, scheduled pre-generation from the analytics pipeline, richer narrative reasoning (partial_reason frequency distribution, temporal profile, cross-cluster comparison, mechanism-taxonomy root causes).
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
- **`[[CID:cl_N]]` markers in narrative output are load-bearing.** The theme narrative prompt requires them at the start of every Key Issues bullet; `renderNarrativeMarkdown` rewrites each marker into an inline "▸ N calls" button. If the model skips a marker, that bullet won't get an evidence button — double-check the prompt hasn't drifted.
- **Evidence drawer uses `window.__callsApp.state.calls`** (full dataset, not `filteredCalls`) to resolve cluster call_ids. This is deliberate — a filter change after the AI report is generated shouldn't orphan the drawer.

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

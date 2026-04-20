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
- `theme-explorer.js` — the core feature. Three-level drill (category → subcategory → qualifier_theme). Holds its own `nav` + `sortBy` state; re-renders from `lastFilteredCalls` cache when user navigates without changing filters.
- `call-table.js` — paginated filtered table, 50/page. Row click → `localStorage.current_call_view` + `window.open('views/call_view.html')`.
- `charts.js` — Chart.js wrappers. Destroys + recreates on every render (pattern from `RevibeD-main/tickets/`). Currently 2 of 5 planned charts.
- `call-intelligence.js` — AI modal. Currently a stub that generates canned markdown from real filter state. Gemini wiring is deferred.
- `app.js` — boot, global `state`, filter wiring, orchestrates the render pipeline (`applyFiltersAndRender`).

State lives in `app.js` under `state = { manifest, calls, filteredCalls, kpiData }`. Exposed on `window.__callsApp` for debugging.

## POC deviations from `PLAN.md` (on purpose)

- **No Web Worker.** With ~178 rows/day the overhead dwarfs any benefit. `filter-engine.js` matches the worker's input/output contract so extraction is trivial if the dataset grows.
- **No IndexedDB cache.** Reload is fast enough. The plan's `filename + generated_at` cache key is still the right approach when it lands.
- **Charts: 2 of 5 built.** Calls-over-time (line) + Category distribution (doughnut). Deferred: themes bar, friction-vs-subcategory stacked bar, queue misrouting polar.
- **AI modal is a stub.** `buildStubSummary()` grounds canned text in real filter-state metrics (top themes, unresolved %, high-friction %) so the interaction surface is honest. Real Gemini wiring mirrors `RevibeD-main/tickets/js/ticket_intelligence.js` when we're ready.
- **No auth, no Firebase.** Public GitHub Pages site. Auth deferred until team rollout is requested.

## Data

**Primary source**: Google Sheets, published as CSV at the URL in `data-loader.js`. New rows are appended to the sheet after each analytics run.

**Local backup**: `data/index.json` (manifest) + `data/calls_YYYY-MM-DD.csv` files, produced by `/export-dashboard` in `~/Desktop/ziwo-call-analytics/`. These are `.gitignore`d — they exist only on the dev machine.

**Schema + classification rules are canonically defined** at `~/Desktop/ziwo-call-analytics/transcript-analysis-methodology.md` — always check there for field meanings, enum values, and MECE category rules before inventing anything.

Key columns that drive the dashboard:
- `category` / `subcategory` / `qualifier_theme` — the three-level taxonomy. **The primary insight surface.**
- `friction_score` (0–2) — replaces CSAT; 2 = high friction.
- `resolution` (Yes / No) — drives Unresolved KPI + filter.
- `sentiment` — 5-way: Satisfied, Neutral, Inquisitive, Frustrated, Angry.
- `queue_intent` + `queue_matches_category` — misrouting signal; the one calls-specific chart planned but not built yet.
- `intent_action` / `intent_object` / `intent_qualifier` — three-part intent triple.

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

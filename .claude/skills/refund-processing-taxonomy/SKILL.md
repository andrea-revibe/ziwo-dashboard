---
name: refund-processing-taxonomy
description: Classify every Refund Processing problem-pool call into the dashboard's fixed taxonomy (Processing Delay / Amount Dispute / Refund Method / Third-Party Provider / Other) and export call_id + intent_qualifier + order_number + call_summary to XLSX, one sheet per bucket. Use when the user wants the full list of call_ids behind each taxonomy bucket — for deep-dive review, pre/post comparison, or feeding a downstream analysis. Mirrors the live AI-insights classification (same Gemini prompt, same pool filter), so results line up with what the dashboard shows.
---

# Refund-processing-taxonomy skill

Runs the **exact same classification** the dashboard's AI Insights modal runs when you open Refund Processing in taxonomy-first mode, but writes every call with its assigned bucket to an XLSX instead of rendering a narrative. Result: the user gets the full cohort of call_ids per bucket (not just the 3 sample_summaries the UI shows), plus `intent_qualifier`, `order_number`, and `call_summary` for each.

## When to use

Trigger when the user says anything like:
- "give me all the call_ids in Processing Delay / Amount Dispute / Refund Method / Third-Party Provider"
- "export the Refund Processing taxonomy"
- "classify the Refund Processing calls and send me the list"
- "which calls ended up in the X bucket in the AI insights?"
- "I need the full cohort behind each refund-processing bucket for a deeper review"

Don't trigger for:
- **General refund-processing analysis** not tied to the taxonomy buckets — use `exec-summary` or a plain CSV grep.
- **Store-credit → original-payment-method conversion** — that's `refund-method-conversion` (a different cohort, lexical filters, not taxonomy-based).
- **Any theme other than Refund Processing.** No other theme has a taxonomy yet (see `CLAUDE.md` → "Adding a taxonomy for a new theme"). If the user asks for Order Tracking / Wallet / etc., say so explicitly rather than running this and silently producing nothing useful.

## How to invoke

Run `classify.py` from this skill directory:

```bash
GEMINI_API_KEY=... python3 .claude/skills/refund-processing-taxonomy/classify.py \
    [--start YYYY-MM-DD] [--end YYYY-MM-DD] [--all-calls] [--out PATH]
```

The Gemini API key is required — it's the same key the dashboard uses in `localStorage.cx_gemini_key`. The user has it; if Claude doesn't have it available, ask the user to export `GEMINI_API_KEY` in their shell before running.

### Arguments

- `--start YYYY-MM-DD` / `--end YYYY-MM-DD` — date range (inclusive). Defaults to earliest / latest CSV in `data/`.
- `--data-dir PATH` — defaults to `~/Desktop/ziwo-dashboard/data`. Override only if the repo moves.
- `--out-dir PATH` — defaults to `~/Desktop`.
- `--out PATH` — full output path; overrides `--out-dir`.
- `--all-calls` — classify every Refund Processing call, not just the problem pool. **Default off** — matches the live AI flow (which only sees pool calls: resolution No/Partial OR friction_score ≥ 2). Turn on only when the user explicitly wants to see how resolved/low-friction refund-processing calls distribute across the taxonomy.

### Default output

`~/Desktop/ziwo-refund-processing-taxonomy-<start>-to-<end>.xlsx` — one workbook with six sheets:

1. `All narrative buckets` — every call in one of the four narrative buckets, combined
2. `Processing Delay`
3. `Amount Dispute`
4. `Refund Method`
5. `Third-Party Provider`
6. `Other (for reference)` — unclassified / genuinely-doesn't-fit calls, only written if non-empty

Every sheet has the same columns: `call_id`, `bucket`, `intent_qualifier`, `order_number`, `call_summary`. Call summary wraps; widths are pre-set.

## Steps for Claude when invoked

1. **Confirm the date range and scope.** Default is "all dates in `data/`, problem pool only" — which matches the dashboard's AI Insights view. If the user has a specific window (e.g., pre/post a ship date), ask which. If they say "all calls" verbatim, flip `--all-calls` on.
2. **Verify CSVs exist** for that range in `data/` (gitignored; dev-machine only).
3. **Check `GEMINI_API_KEY` is exported.** If not, tell the user to run `export GEMINI_API_KEY=...` first (same key the dashboard uses in `localStorage.cx_gemini_key`).
4. **Run the script.** It batches in groups of 200 and prints a structured block to stdout:
   - `OUTPUT_FILE:` — path to the xlsx
   - `PERIOD:` — actual date range covered
   - `SCOPE:` — "problem pool" vs "all Refund Processing calls"
   - `TOTAL_CLASSIFIED:` — total calls written
   - `COUNT_<BUCKET_ID>:` — count per taxonomy bucket
5. **Relay to the user:**
   - Output file path
   - Period / scope
   - Per-bucket counts (use the labels, not the ids — "Processing Delay: N", not "COUNT_PROCESSING_DELAY: N")
   - Flag the `Other` count as a coverage check. If it's a large share (>15% of pool) mention that the taxonomy isn't cleanly covering this period — worth eyeballing the Other sheet before drawing conclusions.
6. **Do NOT rerun** to reconcile small diffs across runs — Gemini classifications aren't perfectly deterministic even at temp 0.2. Borderline calls (1–2% of the pool) may shuffle between buckets run-to-run. This is known; noted in CLAUDE.md.

## What's locked (do not change casually)

- **TAXONOMY list** — verbatim copy of `THEME_TAXONOMIES['Refund Processing']` from `calls/js/ai-clustering.js`. If the source taxonomy changes, update both — the whole point is apples-to-apples with the dashboard.
- **MECHANISM_CLASSIFY_PROMPT / MECHANISM_CLASSIFY_SCHEMA** — copied from `calls/js/ai-gemini.js`. Same prompt text, same JSON schema, same generation config (temp 0.2, `thinkingBudget: 0`, structured output).
- **Problem pool filter** — resolution No/Partial OR friction_score ≥ 2 (`buildProblemPool` in `ai-aggregator.js`). The `--all-calls` flag escapes this only when the user explicitly asks.
- **`Other` fallback** — any call not assigned by Gemini folds into `other`. Matches `validateTaxonomyClusters`.

If the dashboard's taxonomy or classification prompt changes, update `classify.py` in lockstep. Otherwise the xlsx will diverge from what users see in the AI Insights modal.

## Assumptions & gotchas

- **Data shape** is the canonical ziwo-dashboard CSV schema (see `CLAUDE.md` → "Data"). Columns used: `call_id`, `qualifier_theme`, `resolution`, `partial_reason`, `friction_score`, `intent_qualifier`, `order_number`, `call_summary`. Dedupe by `call_id` mirrors `data-loader.js`.
- **Gemini non-determinism:** temp 0.2 with structured output still shuffles ~1–2% of borderline calls across runs. For pre/post-project comparison, treat bucket sizes as accurate to ±5 calls, not ±0.
- **`Other` is not the same thing as "sparse" in the UI.** The dashboard's AI Insights modal renders buckets <5 calls as "Below threshold" coverage chips and `other` as a separate "Unclassified" chip. In this export, sparse buckets just become small sheets (4 calls → 4-row sheet). `Other` is always its own sheet.
- **No Google Sheets fetch.** This reads local `data/*.csv`. If the live sheet is ahead of the local backup, the user needs to re-run the pipeline first (`/export-dashboard` in `~/Desktop/ziwo-call-analytics/`). Locally-backed data is always the same as the Sheet after the pipeline runs; a mismatch means the backup is stale.
- **Cost / rate limits:** one classification call per ~200 calls. A typical 340-call pool = 2 calls. Gemini 2.5 Flash is cheap at this scale (sub-cent); no need to throttle.
- **The script prints progress to stderr**, structured KPIs to stdout — so piping stdout into another tool works cleanly.

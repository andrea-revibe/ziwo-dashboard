---
name: exec-summary
description: Generate an executive-summary Excel report of the top-2 categories, top-2 subcategories within each, and top-2 themes within each subcategory from ziwo-dashboard call CSVs. Use when the user asks for an exec summary, senior-management report, or "run the numbers" for a 10-day period, with KPIs (volume, % of total, avg friction, unresolved %, escalation %) and country split (UAE/KSA/ZA).
---

# Exec summary skill

Produces a formatted `.xlsx` the user can drop into Google Sheets or Google Docs for a senior-management executive summary.

The report has one table per top-2 category. Each table shows that category, its top-2 subcategories, and the top-2 themes (`qualifier_theme`) within each subcategory. Columns: Calls, % of Total, Avg Friction, Unresolved %, Escalation %, Country split (UAE / KSA / ZA). Rounding: country percentages are rounded to integers and may not sum to exactly 100%; a small fraction of calls have blank country.

## When to use

Trigger when the user says anything like:
- "generate an exec summary"
- "run the numbers for [date range]"
- "make the tables for senior management"
- "build the top-2/top-2/top-2 report"

Don't trigger for ad-hoc stat questions ("how many refund calls last week?") — this skill is specifically for the structured Excel deliverable.

## How to invoke

Run `generate.py` from this skill directory:

```bash
python3 .claude/skills/exec-summary/generate.py --start YYYY-MM-DD --end YYYY-MM-DD
```

### Arguments

- `--start YYYY-MM-DD` — first date to include (inclusive). If omitted, uses the earliest CSV in `data/`.
- `--end YYYY-MM-DD` — last date to include (inclusive). If omitted, uses the latest CSV in `data/`.
- `--data-dir PATH` — defaults to `~/Desktop/ziwo-dashboard/data`. Override only if the repo moves.
- `--out-dir PATH` — defaults to `~/Desktop`.
- `--out PATH` — full output path. Overrides `--out-dir` if given.
- `--min-theme-calls N` — default 10. If the #2 theme under a subcategory has fewer than N calls, it's dropped and the subcategory shows a single theme row marked with `*`. Matches the AI-pipeline insufficient-evidence threshold from `CLAUDE.md`.

### Default filename

`ziwo-exec-summary-<start>-to-<end>.xlsx` on the Desktop.

## Steps for Claude

1. **Confirm the date range** with the user if it isn't already clear from context. The intended use is a ~10-day period. If the user has just said "run the numbers" without dates, ask which period — don't guess.
2. **Verify the CSVs exist** for that range in `data/` (the `data/` folder is gitignored — it's only on the user's dev machine). Run `ls data/calls_*.csv | head` or check `data/index.json` if unsure.
3. **Run the script** with `--start` and `--end`. Do not pipe or wrap — the script prints a summary block to stdout that you'll relay.
4. **Relay to the user**:
   - The output file path (prefix line `OUTPUT_FILE:`)
   - The actual period used (`PERIOD:`) — confirms it matches intent
   - Total calls (`TOTAL_CALLS:`)
   - Which categories made the top-2 (`CATEGORIES_IN_REPORT:`)
   - Any dropped-theme notes (`NOTES:`) — these are thin-bucket cases the user should know about
   - The suggested headline stat (`SUGGESTED_HEADLINE:`) — useful as the lede for the prose summary the user writes around the tables
5. **Remind the user** how to get it into Google Docs: import the `.xlsx` into Google Sheets via `File → Import → Upload`, then copy the range and paste into Docs as a native table. (Pasting markdown pipe tables into Sheets/Docs doesn't format cleanly — this is why the skill produces a real xlsx.)

## Assumptions & gotchas

- **Data shape** is the canonical ziwo-dashboard CSV schema (see `CLAUDE.md` → "Data" section). Columns used: `call_id`, `category`, `subcategory`, `qualifier_theme`, `friction_score`, `resolution`, `escalation_requested`, `country`. The script dedupes by `call_id` the same way `data-loader.js` does.
- **Top-2 is dynamic per period.** If a new category cracks the top 2 in a later period, it'll appear in the report; the prior top 2 is not locked. For pre/post-project comparison you'll want a separate (forthcoming) comparison skill that locks the hierarchy.
- **Unresolved %** = `resolution == 'No'` strictly. Partial does not count as unresolved (per `CLAUDE.md`).
- **Single-theme subcategories** happen (e.g., Order Tracking in the 2026-04-09 → 2026-04-22 period, where the #2 theme had only 7 calls). The script auto-drops below `--min-theme-calls` and flags with `*`. If the user wants strict top-2 including thin buckets, pass `--min-theme-calls 1`.
- **Country column** is a single text cell (`"20 / 46 / 34"`) on purpose — splitting into three numeric columns widens the table without adding insight for execs.
- **Honorable mentions (#3 subcategory / theme) are not included.** If the user asks for them, note it as an enhancement for the comparison skill rather than extending this one.

---
name: refund-method-conversion
description: Analyze the cohort of calls where customers ask Revibe to switch a refund from Revibe wallet / store credit back to their original payment method (bank, card, Tabby, Tamara, PayJustNow). Use for measuring the pre/post impact of shipping a self-service "switch credit to original payment method" button, or any time the user asks to "rerun the refund conversion analysis" / "measure the switch-credit button impact" / "analyze store-credit-to-original-method conversion requests".
---

# Refund-method-conversion skill

Reproduces the analysis we ran on the 2026-04-09 → 2026-04-22 baseline, on any later date range, with the **same locked regex patterns** so pre/post numbers are directly comparable.

## When to use

Trigger when the user says anything like:
- "rerun the refund conversion analysis"
- "analyze the store-credit → original-payment-method calls"
- "measure the switch-credit button impact"
- "how many calls about converting refund from store credit this period?"

Don't trigger for general refund-delay analysis, for the top-2 exec summary, or for unrelated ad-hoc refund questions.

## How to invoke

Run `analyze.py` from this skill directory:

```bash
python3 .claude/skills/refund-method-conversion/analyze.py --start YYYY-MM-DD --end YYYY-MM-DD
```

### Arguments

- `--start YYYY-MM-DD` / `--end YYYY-MM-DD` — date range (inclusive). Defaults to earliest/latest CSV in `data/`.
- `--data-dir PATH` — defaults to `~/Desktop/ziwo-dashboard/data`.
- `--out-dir PATH` — defaults to `~/Desktop`.
- `--out PATH` — full output path; overrides `--out-dir`.
- `--fast` — skip the transcript sweep. Faster, but on the 2026-04-09 → 2026-04-22 baseline this missed ~20% of cases (5 of 26). Recommend **off** (default) for pre/post comparison runs so counts are apples-to-apples; `--fast` is fine for quick exploratory checks.

### Default output

- **XLSX**: `~/Desktop/ziwo-refund-method-conversion-<start>-to-<end>.xlsx` — single sheet with KPI comparison, country skew, payment-method context, agent-behavior counts, full case list, and caveats.
- **Markdown report to stdout**: the same conversational format you saw on the baseline run — cohort size, KPI vs. baseline table, country skew table, payment-method table, agent-behavior summary, worst-case highlights, caveats.

## Steps for Claude when invoked

1. **Confirm the date range.** The typical use is a 10-day post-implementation window; ask the user if the range isn't already clear from context. Don't guess.
2. **Verify CSVs exist** for that range in `data/` (gitignored; dev-machine only).
3. **Run the script.** It prints a full markdown report to stdout AND writes the xlsx.
4. **Display the markdown report verbatim to the user.** The stdout IS the user-facing analysis — don't summarize it away. Then mention the xlsx path at the end (already included in the script's trailer).
5. **If the cohort is 0**, the script produces a short "0 matching calls" report. Relay it directly — a zero cohort post-implementation is the intended outcome, not an error.

## What's locked (do not change casually)

- **INCLUDE/EXCLUDE regex** in `analyze.py` — the exact set used for the 2026-04-09 → 2026-04-22 baseline. Changing these breaks pre/post comparability. If a post-implementation period introduces new language (e.g., customers saying "I used the switch button"), **don't modify the include patterns** — the goal is to count complaints, not button mentions. If the post wording genuinely changes the customer complaint pattern, that's worth a separate conversation before bumping a version marker in this file.
- **Transcript sweep patterns** — same reasoning.
- **Agent-behavior patterns** (apology / confirms-error) — same reasoning.

## Expected output structure

Mirrors the 2026-04-09 → 2026-04-22 baseline analysis:

1. **Cohort headline** — "N calls; X% of all calls; Y% of Refund Processing"
2. **KPI comparison table** — 3 rows (cohort / All Refund Processing / All calls), 7 columns (n, friction, resolved, partial, unresolved, escalation, frust+angry)
3. **Country skew** — UAE / KSA / ZA with n, share of cohort, share of all calls, friction, resolved, frust+angry
4. **Payment-method context** — Tabby / Tamara / PayJustNow / loan company / any BNPL / bank+card / wallet-as-destination
5. **Agent behavior** — X of N apologize, Y of N explicitly confirm the error, 0 defend store credit
6. **Worst cases** — any call with friction=3 OR resolution=No (top 5)
7. **Caveats** — inbound-complaint-rate denominator, small-n BNPL share, AI-paraphrased framing language

## Baseline for comparison (as of 2026-04-09 → 2026-04-22)

So the user (and future Claude) can sanity-check a re-run:
- Cohort: **26 calls** (0.89% of 2,930 total; 5.8% of 449 Refund Processing)
- Avg friction: **1.73** (RP 1.47; all 1.22)
- Resolved on call: **15%** (RP 24%; all 35%)
- Frust+Angry sentiment: **85%** (RP 69%; all 50%)
- Country mix: KSA 54%, UAE 31%, ZA 15% (UAE over-indexes strongest at 1.5× baseline volume share)
- Any-BNPL share: **27%** of cohort
- Agent behavior: 22 apologize / 6 explicitly confirm error / 0 defend store credit

A post-implementation run should show meaningful drops in cohort size and severity if the self-service button works as intended.

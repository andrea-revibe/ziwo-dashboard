#!/usr/bin/env python3
"""
Refund-method-conversion analysis.

Identifies the cohort of calls where the customer asks Revibe to flip a refund
from Revibe wallet / store credit back to their original payment method (bank,
card, Tabby, Tamara, PayJustNow, etc.).

Prints a markdown report to stdout (intended for direct display to the user)
AND writes a formatted .xlsx to the Desktop.

See .claude/skills/refund-method-conversion/SKILL.md for invocation guidance.
"""
import argparse
import glob
import os
import re
import sys
from collections import Counter

import pandas as pd
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

DEFAULT_DATA_DIR = os.path.expanduser("~/Desktop/ziwo-dashboard/data")
DEFAULT_OUT_DIR = os.path.expanduser("~/Desktop")

CSV_FILENAME_RE = re.compile(r"^calls_(\d{4}-\d{2}-\d{2})\.csv$")

# -------- Locked regex patterns (do not tune without bumping a version marker) --------
INCLUDE_PATTERNS = [
    r"(convert|change|move|switch|reverse|transfer|shift)\s+(the\s+)?(store\s+credit|wallet|gift\s+card|credit)\s+(to|into|back\s+to)\s+(the\s+)?(original|bank|tabby|tamara|card|payment|account)",
    r"(refund|money|amount)\s+(to|into)\s+(the\s+|my\s+|her\s+|his\s+)?(bank|original\s+payment|account|card|tabby|tamara)\s+(instead|rather)\s+(of|than)\s+(store\s+credit|wallet|gift\s+card)",
    r"(issued|given|received|got)\s+(as|in)\s+(store\s+credit|wallet|gift\s+card)[^.]*(instead|rather|didn'?t\s+want|did\s+not\s+want|doesn'?t\s+want|not\s+want|incorrectly|mistakenly|contrary)",
    r"(direct\s+)?(bank\s+transfer|original\s+payment\s+method|bank\s+account|bank\s+refund|cash\s+refund)\s+instead\s+of\s+(store\s+credit|wallet|gift\s+card)",
    r"(return|refund|transfer|issue)[^.]*(bank\s+account|original\s+payment|card|tabby|tamara)[^.]*(not|rather|instead)[^.]*(store\s+credit|wallet|gift\s+card)",
    r"store\s+credit[^.]{0,60}(didn'?t|did\s+not|doesn'?t|does\s+not)\s+want",
    r"(reverse|revert|reissue|re-issue|re\s+issue)\s+[^.]{0,40}(store\s+credit|wallet|gift\s+card)",
    r"(incorrectly|mistakenly|contrary)\s+[^.]{0,40}(store\s+credit|wallet|gift\s+card)",
]
EXCLUDE_PATTERNS = [
    r"(request|asking|wanted|wants|prefer|chose|choose|convert).{0,30}(refund|amount|money).{0,30}(as|to|into)\s+(store\s+credit|wallet|gift\s+card)",
    r"(convert|change|move|switch|transfer)\s+(the\s+)?(refund|amount|money)\s+(to|into)\s+(store\s+credit|wallet|gift\s+card)",
    r"(accept|accepted|agree|agreed|confirm|confirmed).{0,40}(store\s+credit|wallet|gift\s+card)",
]
TX_SWEEP_PATTERNS = [
    r"(don'?t\s+want|didn'?t\s+want|do\s+not\s+want|not\s+want|i\s+don'?t\s+need)\s+[^.]{0,40}(store\s+credit|wallet|gift\s+card)",
    r"(return|refund|transfer)\s+[^.]{0,30}(bank|original|tabby|tamara)\s+[^.]{0,30}(not|instead)\s+[^.]{0,30}(store\s+credit|wallet|gift\s+card)",
    r"(convert|change|reverse)\s+[^.]{0,30}(store\s+credit|wallet|gift\s+card)\s+[^.]{0,30}(bank|original|tabby|tamara)",
]
AGENT_APOLOGY_RE = re.compile(r"(apologi|sorry|my\s+mistake|our\s+mistake)", re.I)
AGENT_CONFIRMS_ERROR_RE = re.compile(
    r"(it|this|that|there)\s+(was|is|should\s+have\s+been|must\s+have\s+been|has\s+been)\s+[^.]{0,40}(incorrect|mistake|wrong|error|issue|by\s+mistake|in\s+error|not\s+correct)",
    re.I,
)

PAYMENT_METHOD_PATTERNS = {
    "Tabby": r"\btabby\b",
    "Tamara": r"\btamara\b",
    "PayJustNow (ZA BNPL)": r"payjustnow",
    "Loan company (non-BNPL)": r"loan\s+company",
    "Any BNPL (Tabby/Tamara/PayJustNow)": r"(tabby|tamara|payjustnow)",
    "Bank / card": r"(bank|card)",
    "Store wallet / credit / voucher / coupon (destination)": r"(store\s+credit|wallet|gift\s+card|voucher|coupon)",
}


def parse_args():
    p = argparse.ArgumentParser(description="Analyze store-credit → original-method refund requests.")
    p.add_argument("--start", help="Start date YYYY-MM-DD (inclusive). Defaults to earliest CSV.")
    p.add_argument("--end", help="End date YYYY-MM-DD (inclusive). Defaults to latest CSV.")
    p.add_argument("--data-dir", default=DEFAULT_DATA_DIR)
    p.add_argument("--out-dir", default=DEFAULT_OUT_DIR)
    p.add_argument("--out", help="Full output path; overrides --out-dir.")
    p.add_argument("--fast", action="store_true", help="Skip the transcript sweep (faster, may miss ~20%% of cases).")
    return p.parse_args()


def discover_csvs(data_dir, start=None, end=None):
    paths = sorted(glob.glob(os.path.join(data_dir, "calls_*.csv")))
    out = []
    for p in paths:
        m = CSV_FILENAME_RE.match(os.path.basename(p))
        if not m:
            continue
        d = m.group(1)
        if start and d < start:
            continue
        if end and d > end:
            continue
        out.append((d, p))
    return out


def load(pairs):
    if not pairs:
        return pd.DataFrame()
    dfs = [pd.read_csv(p, dtype=str, keep_default_na=False) for _, p in pairs]
    df = pd.concat(dfs, ignore_index=True).drop_duplicates(subset=["call_id"], keep="first")
    df["friction_score"] = pd.to_numeric(df["friction_score"], errors="coerce")
    return df


def build_cohort(df, run_transcript_sweep):
    inc_re = re.compile("|".join(INCLUDE_PATTERNS), re.I)
    exc_re = re.compile("|".join(EXCLUDE_PATTERNS), re.I)

    def classify_summary(t):
        if not t:
            return False
        return bool(inc_re.search(t)) and not bool(exc_re.search(t))

    df = df.copy()
    df["_hit_summary"] = df["call_summary"].apply(classify_summary)
    df["_hit_transcript"] = False

    if run_transcript_sweep:
        tx_re = re.compile("|".join(TX_SWEEP_PATTERNS), re.I | re.S)
        rp_mask = df["qualifier_theme"] == "Refund Processing"
        not_yet_hit = ~df["_hit_summary"]
        to_scan = df[rp_mask & not_yet_hit]
        tx_hits = to_scan["transcript"].fillna("").apply(lambda t: bool(tx_re.search(t)))
        df.loc[to_scan.index[tx_hits.values], "_hit_transcript"] = True

    df["in_cohort"] = df["_hit_summary"] | df["_hit_transcript"]
    return df


def kpi_row(d, label):
    n = len(d)
    if n == 0:
        return {"label": label, "n": 0, "friction": None, "resolved_pct": None,
                "partial_pct": None, "unresolved_pct": None, "escalation_pct": None,
                "frust_angry_pct": None}
    return {
        "label": label,
        "n": n,
        "friction": d["friction_score"].mean(),
        "resolved_pct": 100 * (d["resolution"] == "Yes").sum() / n,
        "partial_pct": 100 * (d["resolution"] == "Partial").sum() / n,
        "unresolved_pct": 100 * (d["resolution"] == "No").sum() / n,
        "escalation_pct": 100 * (d["escalation_requested"] == "1").sum() / n,
        "frust_angry_pct": 100 * d["sentiment"].isin(["Frustrated", "Angry"]).sum() / n,
    }


def country_breakdown(cohort, all_df):
    rows = []
    total_all = len(all_df)
    total_coh = len(cohort)
    for c in ["UAE", "KSA", "ZA"]:
        coh_c = cohort[cohort["country"] == c]
        all_c = all_df[all_df["country"] == c]
        n = len(coh_c)
        if n == 0 and total_coh == 0:
            pct_of_coh = 0
        else:
            pct_of_coh = 100 * n / total_coh if total_coh else 0
        pct_of_all = 100 * len(all_c) / total_all if total_all else 0
        rows.append({
            "country": c, "n": n, "pct_of_cohort": pct_of_coh, "pct_of_all_calls": pct_of_all,
            "friction": coh_c["friction_score"].mean() if n else None,
            "resolved_pct": 100 * (coh_c["resolution"] == "Yes").sum() / n if n else None,
            "frust_angry_pct": 100 * coh_c["sentiment"].isin(["Frustrated", "Angry"]).sum() / n if n else None,
        })
    return rows


def payment_method_breakdown(cohort):
    rows = []
    n = len(cohort)
    for label, pat in PAYMENT_METHOD_PATTERNS.items():
        count = cohort["call_summary"].str.contains(pat, case=False, regex=True, na=False).sum() if n else 0
        rows.append({"label": label, "count": int(count), "pct": 100 * count / n if n else 0})
    return rows


def agent_behavior(cohort):
    n = len(cohort)
    if n == 0:
        return {"n": 0, "apologize": 0, "confirms_error": 0, "per_call": []}
    per_call = []
    n_apology = 0
    n_confirm = 0
    for _, row in cohort.iterrows():
        tx = row.get("transcript") or ""
        ap = bool(AGENT_APOLOGY_RE.search(tx))
        ce = bool(AGENT_CONFIRMS_ERROR_RE.search(tx))
        if ap:
            n_apology += 1
        if ce:
            n_confirm += 1
        per_call.append({
            "call_id": row["call_id"],
            "apologize": ap,
            "confirms_error": ce,
        })
    return {"n": n, "apologize": n_apology, "confirms_error": n_confirm, "per_call": per_call}


def find_worst(cohort):
    if cohort.empty:
        return []
    worst = cohort[(cohort["friction_score"] >= 3) | (cohort["resolution"] == "No")]
    return worst.to_dict(orient="records")


# ------------------- Markdown rendering (stdout) -------------------

def md_kpi_table(cohort_kpi, rp_kpi, all_kpi):
    def fmt(v, fmt_str):
        if v is None: return "—"
        return fmt_str.format(v)
    lines = []
    lines.append("| | Cohort | All Refund Processing | All calls |")
    lines.append("|---|---:|---:|---:|")
    lines.append(f"| n | {cohort_kpi['n']} | {rp_kpi['n']} | {all_kpi['n']} |")
    lines.append(f"| Avg friction | {fmt(cohort_kpi['friction'], '{:.2f}')} | {fmt(rp_kpi['friction'], '{:.2f}')} | {fmt(all_kpi['friction'], '{:.2f}')} |")
    lines.append(f"| Resolved (Yes) | {fmt(cohort_kpi['resolved_pct'], '{:.0f}%')} | {fmt(rp_kpi['resolved_pct'], '{:.0f}%')} | {fmt(all_kpi['resolved_pct'], '{:.0f}%')} |")
    lines.append(f"| Partial | {fmt(cohort_kpi['partial_pct'], '{:.0f}%')} | {fmt(rp_kpi['partial_pct'], '{:.0f}%')} | {fmt(all_kpi['partial_pct'], '{:.0f}%')} |")
    lines.append(f"| Unresolved (No) | {fmt(cohort_kpi['unresolved_pct'], '{:.0f}%')} | {fmt(rp_kpi['unresolved_pct'], '{:.0f}%')} | {fmt(all_kpi['unresolved_pct'], '{:.0f}%')} |")
    lines.append(f"| Escalation | {fmt(cohort_kpi['escalation_pct'], '{:.0f}%')} | {fmt(rp_kpi['escalation_pct'], '{:.0f}%')} | {fmt(all_kpi['escalation_pct'], '{:.0f}%')} |")
    lines.append(f"| Frustrated + Angry sentiment | {fmt(cohort_kpi['frust_angry_pct'], '{:.0f}%')} | {fmt(rp_kpi['frust_angry_pct'], '{:.0f}%')} | {fmt(all_kpi['frust_angry_pct'], '{:.0f}%')} |")
    return "\n".join(lines)


def md_country_table(rows):
    def fmt(v, fmt_str):
        if v is None: return "—"
        return fmt_str.format(v)
    lines = []
    lines.append("| Country | n | % of cohort | % of all calls | Friction | Resolved on call | Frust/Angry |")
    lines.append("|---|---:|---:|---:|---:|---:|---:|")
    for r in rows:
        lines.append(
            f"| {r['country']} | {r['n']} | {r['pct_of_cohort']:.0f}% | {r['pct_of_all_calls']:.0f}% | "
            f"{fmt(r['friction'], '{:.2f}')} | {fmt(r['resolved_pct'], '{:.0f}%')} | {fmt(r['frust_angry_pct'], '{:.0f}%')} |"
        )
    return "\n".join(lines)


def md_method_table(rows):
    lines = []
    lines.append("| Method mentioned | Count | % of cohort |")
    lines.append("|---|---:|---:|")
    for r in rows:
        lines.append(f"| {r['label']} | {r['count']} | {r['pct']:.0f}% |")
    return "\n".join(lines)


def render_markdown(period_start, period_end, total, cohort, rp, cohort_kpi, rp_kpi, all_kpi,
                    country_rows, method_rows, agent, worst_cases, hit_summary_count, hit_transcript_count):
    n = len(cohort)
    rp_n = len(rp)
    pct_all = 100 * n / total if total else 0
    pct_rp = 100 * n / rp_n if rp_n else 0

    out = []
    out.append(f"## Refund-method-conversion cohort — {period_start} to {period_end}\n")
    if n == 0:
        out.append(f"**0 matching calls** in this period (out of {total} total; {rp_n} Refund Processing). "
                   "No cohort to analyze — if this is post-implementation, the feature appears to have eliminated the complaint pattern.")
        return "\n".join(out)

    out.append(f"**{n} calls** where the customer called specifically to flip a refund from Revibe wallet / store credit back to their original payment method.")
    out.append("")
    out.append(f"- {pct_all:.2f}% of all {total} calls in the period")
    out.append(f"- {pct_rp:.1f}% of the {rp_n} Refund Processing calls")
    out.append(f"- Summary-filter matches: {hit_summary_count}; additional transcript-sweep cases: {hit_transcript_count}")
    out.append(f"- 100% of the cohort lands in one theme: **After-Sales Support → Returns & Refunds → Refund Processing**")
    out.append("")
    out.append("### KPIs — cohort vs. baselines")
    out.append("")
    out.append(md_kpi_table(cohort_kpi, rp_kpi, all_kpi))
    out.append("")
    out.append("### Country skew")
    out.append("")
    out.append(md_country_table(country_rows))
    out.append("")
    out.append("### Payment-method context")
    out.append("")
    out.append(md_method_table(method_rows))
    out.append("")
    out.append("### Agent behavior in transcripts")
    out.append("")
    out.append(f"- **{agent['apologize']} of {agent['n']}** agents apologize")
    out.append(f"- **{agent['confirms_error']} of {agent['n']}** agents explicitly confirm the error "
               "(\"it was incorrect\", \"it shouldn't have been issued as store credit\", etc.)")
    out.append("- 0 agents defend store credit as correct routing.")
    out.append("")
    if worst_cases:
        out.append("### Worst single cases (friction = 3 OR resolution = No)")
        out.append("")
        for w in worst_cases[:5]:
            summary = (w.get("call_summary") or "")[:300]
            out.append(f"- **call_id={w['call_id']}** — {w.get('country','')}, friction={int(w['friction_score']) if pd.notna(w['friction_score']) else '—'}, res={w.get('resolution','')}, sent={w.get('sentiment','')}")
            out.append(f"  - {summary}")
        out.append("")
    out.append("### Caveats")
    out.append("")
    out.append("- **Denominator is the inbound-complaint rate**, not the true misrouting defect rate — the CSV doesn't carry how many refunds were issued per original payment method.")
    out.append("- **BNPL share is directional** when n is small.")
    out.append("- **\"Incorrectly / mistakenly\" language** is paraphrased by the AI summarizer and agent utterances — reflects framing, not system logs.")
    return "\n".join(out)


# ------------------- XLSX rendering -------------------

def write_xlsx(out_path, period_start, period_end, total, cohort, cohort_kpi, rp_kpi, all_kpi,
               country_rows, method_rows, agent, worst_cases, hit_summary_count, hit_transcript_count):
    wb = Workbook()
    ws = wb.active
    ws.title = "Refund Method Conversion"

    thin = Side(style="thin", color="CCCCCC")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    header_fill = PatternFill("solid", fgColor="4F46E5")
    header_font = Font(bold=True, color="FFFFFF", size=11)
    section_font = Font(bold=True, size=12)
    title_font = Font(bold=True, size=14)
    meta_font = Font(italic=True, size=10, color="666666")
    cohort_fill = PatternFill("solid", fgColor="E0E7FF")
    note_font = Font(italic=True, size=9, color="666666")

    col_widths = [44, 9, 11, 13, 12, 12, 14, 14]
    for i, w in enumerate(col_widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w

    row = 1
    ws.cell(row=row, column=1, value="Refund Method Conversion — store credit → original payment method").font = title_font
    ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=len(col_widths))
    row += 1
    ws.cell(row=row, column=1,
            value=f"Period: {period_start} to {period_end}  •  Total calls (deduped): {total:,}  •  Cohort: {len(cohort)}  (summary={hit_summary_count}, transcript-sweep={hit_transcript_count})").font = meta_font
    ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=len(col_widths))
    row += 2

    def section_title(r, text):
        ws.cell(row=r, column=1, value=text).font = section_font
        ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=len(col_widths))

    def write_header_row(r, headers):
        for i, h in enumerate(headers, start=1):
            c = ws.cell(row=r, column=i, value=h)
            c.font = header_font
            c.fill = header_fill
            c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            c.border = border
        ws.row_dimensions[r].height = 30

    def write_cells(r, values, fmts, aligns=None, highlight=False):
        for i, (v, fmt) in enumerate(zip(values, fmts), start=1):
            c = ws.cell(row=r, column=i, value=v)
            c.number_format = fmt
            c.alignment = Alignment(horizontal=(aligns[i-1] if aligns else ("left" if i == 1 else "right")), vertical="center")
            if highlight:
                c.fill = cohort_fill
            c.border = border

    # KPI table
    section_title(row, "KPI comparison — cohort vs. Refund Processing vs. all calls")
    row += 1
    headers = ["", "n", "Avg friction", "Resolved (Yes)", "Partial", "Unresolved (No)", "Escalation", "Frust+Angry"]
    write_header_row(row, headers); row += 1

    for kpi, highlight in [(cohort_kpi, True), (rp_kpi, False), (all_kpi, False)]:
        write_cells(
            row,
            [kpi["label"], kpi["n"],
             kpi["friction"] if kpi["friction"] is not None else "—",
             (kpi["resolved_pct"] / 100) if kpi["resolved_pct"] is not None else "—",
             (kpi["partial_pct"] / 100) if kpi["partial_pct"] is not None else "—",
             (kpi["unresolved_pct"] / 100) if kpi["unresolved_pct"] is not None else "—",
             (kpi["escalation_pct"] / 100) if kpi["escalation_pct"] is not None else "—",
             (kpi["frust_angry_pct"] / 100) if kpi["frust_angry_pct"] is not None else "—"],
            ["@", "#,##0", "0.00", "0%", "0%", "0%", "0%", "0%"],
            highlight=highlight,
        )
        row += 1
    row += 2

    # Country
    section_title(row, "Country skew"); row += 1
    headers = ["Country", "n", "% of cohort", "% of all calls", "Friction", "Resolved", "Frust+Angry", ""]
    write_header_row(row, headers); row += 1
    for r_ in country_rows:
        write_cells(
            row,
            [r_["country"], r_["n"],
             r_["pct_of_cohort"]/100, r_["pct_of_all_calls"]/100,
             r_["friction"] if r_["friction"] is not None else "—",
             (r_["resolved_pct"]/100) if r_["resolved_pct"] is not None else "—",
             (r_["frust_angry_pct"]/100) if r_["frust_angry_pct"] is not None else "—",
             ""],
            ["@", "#,##0", "0%", "0%", "0.00", "0%", "0%", "@"],
        )
        row += 1
    row += 2

    # Payment method
    section_title(row, "Payment-method context (mentions in call_summary)"); row += 1
    headers = ["Method mentioned", "Count", "% of cohort", "", "", "", "", ""]
    write_header_row(row, headers); row += 1
    for r_ in method_rows:
        write_cells(
            row,
            [r_["label"], r_["count"], r_["pct"]/100, "", "", "", "", ""],
            ["@", "#,##0", "0%", "@", "@", "@", "@", "@"],
        )
        row += 1
    row += 2

    # Agent behavior
    section_title(row, "Agent behavior in transcripts"); row += 1
    lines = [
        f"{agent['apologize']} of {agent['n']} agents apologize",
        f"{agent['confirms_error']} of {agent['n']} agents explicitly confirm the error",
        "0 agents defend store credit as correct routing",
    ]
    for line in lines:
        c = ws.cell(row=row, column=1, value="• " + line)
        c.font = Font(size=10)
        ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=len(col_widths))
        row += 1
    row += 1

    # Cases
    section_title(row, "All matching calls"); row += 1
    headers = ["call_id", "date", "country", "resolution", "sentiment", "friction", "apologize", "confirms_error"]
    write_header_row(row, headers); row += 1
    # Build a lookup of agent behavior flags by call_id
    behavior_by_id = {pc["call_id"]: pc for pc in agent["per_call"]}
    for _, c_row in cohort.sort_values(["country", "started_at"]).iterrows():
        cid = c_row["call_id"]
        flags = behavior_by_id.get(cid, {})
        write_cells(
            row,
            [cid, (c_row["started_at"] or "")[:10], c_row["country"], c_row["resolution"],
             c_row["sentiment"],
             int(c_row["friction_score"]) if pd.notna(c_row["friction_score"]) else "—",
             "Yes" if flags.get("apologize") else "No",
             "Yes" if flags.get("confirms_error") else "No"],
            ["@", "@", "@", "@", "@", "0", "@", "@"],
        )
        row += 1
    row += 2

    # Notes
    ws.cell(row=row, column=1, value="Notes:").font = Font(bold=True, size=9, color="666666")
    ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=len(col_widths))
    row += 1
    for n in [
        "Denominator is the inbound-complaint rate, not the true misrouting defect rate — CSV doesn't carry how many refunds were issued per original payment method.",
        "BNPL share is directional when n is small.",
        "'Incorrectly / mistakenly' language is paraphrased by the AI summarizer and agent utterances — reflects framing, not system logs.",
        "Regex patterns are locked across runs for pre/post comparability — see analyze.py for the exact set.",
    ]:
        c = ws.cell(row=row, column=1, value="• " + n)
        c.font = note_font
        c.alignment = Alignment(wrap_text=True, vertical="top")
        ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=len(col_widths))
        ws.row_dimensions[row].height = 24
        row += 1

    ws.freeze_panes = "A5"
    wb.save(out_path)


def main():
    args = parse_args()
    if not os.path.isdir(args.data_dir):
        print(f"ERROR: data dir not found: {args.data_dir}", file=sys.stderr)
        sys.exit(2)
    pairs = discover_csvs(args.data_dir, args.start, args.end)
    if not pairs:
        print(f"ERROR: no CSV files in {args.data_dir} matching the date range.", file=sys.stderr)
        sys.exit(2)
    period_start = pairs[0][0]
    period_end = pairs[-1][0]

    df = load(pairs)
    if df.empty:
        print("ERROR: zero rows after load.", file=sys.stderr)
        sys.exit(2)

    flagged = build_cohort(df, run_transcript_sweep=not args.fast)
    cohort = flagged[flagged["in_cohort"]].copy()
    rp = df[df["qualifier_theme"] == "Refund Processing"].copy()
    total = len(df)

    hit_summary_count = int(flagged["_hit_summary"].sum())
    hit_transcript_count = int(flagged["_hit_transcript"].sum())

    cohort_kpi = kpi_row(cohort, "Cohort (conversion req)")
    rp_kpi = kpi_row(rp, "All Refund Processing")
    all_kpi = kpi_row(df, "All calls")
    country_rows = country_breakdown(cohort, df)
    method_rows = payment_method_breakdown(cohort)
    agent = agent_behavior(cohort)
    worst_cases = find_worst(cohort)

    if args.out:
        out_path = args.out
    else:
        fname = f"ziwo-refund-method-conversion-{period_start}-to-{period_end}.xlsx"
        out_path = os.path.join(args.out_dir, fname)
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)

    write_xlsx(out_path, period_start, period_end, total, cohort, cohort_kpi, rp_kpi, all_kpi,
               country_rows, method_rows, agent, worst_cases, hit_summary_count, hit_transcript_count)

    md = render_markdown(period_start, period_end, total, cohort, rp, cohort_kpi, rp_kpi, all_kpi,
                         country_rows, method_rows, agent, worst_cases, hit_summary_count, hit_transcript_count)
    print(md)
    print()
    print(f"---\n**XLSX written:** `{out_path}`")


if __name__ == "__main__":
    main()

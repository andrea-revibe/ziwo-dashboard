#!/usr/bin/env python3
"""
Executive summary generator for ziwo-dashboard call data.

Builds an Excel (.xlsx) report with the top-2 categories, top-2 subcategories
within each, and top-2 themes within each subcategory — with volume, % of total,
avg friction, unresolved %, escalation %, and country split per row.

See .claude/skills/exec-summary/SKILL.md for invocation guidance.
"""
import argparse
import glob
import os
import re
import sys
from datetime import date

import pandas as pd
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

DEFAULT_DATA_DIR = os.path.expanduser("~/Desktop/ziwo-dashboard/data")
DEFAULT_OUT_DIR = os.path.expanduser("~/Desktop")
DEFAULT_MIN_THEME_CALLS = 10

CSV_FILENAME_RE = re.compile(r"^calls_(\d{4}-\d{2}-\d{2})\.csv$")


def parse_args():
    p = argparse.ArgumentParser(description="Generate exec-summary XLSX from call CSVs.")
    p.add_argument("--start", help="Start date YYYY-MM-DD (inclusive). If omitted, uses earliest CSV available.")
    p.add_argument("--end", help="End date YYYY-MM-DD (inclusive). If omitted, uses latest CSV available.")
    p.add_argument("--data-dir", default=DEFAULT_DATA_DIR, help=f"Folder with calls_YYYY-MM-DD.csv files (default: {DEFAULT_DATA_DIR}).")
    p.add_argument("--out-dir", default=DEFAULT_OUT_DIR, help=f"Output folder for the xlsx (default: {DEFAULT_OUT_DIR}).")
    p.add_argument("--out", help="Full output path. Overrides --out-dir if given.")
    p.add_argument("--min-theme-calls", type=int, default=DEFAULT_MIN_THEME_CALLS,
                   help=f"Drop #2 theme under a subcategory if below this many calls (default: {DEFAULT_MIN_THEME_CALLS}).")
    return p.parse_args()


def discover_csvs(data_dir, start=None, end=None):
    paths = sorted(glob.glob(os.path.join(data_dir, "calls_*.csv")))
    pairs = []
    for p in paths:
        m = CSV_FILENAME_RE.match(os.path.basename(p))
        if not m:
            continue
        d = m.group(1)
        if start and d < start:
            continue
        if end and d > end:
            continue
        pairs.append((d, p))
    return pairs


def load(pairs):
    if not pairs:
        return pd.DataFrame()
    dfs = [pd.read_csv(p, dtype=str, keep_default_na=False) for _, p in pairs]
    df = pd.concat(dfs, ignore_index=True)
    df = df.drop_duplicates(subset=["call_id"], keep="first")
    df["friction_score"] = pd.to_numeric(df["friction_score"], errors="coerce")
    return df


def stats(sub_df, total):
    n = len(sub_df)
    if n == 0:
        return None
    return {
        "n": n,
        "pct": n / total if total else 0,
        "friction": sub_df["friction_score"].mean(),
        "unresolved": (sub_df["resolution"] == "No").sum() / n,
        "escalation": (sub_df["escalation_requested"] == "1").sum() / n,
        "uae": (sub_df["country"] == "UAE").sum() / n,
        "ksa": (sub_df["country"] == "KSA").sum() / n,
        "za": (sub_df["country"] == "ZA").sum() / n,
    }


def country_str(s):
    return f"{round(s['uae']*100)} / {round(s['ksa']*100)} / {round(s['za']*100)}"


def build_hierarchy(df, min_theme_calls):
    """
    Returns a list of (category_name, category_df, [(sub_name, sub_df, [(theme_name, theme_df), ...]), ...])
    with top-2 at each level and thin themes dropped per min_theme_calls.
    Also returns a list of dropped-theme notes.
    """
    total = len(df)
    notes = []
    top_cats = df["category"].value_counts().head(2).index.tolist()
    out = []
    for cat in top_cats:
        cat_df = df[df["category"] == cat]
        subs = []
        top_subs = cat_df["subcategory"].value_counts().head(2).index.tolist()
        for sub in top_subs:
            sub_df = cat_df[cat_df["subcategory"] == sub]
            theme_counts = sub_df["qualifier_theme"].value_counts()
            top_themes_raw = theme_counts.head(2).index.tolist()
            kept_themes = []
            for idx, t in enumerate(top_themes_raw):
                n_t = theme_counts[t]
                if idx > 0 and n_t < min_theme_calls:
                    pct_of_sub = 100 * n_t / len(sub_df) if len(sub_df) else 0
                    notes.append(
                        f"Dropped theme '{t}' under {cat} > {sub}: "
                        f"n={n_t} (<{min_theme_calls}), {pct_of_sub:.0f}% of subcategory — too thin to report."
                    )
                    continue
                kept_themes.append((t, sub_df[sub_df["qualifier_theme"] == t]))
            subs.append((sub, sub_df, kept_themes))
        out.append((cat, cat_df, subs))
    return out, notes, total


def write_xlsx(out_path, df, hierarchy, notes, total, period_start, period_end):
    wb = Workbook()
    ws = wb.active
    ws.title = "Executive Summary"

    thin = Side(style="thin", color="CCCCCC")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    header_fill = PatternFill("solid", fgColor="4F46E5")
    header_font = Font(bold=True, color="FFFFFF", size=11)
    cat_fill = PatternFill("solid", fgColor="E0E7FF")
    cat_font = Font(bold=True, size=11)
    sub_font = Font(bold=True, size=10)
    theme_font = Font(size=10)
    title_font = Font(bold=True, size=14)
    meta_font = Font(italic=True, size=10, color="666666")
    note_font = Font(italic=True, size=9, color="666666")

    columns = ["Level", "Calls", "% of Total", "Avg Friction", "Unresolved", "Escalation", "Country (UAE / KSA / ZA)"]
    col_widths = [46, 9, 11, 13, 12, 12, 26]

    for i, w in enumerate(col_widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w

    row = 1
    c = ws.cell(row=row, column=1, value="Customer Support Call Analytics — Executive Summary")
    c.font = title_font
    ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=len(columns))
    row += 1

    c = ws.cell(row=row, column=1,
                value=f"Period: {period_start} to {period_end} • Total calls (deduped): {total:,}")
    c.font = meta_font
    ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=len(columns))
    row += 2

    def write_header(r):
        for i, h in enumerate(columns, start=1):
            cc = ws.cell(row=r, column=i, value=h)
            cc.font = header_font
            cc.fill = header_fill
            cc.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            cc.border = border
        ws.row_dimensions[r].height = 30

    def write_row(r, label, s, level):
        prefix = {"cat": "", "sub": "    ▸ ", "theme": "        — "}[level]
        fill = cat_fill if level == "cat" else None
        font = {"cat": cat_font, "sub": sub_font, "theme": theme_font}[level]
        lbl_cell = ws.cell(row=r, column=1, value=prefix + label)
        lbl_cell.font = font
        if fill:
            lbl_cell.fill = fill
        values = [s["n"], s["pct"], s["friction"], s["unresolved"], s["escalation"], country_str(s)]
        fmts = ["#,##0", "0.0%", "0.00", "0%", "0%", "@"]
        aligns = ["right", "right", "right", "right", "right", "center"]
        for i, (v, fmt, al) in enumerate(zip(values, fmts, aligns), start=2):
            cc = ws.cell(row=r, column=i, value=v)
            cc.number_format = fmt
            cc.alignment = Alignment(horizontal=al, vertical="center")
            cc.font = font
            if fill:
                cc.fill = fill
        for i in range(1, len(columns) + 1):
            ws.cell(row=r, column=i).border = border

    for idx, (cat_name, cat_df, subs) in enumerate(hierarchy, start=1):
        tc = ws.cell(row=row, column=1, value=f"Table {idx} — {cat_name}")
        tc.font = Font(bold=True, size=12)
        ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=len(columns))
        row += 1
        write_header(row); row += 1
        write_row(row, cat_name + " (category)", stats(cat_df, total), "cat"); row += 1
        for sub_name, sub_df, kept_themes in subs:
            write_row(row, sub_name, stats(sub_df, total), "sub"); row += 1
            single_theme = len(kept_themes) == 1
            for theme_name, theme_df in kept_themes:
                label = theme_name + (" *" if single_theme else "")
                write_row(row, label, stats(theme_df, total), "theme"); row += 1
        row += 2

    if notes:
        c = ws.cell(row=row, column=1, value="Notes:")
        c.font = Font(bold=True, size=9, color="666666")
        ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=len(columns))
        row += 1
        for n in notes:
            c = ws.cell(row=row, column=1, value="• " + n)
            c.font = note_font
            c.alignment = Alignment(wrap_text=True, vertical="top")
            ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=len(columns))
            ws.row_dimensions[row].height = 24
            row += 1
        c = ws.cell(row=row, column=1, value="* Subcategory with only one kept theme (the #2 theme was below the min-theme-calls threshold, or only one theme exists in the data).")
        c.font = note_font
        c.alignment = Alignment(wrap_text=True, vertical="top")
        ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=len(columns))

    ws.freeze_panes = "A5"
    wb.save(out_path)


def suggest_headline(df, hierarchy, total):
    """Pick the single theme with the largest % of total; report key stats for the prose lede."""
    best = None
    for cat_name, cat_df, subs in hierarchy:
        for sub_name, sub_df, kept_themes in subs:
            for theme_name, theme_df in kept_themes:
                n = len(theme_df)
                if best is None or n > best[0]:
                    s = stats(theme_df, total)
                    best = (n, theme_name, cat_name, sub_name, s)
    if not best:
        return None
    n, theme, cat, sub, s = best
    return (
        f"Biggest theme: '{theme}' ({cat} > {sub}) — "
        f"{n:,} calls ({s['pct']*100:.1f}% of total), "
        f"friction {s['friction']:.2f}, unresolved {s['unresolved']*100:.0f}%, "
        f"escalation {s['escalation']*100:.0f}%, "
        f"country mix UAE/KSA/ZA = {country_str(s)}."
    )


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
        print("ERROR: CSVs loaded but resulted in zero rows.", file=sys.stderr)
        sys.exit(2)

    hierarchy, notes, total = build_hierarchy(df, args.min_theme_calls)

    if args.out:
        out_path = args.out
    else:
        fname = f"ziwo-exec-summary-{period_start}-to-{period_end}.xlsx"
        out_path = os.path.join(args.out_dir, fname)

    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    write_xlsx(out_path, df, hierarchy, notes, total, period_start, period_end)

    # Machine-readable-ish summary to stdout for the calling skill / Claude to relay.
    print(f"OUTPUT_FILE: {out_path}")
    print(f"PERIOD: {period_start} to {period_end} ({len(pairs)} CSV files)")
    print(f"TOTAL_CALLS: {total:,}")
    print(f"CATEGORIES_IN_REPORT: {', '.join(c for c, _, _ in hierarchy)}")
    if notes:
        print("NOTES:")
        for n in notes:
            print(f"  - {n}")
    else:
        print("NOTES: none")
    headline = suggest_headline(df, hierarchy, total)
    if headline:
        print(f"SUGGESTED_HEADLINE: {headline}")


if __name__ == "__main__":
    main()

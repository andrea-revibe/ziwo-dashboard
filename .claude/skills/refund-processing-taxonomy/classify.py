"""
Classify Refund Processing problem-pool calls into the dashboard's taxonomy
(Processing Delay / Amount Dispute / Refund Method / Third-Party Provider / Other)
and export to XLSX.

Mirrors the live classification pipeline in `calls/js/ai-clustering.js`:
- Same pool filter: resolution No/Partial OR friction_score >= 2
- Same taxonomy hints (verbatim from THEME_TAXONOMIES['Refund Processing'])
- Same Gemini 2.5 Flash + structured output + thinkingBudget=0
- Same MECHANISM_CLASSIFY_PROMPT and MECHANISM_CLASSIFY_SCHEMA
- Same validateTaxonomyClusters behavior (unclassified calls fold into 'other')

Run:
    GEMINI_API_KEY=... python3 .claude/skills/refund-processing-taxonomy/classify.py \
        [--start YYYY-MM-DD] [--end YYYY-MM-DD] [--all-calls] [--out PATH]
"""

from __future__ import annotations

import argparse
import csv
import glob
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

DEFAULT_DATA_DIR = Path.home() / "Desktop" / "ziwo-dashboard" / "data"
DEFAULT_OUT_DIR = Path.home() / "Desktop"

GEMINI_MODEL = "gemini-2.5-flash"
ENDPOINT = (
    "https://generativelanguage.googleapis.com/v1beta/models/"
    f"{GEMINI_MODEL}:generateContent"
)
SUMMARY_CAP = 400
BATCH_SIZE = 200

# Verbatim from calls/js/ai-clustering.js → THEME_TAXONOMIES['Refund Processing'].
TAXONOMY = [
    {
        "id": "processing_delay",
        "label": "Processing Delay",
        "hint": (
            "Customer is waiting for a refund without any other specific cause cited — "
            "pure time-based delay. Summary mentions \"waiting\", \"not yet received\", "
            "\"how long\", or asks for a status update, with no dispute over amount, "
            "method, or a third-party provider."
        ),
    },
    {
        "id": "amount_dispute",
        "label": "Amount Dispute",
        "hint": (
            "Customer disputes the refund amount: deduction applied, partial refund "
            "issued, or expected a larger amount. Mentions specific deductions (e.g. "
            "\"10% deduction\"), \"partial refund\", \"less than expected\", or "
            "disagreements over what was refunded vs what was owed."
        ),
    },
    {
        "id": "refund_method",
        "label": "Refund Method",
        "hint": (
            "Refund was issued to the wrong destination — wallet instead of original "
            "card, wrong bank account, or a different payment instrument than the "
            "customer expected. Mentions \"wallet\", \"back to card\", \"original "
            "payment method\", \"wrong account\"."
        ),
    },
    {
        "id": "third_party_provider",
        "label": "Third-Party Provider",
        "hint": (
            "Refund is blocked or delayed at an external BNPL / instalment / wallet / "
            "loan provider (Tamara, Tabby, etc.). Revibe has processed its side but "
            "the customer has not received funds from the provider. Mentions a "
            "specific provider name or BNPL/instalment concepts."
        ),
    },
    {
        "id": "other",
        "label": "Other",
        "hint": "Does not clearly fit any of the above mechanisms.",
    },
]
LABEL_BY_ID = {t["id"]: t["label"] for t in TAXONOMY}
NARRATIVE_IDS = ["processing_delay", "amount_dispute", "refund_method", "third_party_provider"]

CSV_DATE_RE = re.compile(r"calls_(\d{4}-\d{2}-\d{2})\.csv$")


# ---- Load + dedupe + filter ---------------------------------------------------


def truncate(s: str, n: int) -> str:
    if not s:
        return ""
    return s if len(s) <= n else s[:n] + "…"


def discover_csvs(data_dir: Path, start: str | None, end: str | None) -> list[Path]:
    paths = []
    for p in sorted(glob.glob(str(data_dir / "calls_*.csv"))):
        m = CSV_DATE_RE.search(p)
        if not m:
            continue
        d = m.group(1)
        if start and d < start:
            continue
        if end and d > end:
            continue
        paths.append(Path(p))
    return paths


def load_calls(paths: list[Path]) -> list[dict[str, Any]]:
    """Mirror data-loader.js: load CSVs, dedupe by call_id (later file wins)."""
    rows: list[tuple[str, dict]] = []
    for path in paths:
        fname = path.name
        with open(path, newline="", encoding="utf-8") as fh:
            for row in csv.DictReader(fh):
                rows.append((fname, row))

    by_id: dict[str, tuple[str, dict]] = {}
    for fname, row in rows:
        call_id = (row.get("call_id") or "").strip()
        if not call_id:
            continue
        existing = by_id.get(call_id)
        if existing is None or fname > existing[0]:
            by_id[call_id] = (fname, row)
    return [r for _, r in by_id.values()]


def in_problem_pool(row: dict) -> bool:
    """Mirror buildProblemPool: resolution No/Partial OR friction_score >= 2."""
    res = (row.get("resolution") or "").strip()
    if res in ("No", "Partial"):
        return True
    fs = (row.get("friction_score") or "").strip()
    try:
        return bool(fs) and float(fs) >= 2
    except ValueError:
        return False


def select_refund_processing(calls: list[dict], all_calls: bool) -> list[dict]:
    base = [c for c in calls if (c.get("qualifier_theme") or "").strip() == "Refund Processing"]
    if all_calls:
        return base
    return [c for c in base if in_problem_pool(c)]


# ---- Gemini call --------------------------------------------------------------


def build_mechanism_prompt(payload: dict) -> str:
    """Matches MECHANISM_CLASSIFY_PROMPT in ai-gemini.js (no parent cluster context)."""
    taxonomy_lines = "\n".join(
        f"- {t['id']}: {t['label']} — {t['hint']}" for t in payload["taxonomy"]
    )
    ctx = payload["context"]
    return f"""You are classifying customer-support calls into predefined mechanism buckets.

TASK:
For each call below, pick exactly one taxonomy id that best describes the underlying mechanism / cause. Judge primarily from call_summary, using partial_reason and resolution as supporting signals.

TAXONOMY (pick one id per call):
{taxonomy_lines}

RULES (strict, non-negotiable):
- Use ONLY the taxonomy ids above. No other values.
- Each call_id from the "calls" array must appear exactly once in the output.
- Do NOT invent call_ids, taxonomy ids, or new labels.
- If a call could fit two buckets, pick the most specific one that clearly applies. Use "other" only when none of the specific mechanisms clearly fit — avoid it when a specific bucket applies.

CONTEXT (for reference only — does NOT force a classification):
category: {ctx['category']}
subcategory: {ctx['subcategory']}
theme: {ctx['theme']}

OUTPUT:
Return valid JSON matching the provided response schema. No prose, no markdown, no code fences.

CALLS:
{json.dumps(payload['calls'], ensure_ascii=False)}"""


MECHANISM_CLASSIFY_SCHEMA = {
    "type": "object",
    "properties": {
        "classifications": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "call_id": {"type": "string"},
                    "mechanism": {"type": "string"},
                },
                "required": ["call_id", "mechanism"],
            },
        },
    },
    "required": ["classifications"],
}


def build_payload(calls: list[dict]) -> dict:
    """Matches buildTaxonomyClusterPayload in ai-clustering.js."""
    packed = []
    for c in calls:
        res = (c.get("resolution") or "").strip()
        packed.append(
            {
                "call_id": str(c.get("call_id") or "").strip(),
                "call_summary": truncate((c.get("call_summary") or "").strip(), SUMMARY_CAP),
                "resolution": res,
                "partial_reason": (
                    truncate((c.get("partial_reason") or "").strip(), SUMMARY_CAP)
                    if res == "Partial"
                    else ""
                ),
            }
        )
    return {
        "mode": "taxonomy",
        "context": {"category": "Refunds", "subcategory": "", "theme": "Refund Processing"},
        "taxonomy": [{"id": t["id"], "label": t["label"], "hint": t["hint"]} for t in TAXONOMY],
        "calls": packed,
    }


def call_gemini_structured(
    prompt: str, schema: dict, api_key: str, max_output_tokens: int = 32768
) -> dict:
    body = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.2,
            "topP": 0.9,
            "maxOutputTokens": max_output_tokens,
            "responseMimeType": "application/json",
            "responseSchema": schema,
            "thinkingConfig": {"thinkingBudget": 0},
        },
    }
    url = f"{ENDPOINT}?key={api_key}"
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    last_err: Exception | None = None
    for attempt in range(1, 4):
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            candidate = (data.get("candidates") or [{}])[0]
            text = ((candidate.get("content") or {}).get("parts") or [{}])[0].get("text")
            finish = candidate.get("finishReason")
            if not text:
                raise RuntimeError(f"Empty response (finish={finish})")
            if finish == "MAX_TOKENS":
                if max_output_tokens < 65000:
                    print(f"  MAX_TOKENS hit, retrying with {max_output_tokens * 2} tokens...",
                          file=sys.stderr)
                    return call_gemini_structured(prompt, schema, api_key, max_output_tokens * 2)
                raise RuntimeError("MAX_TOKENS even at max budget")
            return json.loads(text)
        except urllib.error.HTTPError as e:
            body_txt = e.read().decode("utf-8", errors="replace")
            if e.code in (400, 401, 403):
                raise RuntimeError(f"Gemini {e.code}: {body_txt}") from e
            last_err = RuntimeError(f"Gemini {e.code}: {body_txt}")
        except Exception as e:
            last_err = e
        time.sleep(attempt * 1.5)
    raise last_err or RuntimeError("Gemini request failed")


def classify(pool: list[dict], api_key: str) -> dict[str, str]:
    """Returns {call_id: mechanism_id}. Batches to keep prompts well inside the budget."""
    result: dict[str, str] = {}
    total = len(pool)
    for i in range(0, total, BATCH_SIZE):
        batch = pool[i : i + BATCH_SIZE]
        print(f"[{i + 1}-{i + len(batch)}/{total}] classifying {len(batch)} calls...",
              file=sys.stderr)
        payload = build_payload(batch)
        prompt = build_mechanism_prompt(payload)
        data = call_gemini_structured(prompt, MECHANISM_CLASSIFY_SCHEMA, api_key)
        batch_ids = {str(c["call_id"]) for c in payload["calls"]}
        valid_mechs = {t["id"] for t in TAXONOMY}
        for row in data.get("classifications", []):
            cid = str(row.get("call_id") or "")
            mech = str(row.get("mechanism") or "")
            if cid in batch_ids and mech in valid_mechs and cid not in result:
                result[cid] = mech
        # Unclassified from this batch → 'other' (matches validateTaxonomyClusters).
        for cid in batch_ids:
            if cid not in result:
                result[cid] = "other"
    return result


# ---- Export -------------------------------------------------------------------


HEADER_FILL = PatternFill(start_color="FF4C1D95", end_color="FF4C1D95", fill_type="solid")
HEADER_FONT = Font(bold=True, color="FFFFFFFF")


def write_xlsx(rows_by_bucket: dict[str, list[dict]], out_path: Path) -> None:
    wb = Workbook()
    default = wb.active
    wb.remove(default)

    all_narrative = []
    for bid in NARRATIVE_IDS:
        all_narrative.extend(rows_by_bucket.get(bid, []))

    def write_sheet(title: str, data_rows: list[dict]) -> None:
        ws = wb.create_sheet(title=title[:31])
        headers = ["call_id", "bucket", "intent_qualifier", "order_number", "call_summary"]
        ws.append(headers)
        for col in range(1, len(headers) + 1):
            cell = ws.cell(row=1, column=col)
            cell.fill = HEADER_FILL
            cell.font = HEADER_FONT
            cell.alignment = Alignment(vertical="center")
        for r in data_rows:
            ws.append([
                r["call_id"],
                r["bucket"],
                r["intent_qualifier"],
                r["order_number"],
                r["call_summary"],
            ])
        widths = [14, 22, 28, 28, 80]
        for i, w in enumerate(widths, start=1):
            ws.column_dimensions[get_column_letter(i)].width = w
        ws.freeze_panes = "A2"
        for row in ws.iter_rows(min_row=2, min_col=5, max_col=5):
            for cell in row:
                cell.alignment = Alignment(wrap_text=True, vertical="top")

    write_sheet("All narrative buckets", all_narrative)
    for bid in NARRATIVE_IDS:
        write_sheet(LABEL_BY_ID[bid], rows_by_bucket.get(bid, []))
    if rows_by_bucket.get("other"):
        write_sheet("Other (for reference)", rows_by_bucket["other"])

    out_path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(str(out_path))


# ---- Main ---------------------------------------------------------------------


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--start", help="First date to include (YYYY-MM-DD, inclusive)")
    p.add_argument("--end", help="Last date to include (YYYY-MM-DD, inclusive)")
    p.add_argument("--data-dir", type=Path, default=DEFAULT_DATA_DIR,
                   help=f"CSV folder (default: {DEFAULT_DATA_DIR})")
    p.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR,
                   help=f"Output folder (default: {DEFAULT_OUT_DIR})")
    p.add_argument("--out", type=Path, help="Full output path (overrides --out-dir)")
    p.add_argument("--all-calls", action="store_true",
                   help="Include every Refund Processing call, not just the problem pool. "
                        "Default off — matches the live AI flow.")
    return p.parse_args()


def main() -> int:
    args = parse_args()

    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        print(
            "ERROR: set GEMINI_API_KEY environment variable.\n"
            "  export GEMINI_API_KEY=...\n"
            "  python3 .claude/skills/refund-processing-taxonomy/classify.py",
            file=sys.stderr,
        )
        return 2

    csvs = discover_csvs(args.data_dir, args.start, args.end)
    if not csvs:
        rng = f" in {args.start}..{args.end}" if (args.start or args.end) else ""
        print(f"ERROR: no CSVs found in {args.data_dir}{rng}.", file=sys.stderr)
        return 1

    date_matches = [CSV_DATE_RE.search(str(p)).group(1) for p in csvs]
    period_start = min(date_matches)
    period_end = max(date_matches)

    calls = load_calls(csvs)
    pool = select_refund_processing(calls, args.all_calls)
    print(f"Loaded {len(calls)} unique calls from {len(csvs)} CSV(s) covering "
          f"{period_start}..{period_end}", file=sys.stderr)
    pool_label = "all Refund Processing calls" if args.all_calls else "Refund Processing problem pool"
    print(f"{pool_label}: {len(pool)} calls", file=sys.stderr)
    if not pool:
        print("Nothing to classify.", file=sys.stderr)
        return 1

    classifications = classify(pool, api_key)

    counts: dict[str, int] = {}
    for mech in classifications.values():
        counts[mech] = counts.get(mech, 0) + 1

    rows_by_bucket: dict[str, list[dict]] = {t["id"]: [] for t in TAXONOMY}
    pool_by_id = {str(c.get("call_id")): c for c in pool}
    for cid, mech in classifications.items():
        c = pool_by_id.get(cid)
        if not c:
            continue
        rows_by_bucket[mech].append(
            {
                "call_id": cid,
                "bucket": LABEL_BY_ID[mech],
                "intent_qualifier": (c.get("intent_qualifier") or "").strip(),
                "order_number": (c.get("order_number") or "").strip(),
                "call_summary": (c.get("call_summary") or "").strip(),
            }
        )

    if args.out:
        out_path = args.out
    else:
        fname = f"ziwo-refund-processing-taxonomy-{period_start}-to-{period_end}.xlsx"
        out_path = args.out_dir / fname
    write_xlsx(rows_by_bucket, out_path)

    # Structured stdout block for Claude to relay.
    print(f"OUTPUT_FILE: {out_path}")
    print(f"PERIOD: {period_start} to {period_end}")
    print(f"SCOPE: {pool_label}")
    print(f"TOTAL_CLASSIFIED: {len(classifications)}")
    for t in TAXONOMY:
        print(f"COUNT_{t['id'].upper()}: {counts.get(t['id'], 0)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

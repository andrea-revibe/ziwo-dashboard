// Fetches call data from Google Sheets (primary) or local CSVs (fallback).
// Returns: { calls, manifest, errors }
//
// To switch back to local CSVs: set SHEETS_URL to null.

(function () {
    'use strict';

    // --- Data source toggle ---------------------------------------------------
    // Set to a published Google Sheets CSV URL to fetch from Sheets.
    // Set to null to fall back to the local manifest + CSV files.
    const SHEETS_URL = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vTsqDditQJOQe5caGCtjcomIiovZ9D98wbLejAxyyxNNa5mLmF29cqw-lJaXpKEkFsRDuLjYyyBhaUU/pub?gid=0&single=true&output=csv';

    const MANIFEST_URL = '../data/index.json';
    const DATA_BASE = '../data/';

    function parseCsv(text) {
        return new Promise((resolve, reject) => {
            Papa.parse(text, {
                header: true,
                skipEmptyLines: true,
                dynamicTyping: false,
                complete: (res) => resolve(res.data),
                error: reject,
            });
        });
    }

    async function fetchCsv(filename) {
        const url = DATA_BASE + filename;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${filename}: HTTP ${res.status}`);
        const text = await res.text();
        const rows = await parseCsv(text);
        return rows.map((r) => ({ ...r, _source_file: filename }));
    }

    function coerceRow(r) {
        // Numeric fields: duration, talk_time, ring_time are seconds; friction_score is 0–3.
        return {
            ...r,
            duration: r.duration === '' || r.duration == null ? null : Number(r.duration),
            talk_time: r.talk_time === '' || r.talk_time == null ? null : Number(r.talk_time),
            ring_time: r.ring_time === '' || r.ring_time == null ? null : Number(r.ring_time),
            friction_score: r.friction_score === '' || r.friction_score == null ? null : Number(r.friction_score),
        };
    }

    function dedupeByCallId(rows) {
        // Keep the row from the latest source file (files are date-stamped, lexical sort works).
        const byId = new Map();
        for (const r of rows) {
            const id = r.call_id;
            if (!id) continue;
            const existing = byId.get(id);
            if (!existing || (r._source_file || '') > (existing._source_file || '')) {
                byId.set(id, r);
            }
        }
        return Array.from(byId.values());
    }

    // Derive a synthetic manifest from the loaded rows (used when fetching from Sheets).
    function buildManifestFromCalls(calls) {
        const dates = calls
            .map((c) => c.call_date)
            .filter(Boolean)
            .sort();
        return {
            generated_at: new Date().toISOString(),
            source: 'google-sheets',
            min_date: dates[0] || null,
            max_date: dates[dates.length - 1] || null,
            files: [],
        };
    }

    // --- Google Sheets loader -------------------------------------------------
    async function loadFromSheets({ onProgress } = {}) {
        onProgress && onProgress('Fetching from Google Sheets');

        const res = await fetch(SHEETS_URL);
        if (!res.ok) throw new Error(`Google Sheets HTTP ${res.status}`);
        const text = await res.text();
        const rows = await parseCsv(text);

        onProgress && onProgress(`Parsing ${rows.length} rows`);

        const deduped = dedupeByCallId(rows).map(coerceRow);
        const manifest = buildManifestFromCalls(deduped);

        return { calls: deduped, manifest, errors: [] };
    }

    // --- Local CSV loader (original) ------------------------------------------
    async function loadFromLocal({ onProgress } = {}) {
        const errors = [];
        onProgress && onProgress('Reading manifest');

        const manifestRes = await fetch(MANIFEST_URL);
        if (!manifestRes.ok) throw new Error(`Manifest HTTP ${manifestRes.status}`);
        const manifest = await manifestRes.json();

        const files = manifest.files || [];
        onProgress && onProgress(`Fetching ${files.length} CSV${files.length === 1 ? '' : 's'}`);

        const results = await Promise.allSettled(files.map((f) => fetchCsv(f.filename)));
        const allRows = [];
        results.forEach((r, i) => {
            if (r.status === 'fulfilled') {
                allRows.push(...r.value);
            } else {
                errors.push({ filename: files[i].filename, message: String(r.reason) });
            }
        });

        const deduped = dedupeByCallId(allRows).map(coerceRow);
        return { calls: deduped, manifest, errors };
    }

    // --- Public API -----------------------------------------------------------
    async function loadAll(opts) {
        return SHEETS_URL ? loadFromSheets(opts) : loadFromLocal(opts);
    }

    window.CallsDataLoader = { loadAll };
})();

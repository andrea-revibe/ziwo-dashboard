// LocalStorage cache for AI-generated reports.
// Keyed by filter signature (see AIAggregator.filterSignature).
// LRU-capped at MAX entries; oldest evicted on write.
//
// Public API:
//   AICache.get(signature)   → { markdown, generated_at, n_calls, filter_snapshot, clusters, subclusters? } | null
//   AICache.set(signature, { markdown, n_calls, filter_snapshot, clusters })
//   AICache.setSubclusters(signature, clusterId, subclusters) — patches an existing entry in place.
//   AICache.clear()
//   AICache.formatAge(isoTimestamp) → "just now" | "3 min ago" | "2h ago" | "4d ago"
//
// `subclusters` shape on an entry: { [parentClusterId]: [{ sub_id, label, call_ids, stats, exploratory }, ...] }
// Missing field = "not drilled yet" (backwards compatible; no version bump needed).

(function () {
    'use strict';

    // v2 bump: entries now include `clusters` for theme-level evidence drawer wiring.
    // Old v1 entries (markdown-only, sample-based) are abandoned — not migrated.
    const STORE_KEY = 'ai_cache:v2';
    const MAX_ENTRIES = 20;

    function readAll() {
        try {
            const raw = localStorage.getItem(STORE_KEY);
            if (!raw) return [];
            const arr = JSON.parse(raw);
            return Array.isArray(arr) ? arr : [];
        } catch {
            return [];
        }
    }

    function writeAll(entries) {
        try {
            localStorage.setItem(STORE_KEY, JSON.stringify(entries));
        } catch (err) {
            // Quota exceeded — drop oldest half and retry once.
            try {
                const trimmed = entries.slice(0, Math.floor(entries.length / 2));
                localStorage.setItem(STORE_KEY, JSON.stringify(trimmed));
            } catch {}
        }
    }

    function get(signature) {
        if (!signature) return null;
        const entries = readAll();
        const hit = entries.find((e) => e.sig === signature);
        return hit || null;
    }

    function set(signature, { markdown, n_calls, filter_snapshot, clusters, otherCluster, sparseClusters }) {
        if (!signature || !markdown) return;
        const entries = readAll().filter((e) => e.sig !== signature);
        entries.unshift({
            sig: signature,
            markdown,
            n_calls: n_calls || 0,
            filter_snapshot: filter_snapshot || null,
            clusters: Array.isArray(clusters) ? clusters : null,
            otherCluster: otherCluster || null,
            sparseClusters: Array.isArray(sparseClusters) ? sparseClusters : null,
            subclusters: {},
            generated_at: new Date().toISOString(),
        });
        while (entries.length > MAX_ENTRIES) entries.pop();
        writeAll(entries);
    }

    // Patch subclusters onto an existing cache entry. No-op if the entry is missing
    // (we only persist drills atop a cached report). Leaves generated_at untouched so
    // the "Generated X ago" header still reflects the narrative, not the drill.
    function setSubclusters(signature, clusterId, subclusters) {
        if (!signature || !clusterId) return;
        const entries = readAll();
        const idx = entries.findIndex((e) => e.sig === signature);
        if (idx < 0) return;
        const entry = entries[idx];
        const subs = entry.subclusters && typeof entry.subclusters === 'object' ? entry.subclusters : {};
        subs[clusterId] = Array.isArray(subclusters) ? subclusters : [];
        entry.subclusters = subs;
        entries[idx] = entry;
        writeAll(entries);
    }

    function clear() {
        try { localStorage.removeItem(STORE_KEY); } catch {}
    }

    function formatAge(iso) {
        if (!iso) return '';
        const then = new Date(iso).getTime();
        if (isNaN(then)) return '';
        const diffSec = Math.max(0, (Date.now() - then) / 1000);
        if (diffSec < 45) return 'just now';
        if (diffSec < 90) return '1 min ago';
        const min = diffSec / 60;
        if (min < 60) return `${Math.round(min)} min ago`;
        const hr = min / 60;
        if (hr < 24) return `${Math.round(hr)}h ago`;
        const d = hr / 24;
        return `${Math.round(d)}d ago`;
    }

    window.AICache = { get, set, setSubclusters, clear, formatAge };
})();

// Fact-based issue clustering for theme-level AI insights.
// Pure functions; consumed by call-intelligence.js.
//
// Pipeline:
//   1) buildClusterPayload(pool, context)
//        → payload for the Gemini "cluster these calls" structured-output call.
//   2) validateClusters(rawClusters, pool)
//        → drops clusters with <10 call_ids, strips hallucinated/duplicate ids,
//          drops generic labels, caps at ≤8, and recomputes per-cluster stats
//          (resolution mix, avg friction, escalation %, country split, top intent,
//           2–3 representative sample summaries) from the raw call data.
//   3) buildNarrativePayload(validatedClusters, context, filterParams, kpis)
//        → payload for the second Gemini call that narrates the report.
//
// The ≥10-call rule is enforced here, not in the prompt — Gemini is told the
// threshold but the validator is what actually guarantees it.

(function () {
    'use strict';

    const SUMMARY_CAP = 400;
    const MIN_CLUSTER_CALLS = 10;
    const MAX_CLUSTERS = 8;
    const SAMPLE_SUMMARIES_PER_CLUSTER = 3;
    const GENERIC_LABEL_RE = /^\s*(other|others|misc|miscellaneous|general|unknown|n\/a|none)\s*$/i;

    // ---- Helpers ----

    function round(n, digits) {
        if (n == null || !isFinite(n)) return 0;
        const p = Math.pow(10, digits);
        return Math.round(n * p) / p;
    }

    function truncate(s, max) {
        if (!s) return '';
        const t = String(s);
        return t.length > max ? t.slice(0, max) + '…' : t;
    }

    function severity(c) {
        if (c.resolution === 'No') return 3;
        if (c.resolution === 'Partial') return 2;
        if (c.friction_score === 3) return 1;
        return 0;
    }

    // ---- Step 1: cluster payload ----

    function buildClusterPayload(pool, context) {
        const calls = (pool || []).map((c) => ({
            call_id: String(c.call_id),
            call_summary: truncate(c.call_summary, SUMMARY_CAP),
            resolution: c.resolution || '',
            partial_reason: c.resolution === 'Partial' ? truncate(c.partial_reason, SUMMARY_CAP) : '',
            friction_score: typeof c.friction_score === 'number' ? c.friction_score : null,
            intent_action: c.intent_action || '',
            intent_object: c.intent_object || '',
            intent_qualifier: c.intent_qualifier || '',
            country: c.country || '',
        }));

        return {
            context: {
                category: (context && context.category) || '',
                subcategory: (context && context.subcategory) || '',
                theme: (context && context.theme) || '',
            },
            constraints: {
                min_calls_per_cluster: MIN_CLUSTER_CALLS,
                max_clusters: MAX_CLUSTERS,
            },
            calls,
        };
    }

    // ---- Step 2: validate + enrich ----
    //
    // rawClusters shape (from Gemini structured output):
    //   [{ label, definition, call_ids: [string, ...] }, ...]
    //
    // pool: the same call objects passed to buildClusterPayload (full objects,
    // not the truncated payload view) — used to recompute stats.
    //
    // Returns: [{ cluster_id, label, definition, n, call_ids, resolution_mix,
    //             avg_friction, escalation_pct, country_split, top_intent,
    //             sample_summaries }, ...]
    // Ordered by n desc.
    function validateClusters(rawClusters, pool) {
        if (!Array.isArray(rawClusters) || !pool || !pool.length) return [];

        const byId = new Map();
        for (const c of pool) byId.set(String(c.call_id), c);

        const usedCallIds = new Set();
        const survivors = [];

        for (const raw of rawClusters) {
            if (!raw || typeof raw !== 'object') continue;
            const label = String(raw.label || '').trim();
            if (!label || GENERIC_LABEL_RE.test(label)) continue;

            const definition = String(raw.definition || '').trim();
            const ids = Array.isArray(raw.call_ids) ? raw.call_ids : [];

            const validCalls = [];
            for (const rawId of ids) {
                const id = String(rawId);
                if (usedCallIds.has(id)) continue;
                const call = byId.get(id);
                if (!call) continue;
                usedCallIds.add(id);
                validCalls.push(call);
            }

            if (validCalls.length < MIN_CLUSTER_CALLS) continue;

            survivors.push({
                label,
                definition,
                calls: validCalls,
            });
        }

        survivors.sort((a, b) => b.calls.length - a.calls.length);
        const capped = survivors.slice(0, MAX_CLUSTERS);

        return capped.map((s, idx) => enrichCluster(s, idx));
    }

    function enrichCluster(survivor, idx) {
        const { label, definition, calls } = survivor;
        const n = calls.length;

        let unresolved = 0, partial = 0, resolved = 0, escalated = 0;
        let fSum = 0, fCount = 0;
        const countries = {};
        const tupleMap = new Map();

        for (const c of calls) {
            if (c.resolution === 'No') unresolved++;
            else if (c.resolution === 'Partial') partial++;
            else if (c.resolution === 'Yes') resolved++;
            if (c.escalation_requested === '1') escalated++;
            if (typeof c.friction_score === 'number' && !isNaN(c.friction_score)) {
                fSum += c.friction_score;
                fCount++;
            }
            const country = c.country || 'Unknown';
            countries[country] = (countries[country] || 0) + 1;

            const key = `${c.intent_action || ''}|${c.intent_object || ''}|${c.intent_qualifier || ''}`;
            if (!tupleMap.has(key)) {
                tupleMap.set(key, {
                    action: c.intent_action || '',
                    object: c.intent_object || '',
                    qualifier: c.intent_qualifier || '',
                    n: 0,
                });
            }
            tupleMap.get(key).n++;
        }

        const country_split = {};
        for (const k of Object.keys(countries)) country_split[k] = round(countries[k] / n, 3);

        let top_intent = null;
        let topCount = 0;
        for (const t of tupleMap.values()) {
            if (t.n > topCount) { top_intent = t; topCount = t.n; }
        }

        // Sample summaries — prioritize severity (No > Partial > friction=3 > friction=2),
        // then by longer summary text (proxy for more informative).
        const ranked = calls.slice().sort((a, b) => {
            const sd = severity(b) - severity(a);
            if (sd !== 0) return sd;
            const la = (a.call_summary || '').length;
            const lb = (b.call_summary || '').length;
            return lb - la;
        });
        const sample_summaries = ranked
            .slice(0, SAMPLE_SUMMARIES_PER_CLUSTER)
            .map((c) => ({
                call_id: String(c.call_id),
                resolution: c.resolution || '',
                partial_reason: c.resolution === 'Partial' ? truncate(c.partial_reason, SUMMARY_CAP) : '',
                friction_score: typeof c.friction_score === 'number' ? c.friction_score : null,
                summary: truncate(c.call_summary, SUMMARY_CAP),
            }));

        return {
            cluster_id: `cl_${idx + 1}`,
            label,
            definition,
            n,
            call_ids: calls.map((c) => String(c.call_id)),
            resolution_mix: {
                No: round(unresolved / n, 3),
                Partial: round(partial / n, 3),
                Yes: round(resolved / n, 3),
            },
            avg_friction: round(fCount ? fSum / fCount : 0, 2),
            escalation_pct: round(escalated / n, 3),
            country_split,
            top_intent: top_intent
                ? { action: top_intent.action, object: top_intent.object, qualifier: top_intent.qualifier, n: top_intent.n }
                : null,
            sample_summaries,
        };
    }

    // ---- Step 3: narrative payload ----

    function buildNarrativePayload(validatedClusters, context, filterParams, kpis) {
        const fp = filterParams || {};
        const clusters = (validatedClusters || []).map((c) => ({
            cluster_id: c.cluster_id,
            label: c.label,
            definition: c.definition,
            n: c.n,
            resolution_mix: c.resolution_mix,
            avg_friction: c.avg_friction,
            escalation_pct: c.escalation_pct,
            country_split: c.country_split,
            top_intent: c.top_intent,
            sample_summaries: c.sample_summaries,
            // NB: call_ids deliberately omitted from the narrative payload —
            // they stay in JS for the evidence drawer and don't need to enter the prompt.
        }));

        return {
            context: {
                category: (context && context.category) || '',
                subcategory: (context && context.subcategory) || '',
                theme: (context && context.theme) || '',
            },
            filter: {
                date_range: [fp.dateStart || null, fp.dateEnd || null],
                country: fp.country || 'All',
                queue: fp.queue || 'All',
                n_calls_in_theme: kpis && typeof kpis.n === 'number' ? kpis.n : null,
                n_calls_in_pool: clusters.reduce((s, c) => s + c.n, 0),
            },
            kpis: kpis || null,
            clusters,
        };
    }

    // ---- Exports ----

    window.AIClustering = {
        buildClusterPayload,
        validateClusters,
        buildNarrativePayload,
        MIN_CLUSTER_CALLS,
        MAX_CLUSTERS,
    };
})();

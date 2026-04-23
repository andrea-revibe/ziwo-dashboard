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

    // Drill-down (sub-clustering) tunables.
    const DRILL_MIN_PARENT_CALLS = 40;
    const MIN_SUBCLUSTER_CALLS = 3;
    const MAX_EXPLORATORY_SUBCLUSTERS = 6;
    const TOP_PARTIAL_REASONS = 3;
    const PARTIAL_REASON_CHIP_CAP = 80;

    // Taxonomy-mode top-level threshold. Lower than free-form MIN_CLUSTER_CALLS (10)
    // because the label is fixed — no hallucination risk in a 5-call bucket.
    const MIN_TAXONOMY_CLUSTER_CALLS = 5;

    // ---- Theme-level mechanism taxonomies (for stable pre/post-project comparison) ----
    //
    // Keyed by exact `qualifier_theme` value from the CSV. Themes not listed here fall
    // back to exploratory (free-form) sub-clustering — Gemini invents the labels, results
    // are not stable across runs, and the UI flags them accordingly.
    //
    // Each entry: { id, label, hint }.
    //   id    — machine id (snake_case); used as sub_cluster key. Stable forever.
    //   label — display name in the UI.
    //   hint  — classifier prompt hint; tells Gemini what fits here. Keep specific.
    const THEME_TAXONOMIES = {
        'Refund Processing': [
            {
                id: 'processing_delay',
                label: 'Processing Delay',
                hint: 'Customer is waiting for a refund without any other specific cause cited — pure time-based delay. Summary mentions "waiting", "not yet received", "how long", or asks for a status update, with no dispute over amount, method, or a third-party provider.',
            },
            {
                id: 'amount_dispute',
                label: 'Amount Dispute',
                hint: 'Customer disputes the refund amount: deduction applied, partial refund issued, or expected a larger amount. Mentions specific deductions (e.g. "10% deduction"), "partial refund", "less than expected", or disagreements over what was refunded vs what was owed.',
            },
            {
                id: 'refund_method',
                label: 'Refund Method',
                hint: 'Refund was issued to the wrong destination — wallet instead of original card, wrong bank account, or a different payment instrument than the customer expected. Mentions "wallet", "back to card", "original payment method", "wrong account".',
            },
            {
                id: 'third_party_provider',
                label: 'Third-Party Provider',
                hint: 'Refund is blocked or delayed at an external BNPL / instalment / wallet / loan provider (Tamara, Tabby, etc.). Revibe has processed its side but the customer has not received funds from the provider. Mentions a specific provider name or BNPL/instalment concepts.',
            },
            {
                id: 'other',
                label: 'Other',
                hint: 'Does not clearly fit any of the above mechanisms.',
            },
        ],
    };

    function getThemeTaxonomy(themeName) {
        if (!themeName) return null;
        return THEME_TAXONOMIES[themeName] || null;
    }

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
        const partialReasonCount = new Map();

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

            if (c.resolution === 'Partial' && c.partial_reason) {
                const r = truncate(String(c.partial_reason).trim(), PARTIAL_REASON_CHIP_CAP);
                if (r) partialReasonCount.set(r, (partialReasonCount.get(r) || 0) + 1);
            }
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

        const top_partial_reasons = Array.from(partialReasonCount.entries())
            .map(([reason, rn]) => ({ reason, n: rn }))
            .sort((a, b) => b.n - a.n || a.reason.localeCompare(b.reason))
            .slice(0, TOP_PARTIAL_REASONS);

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
            top_partial_reasons,
        };
    }

    // ---- Sub-clustering (drill-down) ----

    // Returns stats shape used by sub-clusters. Parent-cluster counterpart of enrichCluster,
    // but scoped to a subset of calls and keyed differently for the UI.
    function computeSubclusterStats(calls, parentPoolSize) {
        const n = calls.length;
        if (!n) {
            return {
                n: 0,
                share_pct: 0,
                avg_friction: 0,
                resolution_mix: { No: 0, Partial: 0, Yes: 0 },
                escalation_pct: 0,
                top_partial_reasons: [],
            };
        }

        let unresolved = 0, partial = 0, resolved = 0, escalated = 0;
        let fSum = 0, fCount = 0;
        const partialReasonCount = new Map();
        for (const c of calls) {
            if (c.resolution === 'No') unresolved++;
            else if (c.resolution === 'Partial') partial++;
            else if (c.resolution === 'Yes') resolved++;
            if (c.escalation_requested === '1') escalated++;
            if (typeof c.friction_score === 'number' && !isNaN(c.friction_score)) {
                fSum += c.friction_score;
                fCount++;
            }
            if (c.resolution === 'Partial' && c.partial_reason) {
                const r = truncate(String(c.partial_reason).trim(), PARTIAL_REASON_CHIP_CAP);
                if (r) partialReasonCount.set(r, (partialReasonCount.get(r) || 0) + 1);
            }
        }

        const top_partial_reasons = Array.from(partialReasonCount.entries())
            .map(([reason, rn]) => ({ reason, n: rn }))
            .sort((a, b) => b.n - a.n || a.reason.localeCompare(b.reason))
            .slice(0, TOP_PARTIAL_REASONS);

        return {
            n,
            share_pct: parentPoolSize > 0 ? round(n / parentPoolSize, 3) : 0,
            avg_friction: round(fCount ? fSum / fCount : 0, 2),
            resolution_mix: {
                No: round(unresolved / n, 3),
                Partial: round(partial / n, 3),
                Yes: round(resolved / n, 3),
            },
            escalation_pct: round(escalated / n, 3),
            top_partial_reasons,
        };
    }

    // Build the payload for a taxonomy-based mechanism classification call.
    // The classifier's job: given each call in parentCluster, pick one taxonomy id.
    function buildMechanismPayload(parentCluster, parentCalls, taxonomy, context) {
        const calls = (parentCalls || []).map((c) => ({
            call_id: String(c.call_id),
            call_summary: truncate(c.call_summary, SUMMARY_CAP),
            resolution: c.resolution || '',
            partial_reason: c.resolution === 'Partial' ? truncate(c.partial_reason, SUMMARY_CAP) : '',
        }));

        return {
            mode: 'taxonomy',
            context: {
                category: (context && context.category) || '',
                subcategory: (context && context.subcategory) || '',
                theme: (context && context.theme) || '',
                parent_cluster_label: parentCluster.label || '',
                parent_cluster_definition: parentCluster.definition || '',
            },
            taxonomy: taxonomy.map((t) => ({ id: t.id, label: t.label, hint: t.hint })),
            calls,
        };
    }

    // Exploratory mode (no predefined taxonomy). Gemini both invents labels AND groups calls.
    function buildExploratoryPayload(parentCluster, parentCalls, context) {
        const calls = (parentCalls || []).map((c) => ({
            call_id: String(c.call_id),
            call_summary: truncate(c.call_summary, SUMMARY_CAP),
            resolution: c.resolution || '',
            partial_reason: c.resolution === 'Partial' ? truncate(c.partial_reason, SUMMARY_CAP) : '',
        }));

        return {
            mode: 'exploratory',
            context: {
                category: (context && context.category) || '',
                subcategory: (context && context.subcategory) || '',
                theme: (context && context.theme) || '',
                parent_cluster_label: parentCluster.label || '',
                parent_cluster_definition: parentCluster.definition || '',
            },
            constraints: {
                min_calls_per_subcluster: MIN_SUBCLUSTER_CALLS,
                max_subclusters: MAX_EXPLORATORY_SUBCLUSTERS,
            },
            calls,
        };
    }

    // Validate taxonomy-mode classifier output.
    //   rawClassifications: [{ call_id, mechanism }, ...]  (mechanism = taxonomy id)
    //   parentCluster: the enriched cluster being drilled into (for id scoping + pool size)
    //   parentCalls: full call objects in the parent cluster (for stat recompute)
    //   taxonomy: the taxonomy list passed to the classifier
    // Returns: [{ sub_id, taxonomy_id, label, call_ids, stats, exploratory: false }, ...]
    // Ordered by n desc. Every non-empty taxonomy bucket is returned (including "other").
    function validateTaxonomySubclusters(rawClassifications, parentCluster, parentCalls, taxonomy) {
        const validIds = new Set(taxonomy.map((t) => t.id));
        const labelById = new Map(taxonomy.map((t) => [t.id, t.label]));
        const parentCallIds = new Set((parentCluster.call_ids || []).map(String));

        const callById = new Map();
        for (const c of parentCalls) callById.set(String(c.call_id), c);

        const groups = new Map();
        const assigned = new Set();
        const rawList = Array.isArray(rawClassifications) ? rawClassifications : [];
        for (const row of rawList) {
            if (!row || typeof row !== 'object') continue;
            const id = String(row.call_id || '');
            const mech = String(row.mechanism || '');
            if (!id || !mech) continue;
            if (assigned.has(id)) continue;
            if (!parentCallIds.has(id)) continue;
            if (!validIds.has(mech)) continue;
            const call = callById.get(id);
            if (!call) continue;
            assigned.add(id);
            if (!groups.has(mech)) groups.set(mech, []);
            groups.get(mech).push(call);
        }

        // Any call in the parent cluster not classified → assign to 'other' if it exists,
        // otherwise drop. Keeps the distribution honest about coverage.
        const hasOther = validIds.has('other');
        if (hasOther) {
            for (const [id, call] of callById.entries()) {
                if (assigned.has(id)) continue;
                if (!parentCallIds.has(id)) continue;
                if (!groups.has('other')) groups.set('other', []);
                groups.get('other').push(call);
            }
        }

        const subs = [];
        for (const t of taxonomy) {
            const calls = groups.get(t.id) || [];
            if (!calls.length) continue;
            subs.push({
                sub_id: `${parentCluster.cluster_id}_${t.id}`,
                taxonomy_id: t.id,
                label: labelById.get(t.id) || t.id,
                call_ids: calls.map((c) => String(c.call_id)),
                stats: computeSubclusterStats(calls, parentCluster.n),
                exploratory: false,
            });
        }
        subs.sort((a, b) => b.stats.n - a.stats.n);
        return subs;
    }

    // Validate exploratory-mode output (Gemini invents labels).
    //   rawSubs: [{ label, definition, call_ids }, ...]
    // Drops labels that are generic ("Other"/"Misc"), empty, or under MIN_SUBCLUSTER_CALLS.
    // Caps at MAX_EXPLORATORY_SUBCLUSTERS.
    function validateExploratorySubclusters(rawSubs, parentCluster, parentCalls) {
        const parentCallIds = new Set((parentCluster.call_ids || []).map(String));
        const callById = new Map();
        for (const c of parentCalls) callById.set(String(c.call_id), c);

        const used = new Set();
        const survivors = [];
        for (const raw of (Array.isArray(rawSubs) ? rawSubs : [])) {
            if (!raw || typeof raw !== 'object') continue;
            const label = String(raw.label || '').trim();
            if (!label || GENERIC_LABEL_RE.test(label)) continue;
            const ids = Array.isArray(raw.call_ids) ? raw.call_ids : [];
            const validCalls = [];
            for (const rawId of ids) {
                const id = String(rawId);
                if (used.has(id)) continue;
                if (!parentCallIds.has(id)) continue;
                const call = callById.get(id);
                if (!call) continue;
                used.add(id);
                validCalls.push(call);
            }
            if (validCalls.length < MIN_SUBCLUSTER_CALLS) continue;
            survivors.push({
                label,
                definition: String(raw.definition || '').trim(),
                calls: validCalls,
            });
        }

        survivors.sort((a, b) => b.calls.length - a.calls.length);
        const capped = survivors.slice(0, MAX_EXPLORATORY_SUBCLUSTERS);
        return capped.map((s, idx) => ({
            sub_id: `${parentCluster.cluster_id}_x${idx + 1}`,
            taxonomy_id: null,
            label: s.label,
            definition: s.definition,
            call_ids: s.calls.map((c) => String(c.call_id)),
            stats: computeSubclusterStats(s.calls, parentCluster.n),
            exploratory: true,
        }));
    }

    // ---- Taxonomy-first top-level clustering ----
    //
    // For themes with a defined taxonomy: instead of running the free-form clusterProblemPool
    // call, classify the ENTIRE problem pool into taxonomy buckets. The taxonomy buckets
    // become the top-level "clusters" that flow into the narrative step.
    //
    // This makes the top-level structure stable across runs (critical for pre/post-project
    // comparison) — same 5 buckets every time, with counts that cleanly move.
    //
    // 'other' is returned separately so the UI can render it as a small "unclassified" chip
    // rather than a narrative bullet (no useful insight in "misc").

    // Build the payload for whole-pool taxonomy classification.
    // Shape matches buildMechanismPayload but with no parent cluster context.
    function buildTaxonomyClusterPayload(pool, taxonomy, context) {
        const calls = (pool || []).map((c) => ({
            call_id: String(c.call_id),
            call_summary: truncate(c.call_summary, SUMMARY_CAP),
            resolution: c.resolution || '',
            partial_reason: c.resolution === 'Partial' ? truncate(c.partial_reason, SUMMARY_CAP) : '',
        }));

        return {
            mode: 'taxonomy',
            context: {
                category: (context && context.category) || '',
                subcategory: (context && context.subcategory) || '',
                theme: (context && context.theme) || '',
            },
            taxonomy: taxonomy.map((t) => ({ id: t.id, label: t.label, hint: t.hint })),
            calls,
        };
    }

    // Validate taxonomy-classification output against the full pool.
    //   rawClassifications: [{ call_id, mechanism }, ...]
    //   pool: the call objects passed to classification (for stat recompute).
    //   taxonomy: the taxonomy list (for id validation + labels).
    //
    // Returns { narrativeClusters, sparseClusters, otherCluster } where:
    //   - narrativeClusters: taxonomy buckets with ≥MIN_TAXONOMY_CLUSTER_CALLS calls (not 'other').
    //     Full cluster shape — flows into the narrative call + Key Issues cards.
    //     cluster_id is `tax_${taxonomy_id}` to avoid collision with free-form `cl_N`.
    //   - sparseClusters: taxonomy buckets with 1–(MIN-1) calls (not 'other').
    //     Same shape as narrative clusters but not sent to the narrative. Rendered as
    //     "Below threshold" chips so shrinking buckets stay visible for pre/post comparison.
    //   - otherCluster: the 'other' bucket (if any unclassified calls), else null. Also
    //     excluded from the narrative — rendered as an "Unclassified" chip.
    //
    // Any call not in a classifier output is folded into 'other' when that bucket exists in
    // the taxonomy (keeps coverage honest). Duplicate classifications are deduped by first wins.
    function validateTaxonomyClusters(rawClassifications, pool, taxonomy) {
        if (!Array.isArray(pool) || !pool.length || !Array.isArray(taxonomy) || !taxonomy.length) {
            return { narrativeClusters: [], sparseClusters: [], otherCluster: null };
        }

        const validIds = new Set(taxonomy.map((t) => t.id));
        const byId = new Map();
        for (const c of pool) byId.set(String(c.call_id), c);

        const groups = new Map();
        const assigned = new Set();
        const rawList = Array.isArray(rawClassifications) ? rawClassifications : [];
        for (const row of rawList) {
            if (!row || typeof row !== 'object') continue;
            const id = String(row.call_id || '');
            const mech = String(row.mechanism || '');
            if (!id || !mech) continue;
            if (assigned.has(id)) continue;
            if (!byId.has(id)) continue;
            if (!validIds.has(mech)) continue;
            assigned.add(id);
            if (!groups.has(mech)) groups.set(mech, []);
            groups.get(mech).push(byId.get(id));
        }

        const hasOther = validIds.has('other');
        if (hasOther) {
            for (const [id, call] of byId.entries()) {
                if (assigned.has(id)) continue;
                if (!groups.has('other')) groups.set('other', []);
                groups.get('other').push(call);
            }
        }

        const narrativeClusters = [];
        const sparseClusters = [];
        let otherCluster = null;
        for (const t of taxonomy) {
            const calls = groups.get(t.id) || [];
            if (!calls.length) continue;
            const enriched = enrichTaxonomyCluster(t, calls);
            if (t.id === 'other') {
                otherCluster = enriched;
                continue;
            }
            if (calls.length < MIN_TAXONOMY_CLUSTER_CALLS) {
                sparseClusters.push(enriched);
                continue;
            }
            narrativeClusters.push(enriched);
        }

        narrativeClusters.sort((a, b) => b.n - a.n);
        sparseClusters.sort((a, b) => b.n - a.n);
        return { narrativeClusters, sparseClusters, otherCluster };
    }

    // Taxonomy-bucket enrichment. Same stat shape as enrichCluster so downstream code
    // (narrative payload, UI cards) doesn't branch. Key differences:
    //   - cluster_id is `tax_<id>` (stable across runs)
    //   - taxonomy_id is set (signals "already at taxonomy level" to the drill logic)
    //   - definition defaults to the taxonomy hint (useful for drawer labels / fallback)
    function enrichTaxonomyCluster(taxonomyEntry, calls) {
        const n = calls.length;

        let unresolved = 0, partial = 0, resolved = 0, escalated = 0;
        let fSum = 0, fCount = 0;
        const countries = {};
        const tupleMap = new Map();
        const partialReasonCount = new Map();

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

            if (c.resolution === 'Partial' && c.partial_reason) {
                const r = truncate(String(c.partial_reason).trim(), PARTIAL_REASON_CHIP_CAP);
                if (r) partialReasonCount.set(r, (partialReasonCount.get(r) || 0) + 1);
            }
        }

        const country_split = {};
        for (const k of Object.keys(countries)) country_split[k] = round(countries[k] / n, 3);

        let top_intent = null;
        let topCount = 0;
        for (const t of tupleMap.values()) {
            if (t.n > topCount) { top_intent = t; topCount = t.n; }
        }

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

        const top_partial_reasons = Array.from(partialReasonCount.entries())
            .map(([reason, rn]) => ({ reason, n: rn }))
            .sort((a, b) => b.n - a.n || a.reason.localeCompare(b.reason))
            .slice(0, TOP_PARTIAL_REASONS);

        return {
            cluster_id: `tax_${taxonomyEntry.id}`,
            taxonomy_id: taxonomyEntry.id,
            label: taxonomyEntry.label,
            definition: taxonomyEntry.hint || '',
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
            top_partial_reasons,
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
        getThemeTaxonomy,
        buildMechanismPayload,
        buildExploratoryPayload,
        validateTaxonomySubclusters,
        validateExploratorySubclusters,
        computeSubclusterStats,
        buildTaxonomyClusterPayload,
        validateTaxonomyClusters,
        MIN_CLUSTER_CALLS,
        MAX_CLUSTERS,
        DRILL_MIN_PARENT_CALLS,
        MIN_SUBCLUSTER_CALLS,
        MAX_EXPLORATORY_SUBCLUSTERS,
        MIN_TAXONOMY_CLUSTER_CALLS,
        TOP_PARTIAL_REASONS,
    };
})();

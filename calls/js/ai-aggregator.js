// Compact JSON payload builders for the AI-insights API.
// Pure functions; consumed by call-intelligence.js.
//
// Two payloads:
//   - buildOverviewPayload(filteredCalls, filterParams) — cross-category / cross-country overview
//   - buildThemePayload(filteredCalls, filterParams, context) — single (category, subcategory, theme) deep-dive
//
// Designed to stay under ~20KB so the whole payload fits in one Gemini call
// without dumping raw rows. Model narrates; JS counts.

(function () {
    'use strict';

    const TOP_CATEGORIES = 8;
    const TOP_SUBS_PER_CATEGORY = 5;
    const TOP_THEMES_PER_CATEGORY = 5;
    const TOP_INTENT_TUPLES = 10;
    const MAX_SAMPLE_CALLS = 40;
    const SUMMARY_CAP = 400;

    // Problem pool thresholds (theme-level fact-based clustering).
    const MIN_POOL_FOR_CLUSTERING = 10;
    const MAX_POOL = 500;

    // ---- Helpers ----

    function round(n, digits) {
        if (n == null || !isFinite(n)) return 0;
        const p = Math.pow(10, digits);
        return Math.round(n * p) / p;
    }

    function baseMetrics(calls) {
        const n = calls.length;
        if (n === 0) {
            return {
                n: 0, unresolved_pct: 0, partial_pct: 0, avg_friction: 0,
                escalation_pct: 0, high_friction_pct: 0, sentiment_dist: {},
            };
        }
        let unresolved = 0, partial = 0, escalated = 0, highFriction = 0;
        let fSum = 0, fCount = 0;
        const sent = {};
        for (const c of calls) {
            if (c.resolution === 'No') unresolved++;
            else if (c.resolution === 'Partial') partial++;
            if (c.escalation_requested === '1') escalated++;
            if (typeof c.friction_score === 'number' && !isNaN(c.friction_score)) {
                fSum += c.friction_score;
                fCount++;
                if (c.friction_score >= 3) highFriction++;
            }
            const s = c.sentiment || 'Unknown';
            sent[s] = (sent[s] || 0) + 1;
        }
        const distPct = {};
        for (const k of Object.keys(sent)) distPct[k] = round(sent[k] / n, 3);
        return {
            n,
            unresolved_pct: round(unresolved / n, 3),
            partial_pct: round(partial / n, 3),
            avg_friction: round(fCount ? fSum / fCount : 0, 2),
            escalation_pct: round(escalated / n, 3),
            high_friction_pct: round(highFriction / n, 3),
            sentiment_dist: distPct,
        };
    }

    function groupBy(calls, field, fallback) {
        const map = new Map();
        for (const c of calls) {
            const k = c[field] || fallback;
            if (!map.has(k)) map.set(k, []);
            map.get(k).push(c);
        }
        return map;
    }

    function topN(groups, n) {
        return Array.from(groups.entries())
            .map(([name, list]) => ({ name, list }))
            .sort((a, b) => b.list.length - a.list.length)
            .slice(0, n);
    }

    function truncate(s, max) {
        if (!s) return '';
        const t = String(s);
        return t.length > max ? t.slice(0, max) + '…' : t;
    }

    function shuffle(arr) {
        const a = arr.slice();
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [a[i], a[j]] = [a[j], a[i]];
        }
        return a;
    }

    // ---- Problem pool (theme-level fact-based clustering) ----
    //
    // Returns { pool, poolSize, skipReason } where:
    //   pool        — calls to send to the clustering step (capped at MAX_POOL).
    //   poolSize    — size BEFORE the cap (so callers can surface "sampled 500 of 842").
    //   skipReason  — 'insufficient-evidence' when poolSize < MIN_POOL_FOR_CLUSTERING; else null.
    //
    // A call is in-pool when resolution is No/Partial OR friction_score >= 2.
    // When poolSize > MAX_POOL, sample stratified by severity bucket:
    //   no (resolution=No) > partial (resolution=Partial) > f3 (friction=3) > f2 (friction=2).
    // Each call is assigned to exactly one bucket (worst signal wins).
    function buildProblemPool(themeCalls) {
        const pool = (themeCalls || []).filter((c) => {
            if (c.resolution === 'No' || c.resolution === 'Partial') return true;
            return typeof c.friction_score === 'number' && c.friction_score >= 2;
        });
        const poolSize = pool.length;

        if (poolSize < MIN_POOL_FOR_CLUSTERING) {
            return { pool: [], poolSize, skipReason: 'insufficient-evidence' };
        }
        if (poolSize <= MAX_POOL) {
            return { pool, poolSize, skipReason: null };
        }

        const strata = { no: [], partial: [], f3: [], f2: [] };
        for (const c of pool) {
            if (c.resolution === 'No') strata.no.push(c);
            else if (c.resolution === 'Partial') strata.partial.push(c);
            else if (c.friction_score === 3) strata.f3.push(c);
            else strata.f2.push(c);
        }

        const sampled = [];
        const seen = new Set();
        for (const key of Object.keys(strata)) {
            const s = strata[key];
            if (!s.length) continue;
            const take = Math.round((s.length / poolSize) * MAX_POOL);
            for (const c of shuffle(s).slice(0, take)) {
                sampled.push(c);
                seen.add(c.call_id);
            }
        }

        if (sampled.length > MAX_POOL) {
            sampled.length = MAX_POOL;
        } else if (sampled.length < MAX_POOL) {
            const leftover = pool.filter((c) => !seen.has(c.call_id));
            for (const c of shuffle(leftover).slice(0, MAX_POOL - sampled.length)) {
                sampled.push(c);
            }
        }

        return { pool: sampled, poolSize, skipReason: null };
    }

    // ---- Overview payload ----

    function buildOverviewPayload(calls, filterParams) {
        const totals = baseMetrics(calls);

        const filter = {
            date_range: [filterParams.dateStart || null, filterParams.dateEnd || null],
            country: filterParams.country || 'All',
            language: filterParams.language || 'All',
            queue: filterParams.queue || 'All',
            category: filterParams.category || 'All',
            resolution: filterParams.resolution || 'All',
            flags: {
                friction_only: !!filterParams.frictionOnly,
                escalation_only: !!filterParams.escalationOnly,
            },
            n_calls: calls.length,
        };

        // Country breakdown: only if filter.country === 'All' AND ≥2 countries present.
        let by_country = null;
        if (filter.country === 'All') {
            const countries = groupBy(calls, 'country', 'Unknown');
            if (countries.size >= 2) {
                by_country = Array.from(countries.entries())
                    .map(([name, list]) => {
                        const m = baseMetrics(list);
                        const cats = groupBy(list, 'category', 'Uncategorized');
                        const top_categories = Array.from(cats.entries())
                            .map(([cn, cl]) => ({
                                name: cn,
                                n: cl.length,
                                share_pct: round(cl.length / list.length, 3),
                            }))
                            .sort((a, b) => b.n - a.n)
                            .slice(0, 5);
                        return {
                            country: name,
                            n: m.n,
                            share_pct: round(m.n / calls.length, 3),
                            unresolved_pct: m.unresolved_pct,
                            partial_pct: m.partial_pct,
                            avg_friction: m.avg_friction,
                            escalation_pct: m.escalation_pct,
                            sentiment_dist: m.sentiment_dist,
                            top_categories,
                        };
                    })
                    .sort((a, b) => b.n - a.n);
            }
        }

        // Category breakdown: top 8 by volume.
        const cats = groupBy(calls, 'category', 'Uncategorized');
        const by_category = topN(cats, TOP_CATEGORIES).map(({ name, list }) => {
            const m = baseMetrics(list);

            const subs = groupBy(list, 'subcategory', 'Unspecified');
            const top_subcategories = Array.from(subs.entries())
                .map(([sn, sl]) => {
                    const sm = baseMetrics(sl);
                    return {
                        name: sn,
                        n: sl.length,
                        share_pct: round(sl.length / list.length, 3),
                        avg_friction: sm.avg_friction,
                        unresolved_pct: sm.unresolved_pct,
                        partial_pct: sm.partial_pct,
                    };
                })
                .sort((a, b) => b.n - a.n)
                .slice(0, TOP_SUBS_PER_CATEGORY);

            const themes = groupBy(list, 'qualifier_theme', 'Unspecified');
            const top_themes = Array.from(themes.entries())
                .map(([tn, tl]) => {
                    const tm = baseMetrics(tl);
                    return {
                        name: tn,
                        n: tl.length,
                        share_pct: round(tl.length / list.length, 3),
                        unresolved_pct: tm.unresolved_pct,
                        partial_pct: tm.partial_pct,
                        avg_friction: tm.avg_friction,
                        escalation_pct: tm.escalation_pct,
                    };
                })
                .sort((a, b) => b.n - a.n)
                .slice(0, TOP_THEMES_PER_CATEGORY);

            return {
                category: name,
                n: m.n,
                share_pct: round(m.n / calls.length, 3),
                unresolved_pct: m.unresolved_pct,
                partial_pct: m.partial_pct,
                avg_friction: m.avg_friction,
                escalation_pct: m.escalation_pct,
                sentiment_dist: m.sentiment_dist,
                top_subcategories,
                top_themes,
            };
        });

        return {
            filter,
            kpis: {
                n: totals.n,
                unresolved_pct: totals.unresolved_pct,
                partial_pct: totals.partial_pct,
                avg_friction: totals.avg_friction,
                escalation_pct: totals.escalation_pct,
                high_friction_pct: totals.high_friction_pct,
                sentiment_dist: totals.sentiment_dist,
            },
            by_country,
            by_category,
        };
    }

    // ---- Theme payload ----

    function stratifiedSample(calls, max) {
        if (calls.length <= max) return calls.slice();

        // Priority pool: unresolved OR partially resolved OR max friction (score = 3).
        const priority = [];
        const others = [];
        for (const c of calls) {
            if (c.resolution === 'No' || c.resolution === 'Partial' || c.friction_score === 3) priority.push(c);
            else others.push(c);
        }

        if (priority.length >= max) return shuffle(priority).slice(0, max);
        const filler = shuffle(others).slice(0, max - priority.length);
        return priority.concat(filler);
    }

    // `calls` must already be filtered to the (category, subcategory, theme) scope.
    function buildThemePayload(calls, filterParams, context) {
        const m = baseMetrics(calls);

        const tupleMap = new Map();
        for (const c of calls) {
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
        const intent_distribution = Array.from(tupleMap.values())
            .sort((a, b) => b.n - a.n)
            .slice(0, TOP_INTENT_TUPLES)
            .map((t) => ({
                action: t.action,
                object: t.object,
                qualifier: t.qualifier,
                n: t.n,
                share_pct: round(t.n / calls.length, 3),
            }));

        const sample_calls = stratifiedSample(calls, MAX_SAMPLE_CALLS).map((c) => ({
            call_summary: truncate(c.call_summary, SUMMARY_CAP),
            friction_score: c.friction_score,
            resolution: c.resolution || '',
            partial_reason: c.resolution === 'Partial' ? truncate(c.partial_reason, SUMMARY_CAP) : '',
            escalation_requested: c.escalation_requested === '1',
            sentiment: c.sentiment || '',
            country: c.country || '',
        }));

        return {
            context: {
                category: context.category || '',
                subcategory: context.subcategory || '',
                theme: context.theme || '',
            },
            filter: {
                date_range: [filterParams.dateStart || null, filterParams.dateEnd || null],
                country: filterParams.country || 'All',
                queue: filterParams.queue || 'All',
                n_calls_in_theme: calls.length,
            },
            kpis: {
                unresolved_pct: m.unresolved_pct,
                partial_pct: m.partial_pct,
                avg_friction: m.avg_friction,
                escalation_pct: m.escalation_pct,
                high_friction_pct: m.high_friction_pct,
                sentiment_dist: m.sentiment_dist,
            },
            intent_distribution,
            sample_calls,
        };
    }

    // ---- Filter signature (used later by ai-cache.js) ----

    function filterSignature(filterParams, level, context) {
        const parts = [
            level || 'overview',
            filterParams.dateStart || '',
            filterParams.dateEnd || '',
            filterParams.country || 'All',
            filterParams.language || 'All',
            filterParams.queue || 'All',
            filterParams.category || 'All',
            filterParams.frictionOnly ? '1' : '0',
            filterParams.resolution || 'All',
            filterParams.escalationOnly ? '1' : '0',
        ];
        if (context) {
            parts.push(context.category || '', context.subcategory || '', context.theme || '');
        }
        return parts.join('|');
    }

    window.AIAggregator = {
        buildOverviewPayload,
        buildThemePayload,
        buildProblemPool,
        filterSignature,
    };
})();

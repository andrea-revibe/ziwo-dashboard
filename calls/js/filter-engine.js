// Pure filter + aggregation over the in-memory call dataset.
// Main-thread for POC scale (<5k rows). Contract mirrors the planned worker
// so it can be moved into a Web Worker later without call-site changes.
//
// Input:  { calls, filterParams }
// Output: { filteredCalls, kpiData }

(function () {
    'use strict';

    function callDate(call) {
        // started_at is ISO8601 with tz, e.g. "2026-04-10T07:30:06+02:00".
        const s = call.started_at;
        if (!s) return null;
        return s.slice(0, 10); // YYYY-MM-DD, in the call's local tz.
    }

    function applyFilters(calls, f) {
        const {
            dateStart, dateEnd,
            country, language, queue, category,
            frictionOnly, resolution, escalationOnly,
        } = f;

        return calls.filter((c) => {
            const d = callDate(c);
            if (dateStart && (!d || d < dateStart)) return false;
            if (dateEnd && (!d || d > dateEnd)) return false;
            if (country && country !== 'All' && c.country !== country) return false;
            if (language && language !== 'All' && c.language !== language) return false;
            if (queue && queue !== 'All' && c.queue_name !== queue) return false;
            if (category && category !== 'All' && c.category !== category) return false;
            if (frictionOnly && !(c.friction_score >= 2)) return false;
            if (resolution && resolution !== 'All' && c.resolution !== resolution) return false;
            if (escalationOnly && c.escalation_requested !== '1') return false;
            return true;
        });
    }

    function computeKpis(calls) {
        const total = calls.length;
        if (total === 0) {
            return { total, unresolvedPct: 0, partialPct: 0, avgTalkTime: 0, highFrictionPct: 0, escalationPct: 0, avgFriction: 0, sentimentMix: { positive: 0, neutral: 0, negative: 0 } };
        }

        let unresolved = 0;
        let partial = 0;
        let talkSum = 0;
        let talkCount = 0;
        let highFriction = 0;
        let escalated = 0;
        let frictionSum = 0;
        let frictionCount = 0;
        const sent = { positive: 0, neutral: 0, negative: 0 };

        const POSITIVE = new Set(['Satisfied']);
        const NEUTRAL = new Set(['Neutral', 'Inquisitive']);
        const NEGATIVE = new Set(['Frustrated', 'Angry']);

        for (const c of calls) {
            if (c.resolution === 'No') unresolved++;
            else if (c.resolution === 'Partial') partial++;
            if (c.escalation_requested === '1') escalated++;
            if (typeof c.talk_time === 'number' && !isNaN(c.talk_time)) {
                talkSum += c.talk_time;
                talkCount++;
            }
            if (typeof c.friction_score === 'number' && !isNaN(c.friction_score)) {
                frictionSum += c.friction_score;
                frictionCount++;
                if (c.friction_score >= 3) highFriction++;
            }
            if (POSITIVE.has(c.sentiment)) sent.positive++;
            else if (NEUTRAL.has(c.sentiment)) sent.neutral++;
            else if (NEGATIVE.has(c.sentiment)) sent.negative++;
        }

        return {
            total,
            unresolvedPct: unresolved / total,
            partialPct: partial / total,
            avgTalkTime: talkCount ? talkSum / talkCount : 0,
            avgFriction: frictionCount ? frictionSum / frictionCount : 0,
            highFrictionPct: highFriction / total,
            escalationPct: escalated / total,
            sentimentMix: {
                positive: sent.positive / total,
                neutral: sent.neutral / total,
                negative: sent.negative / total,
            },
        };
    }

    // Builds the hierarchical Category → Subcategory → Qualifier Theme tree with per-node metrics.
    function buildThemeTree(calls) {
        const tree = new Map(); // category → { calls, subs: Map(subcategory → { calls, themes: Map(theme → calls) }) }

        for (const c of calls) {
            const cat = c.category || 'Uncategorized';
            const sub = c.subcategory || 'Unspecified';
            const theme = c.qualifier_theme || 'Unspecified';

            if (!tree.has(cat)) tree.set(cat, { calls: [], subs: new Map() });
            const catNode = tree.get(cat);
            catNode.calls.push(c);

            if (!catNode.subs.has(sub)) catNode.subs.set(sub, { calls: [], themes: new Map() });
            const subNode = catNode.subs.get(sub);
            subNode.calls.push(c);

            if (!subNode.themes.has(theme)) subNode.themes.set(theme, { calls: [] });
            subNode.themes.get(theme).calls.push(c);
        }

        return tree;
    }

    function nodeMetrics(calls) {
        const total = calls.length;
        if (total === 0) return { count: 0, unresolvedPct: 0, partialPct: 0, avgFriction: 0, highFrictionPct: 0 };
        let unresolved = 0;
        let partial = 0;
        let frictionSum = 0;
        let frictionCount = 0;
        let highFriction = 0;
        for (const c of calls) {
            if (c.resolution === 'No') unresolved++;
            else if (c.resolution === 'Partial') partial++;
            if (typeof c.friction_score === 'number' && !isNaN(c.friction_score)) {
                frictionSum += c.friction_score;
                frictionCount++;
                if (c.friction_score >= 3) highFriction++;
            }
        }
        return {
            count: total,
            unresolvedPct: unresolved / total,
            partialPct: partial / total,
            avgFriction: frictionCount ? frictionSum / frictionCount : 0,
            highFrictionPct: highFriction / total,
        };
    }

    function run({ calls, filterParams }) {
        const filteredCalls = applyFilters(calls, filterParams);
        const kpiData = computeKpis(filteredCalls);
        return { filteredCalls, kpiData };
    }

    window.CallsFilterEngine = { run, buildThemeTree, nodeMetrics };
})();

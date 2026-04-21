// Top-level category tiles. Click a tile to open the category drill-down modal
// (see category-modal.js). Subcategory and qualifier-theme drill levels are
// handled inside the modal, not inline on the page.

(function () {
    'use strict';

    const HOST_ID = 'themeExplorer';

    let sortBy = 'count'; // count | friction | unresolved
    let lastFilteredCalls = [];

    function groupByField(calls, field) {
        const fallback = field === 'category' ? 'Uncategorized' : 'Unspecified';
        const map = new Map();
        for (const c of calls) {
            const k = c[field] || fallback;
            if (!map.has(k)) map.set(k, []);
            map.get(k).push(c);
        }
        return map;
    }

    function metrics(calls) {
        const count = calls.length;
        if (count === 0) return { count: 0, unresolvedPct: 0, partialPct: 0, avgFriction: 0, highFrictionPct: 0, escalationPct: 0 };
        let unresolved = 0;
        let partial = 0;
        let fSum = 0;
        let fCount = 0;
        let high = 0;
        let escalated = 0;
        for (const c of calls) {
            if (c.resolution === 'No') unresolved++;
            else if (c.resolution === 'Partial') partial++;
            if (c.escalation_requested === '1') escalated++;
            if (typeof c.friction_score === 'number' && !isNaN(c.friction_score)) {
                fSum += c.friction_score;
                fCount++;
                if (c.friction_score >= 3) high++;
            }
        }
        return {
            count,
            unresolvedPct: unresolved / count,
            partialPct: partial / count,
            avgFriction: fCount ? fSum / fCount : 0,
            highFrictionPct: high / count,
            escalationPct: escalated / count,
        };
    }

    function frictionTone(avg) {
        if (avg >= 1.95) return 'red';
        if (avg >= 1.05) return 'yellow';
        return 'green';
    }

    function escalationTone(p) {
        if (p > 0.10) return 'red';
        if (p < 0.05) return 'green';
        return 'yellow';
    }

    function unresolvedTone(p) {
        if (p > 0.50) return 'red';
        if (p < 0.20) return 'green';
        return 'yellow';
    }

    function pct(x) { return `${(x * 100).toFixed(1)}%`; }
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
    }

    function renderSortControls(totalCalls) {
        return `
            <div class="flex items-center justify-between mb-4 flex-wrap gap-3">
                <span class="text-xs text-gray-400">Scope: <span class="text-white font-semibold">${totalCalls.toLocaleString()} calls</span></span>
                <div class="flex items-center gap-2">
                    <span class="text-xs text-gray-400">Sort by:</span>
                    ${['count', 'friction', 'unresolved'].map((k) => `
                        <button onclick="window.ThemeExplorer.setSort('${k}')"
                            class="px-2 py-1 rounded text-[11px] font-semibold transition-colors
                                ${sortBy === k ? 'bg-accent-purple text-white' : 'bg-slate-800 text-gray-400 hover:text-white'}">
                            ${k[0].toUpperCase() + k.slice(1)}
                        </button>
                    `).join('')}
                </div>
            </div>
        `;
    }

    function renderCard(name, m, parentCount) {
        const tone = frictionTone(m.avgFriction);
        const frictionBarPct = Math.min(100, (m.avgFriction / 3) * 100);
        const shareOfParent = parentCount > 0 ? m.count / parentCount : 0;
        const safeName = esc(name).replace(/'/g, "\\'");

        return `
            <div class="glass rounded-lg p-4 border border-slate-700/50 hover:border-accent-purple/60 cursor-pointer transition-all hover:-translate-y-0.5"
                onclick="window.CategoryModal && window.CategoryModal.open('${safeName}')">
                <div class="flex items-start justify-between gap-3 mb-3">
                    <h4 class="text-sm font-bold text-white leading-tight">${esc(name)}</h4>
                </div>
                <div class="flex items-baseline gap-2 mb-3">
                    <span class="text-2xl font-extrabold text-white">${m.count.toLocaleString()}</span>
                    <span class="text-[11px] text-gray-500">calls</span>
                </div>
                <div class="space-y-1.5 mb-3">
                    <div>
                        <div class="flex items-center justify-between text-[10px] mb-0.5">
                            <span class="text-gray-400">% of Total</span>
                            <span class="text-accent-blue font-bold">${pct(shareOfParent)}</span>
                        </div>
                        <div class="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                            <div class="h-full bg-accent-blue" style="width: ${(shareOfParent * 100).toFixed(1)}%"></div>
                        </div>
                    </div>
                    <div>
                        <div class="flex items-center justify-between text-[10px] mb-0.5">
                            <span class="text-gray-400">Avg Friction</span>
                            <span class="text-accent-${tone} font-bold">${m.avgFriction.toFixed(2)} / 3</span>
                        </div>
                        <div class="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                            <div class="h-full bg-accent-${tone}" style="width: ${frictionBarPct}%"></div>
                        </div>
                    </div>
                    <div class="flex items-center justify-between text-[10px]">
                        <span class="text-gray-400">Unresolved</span>
                        <span>
                            <span class="text-accent-${unresolvedTone(m.unresolvedPct)} font-bold">${pct(m.unresolvedPct)}</span>
                            <span class="text-gray-500"> · ${pct(m.partialPct)} partial</span>
                        </span>
                    </div>
                    <div class="flex items-center justify-between text-[10px]">
                        <span class="text-gray-400">Escalation Requested</span>
                        <span class="text-accent-${escalationTone(m.escalationPct)} font-bold">${pct(m.escalationPct)}</span>
                    </div>
                </div>
                <div class="flex items-center justify-between pt-2 border-t border-slate-700/50">
                    <span class="text-[11px] text-accent-purple font-bold">Explore</span>
                    <i class="fa-solid fa-arrow-right text-accent-purple text-xs"></i>
                </div>
            </div>
        `;
    }

    function renderCards(groups, parentCount) {
        const entries = Array.from(groups.entries()).map(([name, calls]) => ({
            name, calls, metrics: metrics(calls),
        }));

        entries.sort((a, b) => {
            if (sortBy === 'friction') return b.metrics.avgFriction - a.metrics.avgFriction;
            if (sortBy === 'unresolved') return b.metrics.unresolvedPct - a.metrics.unresolvedPct;
            return b.metrics.count - a.metrics.count;
        });

        if (entries.length === 0) {
            return `<div class="text-gray-500 text-sm text-center py-8">No calls at this scope.</div>`;
        }

        return `
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                ${entries.map((e) => renderCard(e.name, e.metrics, parentCount)).join('')}
            </div>
        `;
    }

    function render(filteredCalls) {
        lastFilteredCalls = filteredCalls || [];
        const host = document.getElementById(HOST_ID);
        if (!host) return;

        const groups = groupByField(lastFilteredCalls, 'category');

        host.innerHTML = `
            <div class="flex items-center justify-between mb-2">
                <div>
                    <p class="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">Theme Explorer</p>
                    <h3 class="text-xl font-extrabold text-white">Why are customers calling?</h3>
                </div>
                <span class="text-[11px] text-gray-500">Click a category to drill down</span>
            </div>
            ${renderSortControls(lastFilteredCalls.length)}
            ${renderCards(groups, lastFilteredCalls.length)}
        `;
    }

    function setSort(k) {
        sortBy = k;
        render(lastFilteredCalls);
    }

    function getLastFilteredCalls() {
        return lastFilteredCalls;
    }

    window.ThemeExplorer = {
        render,
        setSort,
        groupByField,
        metrics,
        frictionTone,
        escalationTone,
        unresolvedTone,
        getLastFilteredCalls,
    };
})();

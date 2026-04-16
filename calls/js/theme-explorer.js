// Hierarchical theme explorer: Category → Subcategory → Qualifier Theme.
// Each node shows count, % of filtered total, avg friction, unresolved %, high-friction %.
// Clicking drills down; at the leaf (Qualifier Theme), clicking shows the calls in that theme.

(function () {
    'use strict';

    const HOST_ID = 'themeExplorer';
    const LEVELS = ['category', 'subcategory', 'qualifier_theme'];
    const LEVEL_LABELS = {
        category: 'Category',
        subcategory: 'Subcategory',
        qualifier_theme: 'Qualifier Theme',
    };

    const nav = {
        category: null,       // e.g. 'After-Sales Support'
        subcategory: null,    // e.g. 'Returns & Refunds'
    };

    let sortBy = 'count'; // count | friction | unresolved
    let lastFilteredCalls = [];

    function currentLevel() {
        if (nav.category == null) return 'category';
        if (nav.subcategory == null) return 'subcategory';
        return 'qualifier_theme';
    }

    function callsAtCurrentScope(calls) {
        let scoped = calls;
        if (nav.category != null) scoped = scoped.filter((c) => (c.category || 'Uncategorized') === nav.category);
        if (nav.subcategory != null) scoped = scoped.filter((c) => (c.subcategory || 'Unspecified') === nav.subcategory);
        return scoped;
    }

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
        if (count === 0) return { count: 0, unresolvedPct: 0, avgFriction: 0, highFrictionPct: 0 };
        let unresolved = 0;
        let fSum = 0;
        let fCount = 0;
        let high = 0;
        for (const c of calls) {
            if (c.resolution === 'No') unresolved++;
            if (typeof c.friction_score === 'number' && !isNaN(c.friction_score)) {
                fSum += c.friction_score;
                fCount++;
                if (c.friction_score >= 2) high++;
            }
        }
        return {
            count,
            unresolvedPct: unresolved / count,
            avgFriction: fCount ? fSum / fCount : 0,
            highFrictionPct: high / count,
        };
    }

    function frictionTone(avg) {
        if (avg >= 1.3) return 'red';
        if (avg >= 0.7) return 'yellow';
        return 'green';
    }

    function pct(x) { return `${(x * 100).toFixed(1)}%`; }
    function esc(s) {
        return String(s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
    }

    function renderBreadcrumb(scopedTotal) {
        const level = currentLevel();
        const crumbs = [
            { label: 'All Categories', onClick: 'window.ThemeExplorer.navReset()', active: level === 'category' },
        ];
        if (nav.category) {
            crumbs.push({ label: nav.category, onClick: 'window.ThemeExplorer.navUp(\'subcategory\')', active: level === 'subcategory' });
        }
        if (nav.subcategory) {
            crumbs.push({ label: nav.subcategory, onClick: null, active: true });
        }

        const items = crumbs.map((c, i) => {
            const cls = c.active ? 'text-white font-bold' : 'text-accent-purple hover:text-white cursor-pointer';
            const sep = i > 0 ? '<i class="fa-solid fa-chevron-right text-gray-600 text-xs mx-2"></i>' : '';
            if (c.onClick && !c.active) {
                return `${sep}<span class="${cls}" onclick="${c.onClick}">${esc(c.label)}</span>`;
            }
            return `${sep}<span class="${cls}">${esc(c.label)}</span>`;
        }).join('');

        return `
            <div class="flex items-center justify-between mb-4 flex-wrap gap-3">
                <div class="flex items-center text-sm">${items}</div>
                <div class="flex items-center gap-2">
                    <span class="text-xs text-gray-400">Scope: <span class="text-white font-semibold">${scopedTotal.toLocaleString()} calls</span></span>
                    <span class="text-gray-600">·</span>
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

    function renderCard(name, m, parentCount, { isLeaf }) {
        const tone = frictionTone(m.avgFriction);
        const frictionBarPct = Math.min(100, (m.avgFriction / 2) * 100);
        const shareOfParent = parentCount > 0 ? m.count / parentCount : 0;
        const clickAttr = isLeaf
            ? `onclick="window.ThemeExplorer.openThemeCalls('${esc(name).replace(/'/g, "\\'")}')"`
            : `onclick="window.ThemeExplorer.drillInto('${esc(name).replace(/'/g, "\\'")}')"`;
        const actionLabel = isLeaf ? 'View calls' : 'Drill in';
        const actionIcon = isLeaf ? 'fa-list' : 'fa-arrow-right';

        return `
            <div class="glass rounded-lg p-4 border border-slate-700/50 hover:border-accent-purple/60 cursor-pointer transition-all hover:-translate-y-0.5" ${clickAttr}>
                <div class="flex items-start justify-between gap-3 mb-3">
                    <h4 class="text-sm font-bold text-white leading-tight">${esc(name)}</h4>
                    <span class="text-[11px] text-gray-400 whitespace-nowrap">${pct(shareOfParent)}</span>
                </div>
                <div class="flex items-baseline gap-2 mb-3">
                    <span class="text-2xl font-extrabold text-white">${m.count.toLocaleString()}</span>
                    <span class="text-[11px] text-gray-500">calls</span>
                </div>
                <div class="space-y-1.5 mb-3">
                    <div>
                        <div class="flex items-center justify-between text-[10px] mb-0.5">
                            <span class="text-gray-400">Avg Friction</span>
                            <span class="text-accent-${tone} font-bold">${m.avgFriction.toFixed(2)} / 2</span>
                        </div>
                        <div class="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                            <div class="h-full bg-accent-${tone}" style="width: ${frictionBarPct}%"></div>
                        </div>
                    </div>
                    <div class="flex items-center justify-between text-[10px]">
                        <span class="text-gray-400">Unresolved</span>
                        <span class="text-accent-red font-bold">${pct(m.unresolvedPct)}</span>
                    </div>
                    <div class="flex items-center justify-between text-[10px]">
                        <span class="text-gray-400">High-Friction</span>
                        <span class="text-accent-yellow font-bold">${pct(m.highFrictionPct)}</span>
                    </div>
                </div>
                <div class="flex items-center justify-between pt-2 border-t border-slate-700/50">
                    <span class="text-[11px] text-accent-purple font-bold">${actionLabel}</span>
                    <i class="fa-solid ${actionIcon} text-accent-purple text-xs"></i>
                </div>
            </div>
        `;
    }

    function renderCards(groups, parentCount, level) {
        const entries = Array.from(groups.entries()).map(([name, calls]) => ({
            name, calls, metrics: metrics(calls),
        }));

        entries.sort((a, b) => {
            if (sortBy === 'friction') return b.metrics.avgFriction - a.metrics.avgFriction;
            if (sortBy === 'unresolved') return b.metrics.unresolvedPct - a.metrics.unresolvedPct;
            return b.metrics.count - a.metrics.count;
        });

        const isLeaf = level === 'qualifier_theme';

        if (entries.length === 0) {
            return `<div class="text-gray-500 text-sm text-center py-8">No calls at this scope.</div>`;
        }

        return `
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                ${entries.map((e) => renderCard(e.name, e.metrics, parentCount, { isLeaf })).join('')}
            </div>
        `;
    }

    function renderThemeCallList(themeName) {
        const scoped = callsAtCurrentScope(lastFilteredCalls)
            .filter((c) => (c.qualifier_theme || 'Unspecified') === themeName);

        const rows = scoped.slice(0, 100).map((c) => `
            <tr class="border-t border-slate-700/50 hover:bg-slate-800/50 cursor-pointer" onclick="window.CallTable && window.CallTable.open('${esc(c.call_id)}')">
                <td class="px-3 py-2 text-[11px] text-gray-400">${esc((c.started_at || '').slice(0, 16).replace('T', ' '))}</td>
                <td class="px-3 py-2 text-xs text-white">${esc(c.intent_action || '')} · ${esc(c.intent_object || '')}</td>
                <td class="px-3 py-2 text-xs">${esc(c.intent_qualifier || '')}</td>
                <td class="px-3 py-2 text-[11px]"><span class="px-1.5 py-0.5 rounded bg-slate-800">${esc(c.sentiment || '—')}</span></td>
                <td class="px-3 py-2 text-[11px] text-center">${c.resolution === 'No' ? '<span class="text-accent-red font-bold">No</span>' : '<span class="text-accent-green">Yes</span>'}</td>
                <td class="px-3 py-2 text-[11px] text-center font-bold">${c.friction_score != null ? c.friction_score : '—'}</td>
            </tr>
        `).join('');

        return `
            <div class="mt-4 glass rounded-lg border border-slate-700/50 overflow-hidden">
                <div class="flex items-center justify-between p-3 bg-slate-900/50 border-b border-slate-700/50">
                    <div>
                        <p class="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">Calls in theme</p>
                        <p class="text-base font-bold text-white">${esc(themeName)} <span class="text-gray-500 font-normal">· ${scoped.length} calls</span></p>
                    </div>
                    <button onclick="window.ThemeExplorer.closeThemeCalls()" class="text-gray-400 hover:text-white text-sm">
                        <i class="fa-solid fa-xmark"></i> Close
                    </button>
                </div>
                <div class="overflow-x-auto max-h-96 overflow-y-auto">
                    <table class="w-full text-left">
                        <thead class="bg-slate-900/80 text-[10px] uppercase tracking-wider text-gray-400 sticky top-0">
                            <tr>
                                <th class="px-3 py-2">Started</th>
                                <th class="px-3 py-2">Intent</th>
                                <th class="px-3 py-2">Qualifier</th>
                                <th class="px-3 py-2">Sentiment</th>
                                <th class="px-3 py-2 text-center">Resolved</th>
                                <th class="px-3 py-2 text-center">Friction</th>
                            </tr>
                        </thead>
                        <tbody>${rows || '<tr><td colspan="6" class="px-3 py-4 text-center text-gray-500 text-sm">No calls.</td></tr>'}</tbody>
                    </table>
                </div>
                ${scoped.length > 100 ? `<div class="px-3 py-2 text-[11px] text-gray-500 bg-slate-900/50 border-t border-slate-700/50">Showing first 100 of ${scoped.length} calls.</div>` : ''}
            </div>
        `;
    }

    let openThemeName = null;

    function render(filteredCalls) {
        lastFilteredCalls = filteredCalls || [];
        const host = document.getElementById(HOST_ID);
        if (!host) return;

        const scoped = callsAtCurrentScope(lastFilteredCalls);
        const level = currentLevel();
        const groups = groupByField(scoped, level);

        const themePanel = openThemeName && level === 'qualifier_theme'
            ? renderThemeCallList(openThemeName)
            : '';

        host.innerHTML = `
            <div class="flex items-center justify-between mb-2">
                <div>
                    <p class="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">Theme Explorer</p>
                    <h3 class="text-xl font-extrabold text-white">Why are customers calling?</h3>
                </div>
                <span class="text-[11px] text-gray-500">Current level: <span class="text-white font-semibold">${LEVEL_LABELS[level]}</span></span>
            </div>
            ${renderBreadcrumb(scoped.length)}
            ${renderCards(groups, scoped.length, level)}
            ${themePanel}
        `;
    }

    function drillInto(name) {
        const level = currentLevel();
        if (level === 'category') nav.category = name;
        else if (level === 'subcategory') nav.subcategory = name;
        openThemeName = null;
        render(lastFilteredCalls);
    }

    function navReset() {
        nav.category = null;
        nav.subcategory = null;
        openThemeName = null;
        render(lastFilteredCalls);
    }

    function navUp(targetLevel) {
        if (targetLevel === 'subcategory') nav.subcategory = null;
        else if (targetLevel === 'category') { nav.category = null; nav.subcategory = null; }
        openThemeName = null;
        render(lastFilteredCalls);
    }

    function setSort(k) {
        sortBy = k;
        render(lastFilteredCalls);
    }

    function openThemeCalls(themeName) {
        openThemeName = themeName;
        render(lastFilteredCalls);
        // Scroll the panel into view.
        setTimeout(() => {
            const host = document.getElementById(HOST_ID);
            host && host.scrollIntoView({ behavior: 'smooth', block: 'end' });
        }, 0);
    }

    function closeThemeCalls() {
        openThemeName = null;
        render(lastFilteredCalls);
    }

    window.ThemeExplorer = {
        render, drillInto, navReset, navUp, setSort, openThemeCalls, closeThemeCalls,
    };
})();

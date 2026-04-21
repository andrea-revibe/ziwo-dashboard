// Category drill-down modal. Opened from theme-explorer category tiles.
// Two-pane layout: left = current drill list (subcategories, then qualifier themes),
// right = paginated call list once a theme is selected.
// Reuses ThemeExplorer.metrics / groupByField / frictionTone and CallTable.open.

(function () {
    'use strict';

    const CONTAINER_ID = 'categoryModalContainer';
    const PAGE_SIZE = 10;

    const state = {
        category: null,
        subcategory: null,   // null → left pane shows subcategories
        theme: null,         // null → right pane shows empty placeholder
        sortBy: 'count',     // count | friction | unresolved
        callPage: 0,
    };

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
    }
    function attrEscape(s) { return esc(s).replace(/'/g, "\\'"); }
    function pct(x) { return `${(x * 100).toFixed(1)}%`; }

    function fmtDate(s) {
        if (!s) return '—';
        return s.slice(0, 16).replace('T', ' ');
    }

    function sentimentTone(s) {
        if (s === 'Satisfied') return 'green';
        if (s === 'Frustrated' || s === 'Angry') return 'red';
        return 'gray';
    }

    function frictionBadge(f) {
        if (f == null) return '<span class="text-gray-500">—</span>';
        const tone = f >= 3 ? 'red' : f >= 1 ? 'yellow' : 'green';
        return `<span class="px-1.5 py-0.5 rounded bg-accent-${tone}/20 text-accent-${tone} font-bold text-[10px]">${f}</span>`;
    }

    function scopedCalls() {
        const all = (window.ThemeExplorer && window.ThemeExplorer.getLastFilteredCalls()) || [];
        return all.filter((c) => (c.category || 'Uncategorized') === state.category);
    }

    function subcategoryCalls() {
        return scopedCalls().filter((c) => (c.subcategory || 'Unspecified') === state.subcategory);
    }

    function themeCalls() {
        return subcategoryCalls()
            .filter((c) => (c.qualifier_theme || 'Unspecified') === state.theme)
            .slice()
            .sort((a, b) => (b.started_at || '').localeCompare(a.started_at || ''));
    }

    // ---------- Left pane ----------

    function leftPaneEntries() {
        const field = state.subcategory == null ? 'subcategory' : 'qualifier_theme';
        const scoped = state.subcategory == null ? scopedCalls() : subcategoryCalls();
        const groups = window.ThemeExplorer.groupByField(scoped, field);
        const entries = Array.from(groups.entries()).map(([name, calls]) => ({
            name,
            metrics: window.ThemeExplorer.metrics(calls),
        }));
        entries.sort((a, b) => {
            if (state.sortBy === 'friction') return b.metrics.avgFriction - a.metrics.avgFriction;
            if (state.sortBy === 'unresolved') return b.metrics.unresolvedPct - a.metrics.unresolvedPct;
            return b.metrics.count - a.metrics.count;
        });
        return { entries, parentCount: scoped.length };
    }

    function renderLeftItem(name, m, parentCount, isSelected) {
        const tone = window.ThemeExplorer.frictionTone(m.avgFriction);
        const escTone = window.ThemeExplorer.escalationTone(m.escalationPct);
        const unresolvedTone = window.ThemeExplorer.unresolvedTone(m.unresolvedPct);
        const frictionBarPct = Math.min(100, (m.avgFriction / 3) * 100);
        const share = parentCount > 0 ? m.count / parentCount : 0;
        const safeName = attrEscape(name);
        const onClick = state.subcategory == null
            ? `window.CategoryModal._selectSubcategory('${safeName}')`
            : `window.CategoryModal._selectTheme('${safeName}')`;
        const selectedCls = isSelected ? 'border-accent-purple bg-slate-800/70' : 'border-slate-700/50 hover:border-accent-purple/60';

        return `
            <div class="glass rounded-lg p-3 border ${selectedCls} cursor-pointer transition-all mb-2" onclick="${onClick}">
                <div class="flex items-start justify-between gap-2 mb-2">
                    <h4 class="text-sm font-bold text-white leading-tight truncate min-w-0" title="${esc(name)}">${esc(name)}</h4>
                    <span class="text-[10px] text-accent-${escTone} font-bold whitespace-nowrap shrink-0" title="Escalation Requested">
                        <i class="fa-solid fa-arrow-up-right-dots mr-0.5"></i>${pct(m.escalationPct)}
                    </span>
                </div>
                <div class="flex items-baseline gap-2 mb-2">
                    <span class="text-lg font-extrabold text-white">${m.count.toLocaleString()}</span>
                    <span class="text-[10px] text-gray-500">calls</span>
                </div>
                <div>
                    <div class="flex items-center justify-between text-[10px] mb-0.5">
                        <span class="text-gray-400">% of Parent</span>
                        <span class="text-accent-blue font-bold">${pct(share)}</span>
                    </div>
                    <div class="h-1.5 bg-slate-800 rounded-full overflow-hidden mb-1.5">
                        <div class="h-full bg-accent-blue" style="width: ${(share * 100).toFixed(1)}%"></div>
                    </div>
                    <div class="flex items-center justify-between text-[10px] mb-0.5">
                        <span class="text-gray-400">Avg Friction</span>
                        <span class="text-accent-${tone} font-bold">${m.avgFriction.toFixed(2)} / 3</span>
                    </div>
                    <div class="h-1.5 bg-slate-800 rounded-full overflow-hidden mb-1.5">
                        <div class="h-full bg-accent-${tone}" style="width: ${frictionBarPct}%"></div>
                    </div>
                    <div class="flex items-center justify-between text-[10px]">
                        <span class="text-gray-400">Unresolved</span>
                        <span>
                            <span class="text-accent-${unresolvedTone} font-bold">${pct(m.unresolvedPct)}</span>
                            <span class="text-gray-500"> · ${pct(m.partialPct)} partial</span>
                        </span>
                    </div>
                </div>
            </div>
        `;
    }

    function renderSortControls() {
        return `
            <div class="flex items-center gap-1 mb-3">
                <span class="text-[10px] text-gray-400 mr-1">Sort:</span>
                ${['count', 'friction', 'unresolved'].map((k) => `
                    <button onclick="window.CategoryModal._setSort('${k}')"
                        class="px-2 py-0.5 rounded text-[10px] font-semibold transition-colors
                            ${state.sortBy === k ? 'bg-accent-purple text-white' : 'bg-slate-800 text-gray-400 hover:text-white'}">
                        ${k[0].toUpperCase() + k.slice(1)}
                    </button>
                `).join('')}
            </div>
        `;
    }

    function renderLeftPane() {
        const { entries, parentCount } = leftPaneEntries();
        const levelLabel = state.subcategory == null ? 'Subcategories' : 'Qualifier Themes';

        const header = state.subcategory == null
            ? `<p class="text-[10px] uppercase tracking-wider text-gray-400 font-semibold mb-1">${levelLabel}</p>`
            : `
                <button onclick="window.CategoryModal._backToSubcategories()"
                    class="text-[11px] text-accent-purple hover:text-white flex items-center gap-1 mb-1">
                    <i class="fa-solid fa-arrow-left"></i> Back to subcategories
                </button>
                <p class="text-[10px] uppercase tracking-wider text-gray-400 font-semibold mb-1">${levelLabel} in <span class="text-gray-300">${esc(state.subcategory)}</span></p>
            `;

        const selectedName = state.subcategory == null ? null : state.theme;
        const list = entries.length === 0
            ? `<div class="text-gray-500 text-sm text-center py-8">No ${levelLabel.toLowerCase()} in scope.</div>`
            : entries.map((e) => renderLeftItem(e.name, e.metrics, parentCount, e.name === selectedName)).join('');

        return `
            <div class="p-4 flex flex-col h-full">
                ${header}
                ${renderSortControls()}
                <div class="overflow-y-auto flex-1 -mr-2 pr-2">${list}</div>
            </div>
        `;
    }

    // ---------- Right pane ----------

    function renderCallRow(c) {
        const esc_id = esc(c.call_id);
        const sentiment = esc(c.sentiment || '—');
        const escalation = c.escalation_requested === '1' ? 'Yes' : c.escalation_requested === '0' ? 'No' : '—';
        const escalationCls = c.escalation_requested === '1' ? 'text-accent-red font-bold' : 'text-gray-400';
        const orderParts = String(c.order_number || '').split(',').map((s) => s.trim()).filter(Boolean);
        const hasOrder = orderParts.length > 0;

        return `
            <div class="glass rounded-lg p-3 border border-slate-700/50 hover:border-accent-purple/60 cursor-pointer transition-all mb-2"
                onclick="window.CallTable && window.CallTable.open('${attrEscape(c.call_id)}')">
                <div class="flex items-center justify-between mb-2">
                    <span class="text-[10px] text-accent-blue font-mono bg-slate-900 px-1.5 py-0.5 rounded">ID: ${esc_id}</span>
                    <span class="text-[11px] text-gray-400">${esc(fmtDate(c.started_at))}</span>
                </div>
                <div class="flex items-center flex-wrap gap-x-4 gap-y-1 text-[11px]">
                    <span><span class="text-gray-500">Sentiment:</span> <span class="text-accent-${sentimentTone(c.sentiment)} font-semibold">${sentiment}</span></span>
                    <span><span class="text-gray-500">Friction:</span> ${frictionBadge(c.friction_score)}</span>
                    <span><span class="text-gray-500">Escalation:</span> <span class="${escalationCls}">${escalation}</span></span>
                    ${hasOrder ? `<span><span class="text-gray-500">${orderParts.length > 1 ? 'Orders' : 'Order'}:</span> ${orderParts.map((p) => `<span class="text-white font-mono mr-1">${esc(p)}</span>`).join('')}</span>` : ''}
                </div>
            </div>
        `;
    }

    function renderRightPane() {
        if (state.theme == null) {
            const msg = state.subcategory == null
                ? 'Select a subcategory to drill into themes.'
                : 'Select a qualifier theme to see its calls.';
            return `
                <div class="p-6 h-full flex flex-col items-center justify-center text-center">
                    <div class="w-14 h-14 bg-slate-800/60 rounded-full flex items-center justify-center text-gray-500 mb-3">
                        <i class="fa-solid fa-hand-pointer text-xl"></i>
                    </div>
                    <p class="text-sm text-gray-400">${msg}</p>
                </div>
            `;
        }

        const calls = themeCalls();
        const shown = Math.min((state.callPage + 1) * PAGE_SIZE, calls.length);
        const slice = calls.slice(0, shown);
        const hasMore = shown < calls.length;

        const rows = slice.length === 0
            ? `<div class="text-gray-500 text-sm text-center py-8">No calls in this theme.</div>`
            : slice.map(renderCallRow).join('');

        return `
            <div class="p-4 flex flex-col h-full">
                <div class="flex items-center justify-between mb-3 gap-3">
                    <div class="min-w-0">
                        <p class="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">Calls</p>
                        <h4 class="text-base font-bold text-white truncate" title="${esc(state.theme)}">${esc(state.theme)}</h4>
                    </div>
                    <div class="flex items-center gap-3 shrink-0">
                        <button onclick="window.CategoryModal._openAI()"
                            class="px-2.5 py-1 rounded bg-accent-blue/10 text-accent-blue border border-accent-blue/30 hover:bg-accent-blue/20 text-[11px] font-bold whitespace-nowrap">
                            <i class="fa-solid fa-wand-magic-sparkles mr-1"></i>AI Insights
                        </button>
                        <span class="text-[11px] text-gray-400 whitespace-nowrap">Showing ${shown.toLocaleString()} of ${calls.length.toLocaleString()}</span>
                    </div>
                </div>
                <div class="overflow-y-auto flex-1 -mr-2 pr-2">
                    ${rows}
                    ${hasMore ? `
                        <button onclick="window.CategoryModal._showMore()"
                            class="w-full mt-2 py-2 rounded bg-slate-800 hover:bg-slate-700 text-accent-purple text-xs font-bold transition-colors">
                            Show ${Math.min(PAGE_SIZE, calls.length - shown)} more
                        </button>
                    ` : ''}
                </div>
            </div>
        `;
    }

    // ---------- Breadcrumb ----------

    function renderBreadcrumb() {
        const crumbs = [];
        crumbs.push(`<span class="text-white font-bold">${esc(state.category)}</span>`);
        if (state.subcategory) {
            crumbs.push(`<i class="fa-solid fa-chevron-right text-gray-600 text-[10px]"></i>`);
            const sc = esc(state.subcategory);
            const subCrumb = state.theme
                ? `<span class="text-accent-purple hover:text-white cursor-pointer" onclick="window.CategoryModal._backToSubcategory()">${sc}</span>`
                : `<span class="text-white font-bold">${sc}</span>`;
            crumbs.push(subCrumb);
        }
        if (state.theme) {
            crumbs.push(`<i class="fa-solid fa-chevron-right text-gray-600 text-[10px]"></i>`);
            crumbs.push(`<span class="text-white font-bold">${esc(state.theme)}</span>`);
        }
        return crumbs.join(' ');
    }

    // ---------- Shell ----------

    function renderShell() {
        return `
            <div id="categoryModalBackdrop" class="fixed inset-0 bg-black/60 z-40" onclick="window.CategoryModal.close()"></div>
            <div id="categoryModal" class="fixed inset-0 z-50 flex items-center justify-center p-6 pointer-events-none">
                <div class="glass rounded-xl max-w-6xl w-full h-[85vh] flex flex-col pointer-events-auto border border-slate-700">
                    <div class="flex items-center justify-between p-4 border-b border-slate-700/50 gap-3">
                        <div class="flex items-center gap-3 min-w-0">
                            <div class="w-10 h-10 bg-accent-purple/20 rounded-lg flex items-center justify-center text-accent-purple shrink-0">
                                <i class="fa-solid fa-layer-group"></i>
                            </div>
                            <div class="min-w-0">
                                <p class="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">Category Drill-down</p>
                                <div class="text-sm flex items-center gap-2 flex-wrap" id="categoryModalBreadcrumb">${renderBreadcrumb()}</div>
                            </div>
                        </div>
                        <button onclick="window.CategoryModal.close()" class="text-gray-400 hover:text-white shrink-0">
                            <i class="fa-solid fa-xmark text-xl"></i>
                        </button>
                    </div>
                    <div class="flex flex-1 min-h-0">
                        <div class="w-1/3 border-r border-slate-700/50 min-h-0" id="categoryModalLeft">${renderLeftPane()}</div>
                        <div class="w-2/3 min-h-0" id="categoryModalRight">${renderRightPane()}</div>
                    </div>
                </div>
            </div>
        `;
    }

    function rerender() {
        const root = document.getElementById(CONTAINER_ID);
        if (!root) return;
        const crumb = document.getElementById('categoryModalBreadcrumb');
        const left = document.getElementById('categoryModalLeft');
        const right = document.getElementById('categoryModalRight');
        if (crumb) crumb.innerHTML = renderBreadcrumb();
        if (left) left.innerHTML = renderLeftPane();
        if (right) right.innerHTML = renderRightPane();
    }

    function onKeydown(e) {
        if (e.key === 'Escape') close();
    }

    function open(categoryName) {
        state.category = categoryName;
        state.subcategory = null;
        state.theme = null;
        state.sortBy = 'count';
        state.callPage = 0;

        close(); // clear any existing
        const container = document.createElement('div');
        container.id = CONTAINER_ID;
        container.innerHTML = renderShell();
        document.body.appendChild(container);
        document.addEventListener('keydown', onKeydown);
    }

    function close() {
        const el = document.getElementById(CONTAINER_ID);
        if (el) el.remove();
        document.removeEventListener('keydown', onKeydown);
    }

    function _selectSubcategory(name) {
        state.subcategory = name;
        state.theme = null;
        state.sortBy = 'count';
        state.callPage = 0;
        rerender();
    }

    function _selectTheme(name) {
        state.theme = name;
        state.callPage = 0;
        rerender();
    }

    function _backToSubcategories() {
        state.subcategory = null;
        state.theme = null;
        state.sortBy = 'count';
        state.callPage = 0;
        rerender();
    }

    function _backToSubcategory() {
        state.theme = null;
        state.callPage = 0;
        rerender();
    }

    function _setSort(k) {
        state.sortBy = k;
        rerender();
    }

    function _showMore() {
        state.callPage += 1;
        rerender();
    }

    function _openAI() {
        if (!state.theme || !window.CallIntelligence) return;
        const calls = themeCalls();
        if (!calls.length) return;
        const filterParams = (window.__callsApp && window.__callsApp.readFilterParams)
            ? window.__callsApp.readFilterParams()
            : {};
        window.CallIntelligence.open(calls, {
            level: 'theme',
            context: {
                category: state.category,
                subcategory: state.subcategory,
                theme: state.theme,
            },
            filterParams,
        });
    }

    window.CategoryModal = {
        open,
        close,
        _selectSubcategory,
        _selectTheme,
        _backToSubcategories,
        _backToSubcategory,
        _setSort,
        _showMore,
        _openAI,
    };
})();

// Paginated filtered-calls table.
// Click a row → open call_view.html in a new tab with the row stashed in localStorage.

(function () {
    'use strict';

    const HOST_ID = 'tableSection';
    const PAGE_SIZE = 50;

    let page = 1;
    let lastCalls = [];
    let searchQuery = '';

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
    }

    function fmtDate(s) {
        if (!s) return '—';
        return s.slice(0, 16).replace('T', ' ');
    }

    function fmtDuration(seconds) {
        if (seconds == null || isNaN(seconds)) return '—';
        const m = Math.floor(seconds / 60);
        const s = Math.round(seconds % 60);
        return `${m}m ${s.toString().padStart(2, '0')}s`;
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

    function openCallDetail(callId) {
        const call = lastCalls.find((c) => c.call_id === callId);
        if (!call) return;
        try {
            localStorage.setItem('current_call_view', JSON.stringify(call));
        } catch (e) {
            console.warn('localStorage failed, call may be too large', e);
        }
        window.open('views/call_view.html', '_blank');
    }

    function onSearchInput(value) {
        searchQuery = String(value || '').trim();
        page = 1;
        draw();
        const input = document.getElementById('callIdSearch');
        if (input) {
            input.focus();
            const v = input.value;
            input.setSelectionRange(v.length, v.length);
        }
    }

    function clearSearch() {
        searchQuery = '';
        page = 1;
        draw();
    }

    function draw() {
        const host = document.getElementById(HOST_ID);
        if (!host) return;

        const q = searchQuery.toLowerCase();
        const visible = q
            ? lastCalls.filter((c) => String(c.call_id || '').toLowerCase().includes(q))
            : lastCalls;

        const total = visible.length;
        const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
        if (page > totalPages) page = totalPages;

        const start = (page - 1) * PAGE_SIZE;
        const slice = visible.slice(start, start + PAGE_SIZE);

        const rows = slice.map((c) => `
            <tr class="border-t border-slate-700/50 hover:bg-slate-800/60 cursor-pointer transition-colors"
                onclick="window.CallTable.open('${esc(c.call_id)}')">
                <td class="px-3 py-2 text-[11px] text-gray-500 font-mono whitespace-nowrap">${esc(c.call_id || '—')}</td>
                <td class="px-3 py-2 text-[11px] text-gray-400 whitespace-nowrap">${esc(fmtDate(c.started_at))}</td>
                <td class="px-3 py-2 text-xs text-white">${esc(c.queue_name || '—')}</td>
                <td class="px-3 py-2 text-xs">
                    <div class="text-white">${esc(c.category || '—')}</div>
                    <div class="text-[10px] text-gray-500">${esc(c.subcategory || '')}</div>
                </td>
                <td class="px-3 py-2 text-xs text-gray-300">${esc(c.qualifier_theme || '—')}</td>
                <td class="px-3 py-2 text-[11px]">
                    <span class="text-accent-${sentimentTone(c.sentiment)}">${esc(c.sentiment || '—')}</span>
                </td>
                <td class="px-3 py-2 text-[11px] text-center">
                    ${c.resolution === 'No'
                        ? '<span class="text-accent-red font-bold">No</span>'
                        : c.resolution === 'Partial' ? '<span class="text-accent-yellow font-bold">Partial</span>'
                        : c.resolution === 'Yes' ? '<span class="text-accent-green">Yes</span>' : '<span class="text-gray-500">—</span>'}
                </td>
                <td class="px-3 py-2 text-center">${frictionBadge(c.friction_score)}</td>
                <td class="px-3 py-2 text-[11px] text-gray-400 whitespace-nowrap">${esc(fmtDuration(c.talk_time))}</td>
            </tr>
        `).join('');

        const pageNav = `
            <div class="flex items-center justify-between px-4 py-3 bg-slate-900/50 border-t border-slate-700/50">
                <span class="text-[11px] text-gray-400">
                    Showing <span class="text-white font-semibold">${total === 0 ? 0 : start + 1}</span>–<span class="text-white font-semibold">${Math.min(start + PAGE_SIZE, total)}</span>
                    of <span class="text-white font-semibold">${total}</span>
                </span>
                <div class="flex items-center gap-2">
                    <button ${page === 1 ? 'disabled' : ''} onclick="window.CallTable.goPage(${page - 1})"
                        class="px-2 py-1 text-[11px] rounded bg-slate-800 text-gray-300 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed">
                        <i class="fa-solid fa-chevron-left"></i>
                    </button>
                    <span class="text-[11px] text-gray-400">Page <span class="text-white font-semibold">${page}</span> / ${totalPages}</span>
                    <button ${page === totalPages ? 'disabled' : ''} onclick="window.CallTable.goPage(${page + 1})"
                        class="px-2 py-1 text-[11px] rounded bg-slate-800 text-gray-300 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed">
                        <i class="fa-solid fa-chevron-right"></i>
                    </button>
                </div>
            </div>
        `;

        const headerRight = searchQuery
            ? `<span class="text-[11px] text-gray-400">${total.toLocaleString()} of ${lastCalls.length.toLocaleString()} match</span>`
            : `<span class="text-[11px] text-gray-500">Click a row for details</span>`;

        const searchValue = esc(searchQuery);
        const clearBtn = searchQuery
            ? `<button onclick="window.CallTable.clearSearch()" title="Clear"
                   class="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 hover:text-white">
                   <i class="fa-solid fa-xmark text-xs"></i>
               </button>`
            : '';

        host.innerHTML = `
            <div class="flex items-center justify-between mb-3 gap-4">
                <div>
                    <p class="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">Filtered Calls</p>
                    <h3 class="text-xl font-extrabold text-white">${lastCalls.length.toLocaleString()} call${lastCalls.length === 1 ? '' : 's'}</h3>
                </div>
                <div class="flex items-center gap-3">
                    <div class="relative">
                        <i class="fa-solid fa-magnifying-glass absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500 text-[11px]"></i>
                        <input id="callIdSearch" type="text" placeholder="Search call ID…" value="${searchValue}"
                            oninput="window.CallTable.onSearchInput(this.value)"
                            class="bg-slate-800 border border-slate-600 rounded-lg pl-7 pr-7 py-1.5 text-xs text-white placeholder-gray-500 w-56 focus:ring-accent-purple focus:border-accent-purple focus:outline-none">
                        ${clearBtn}
                    </div>
                    ${headerRight}
                </div>
            </div>
            <div class="overflow-x-auto rounded-lg border border-slate-700/50">
                <table class="w-full text-left">
                    <thead class="bg-slate-900/80 text-[10px] uppercase tracking-wider text-gray-400">
                        <tr>
                            <th class="px-3 py-2">Call ID</th>
                            <th class="px-3 py-2">Started</th>
                            <th class="px-3 py-2">Queue</th>
                            <th class="px-3 py-2">Category</th>
                            <th class="px-3 py-2">Theme</th>
                            <th class="px-3 py-2">Sentiment</th>
                            <th class="px-3 py-2 text-center">Resolved</th>
                            <th class="px-3 py-2 text-center">Friction</th>
                            <th class="px-3 py-2">Talk</th>
                        </tr>
                    </thead>
                    <tbody>${rows || `<tr><td colspan="9" class="px-3 py-8 text-center text-gray-500 text-sm">${searchQuery ? 'No calls match this search.' : 'No calls match current filters.'}</td></tr>`}</tbody>
                </table>
                ${total > PAGE_SIZE ? pageNav : ''}
            </div>
        `;
    }

    function render(calls) {
        lastCalls = (calls || []).slice().sort((a, b) => {
            const sa = a.started_at || '';
            const sb = b.started_at || '';
            return sb.localeCompare(sa);
        });
        draw();
    }

    function goPage(p) {
        page = p;
        draw();
    }

    function reset() {
        page = 1;
        searchQuery = '';
    }

    window.CallTable = { render, goPage, reset, open: openCallDetail, onSearchInput, clearSearch };
})();

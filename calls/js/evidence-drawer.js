// Evidence drawer — slide-over panel listing the calls behind a clustered "Key Issue" bullet.
//
// Public API:
//   EvidenceDrawer.open({ clusterId, clusterLabel, callIds })
//   EvidenceDrawer.close()
//
// Layout: fixed 420px panel anchored to the right, above the AI modal.
// Rows are sorted by severity (No > Partial > friction=3 > friction=2 > others), then by date desc.
// Click a row → expand in-place with full details. Only one expanded at a time.
// "Open full call view ↗" preserves the existing localStorage + new-tab pattern.

(function () {
    'use strict';

    let expandedCallId = null;
    let currentCalls = [];
    let currentLabel = '';

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        }[m]));
    }

    function fmtDate(s) {
        if (!s) return '—';
        return s.slice(0, 16).replace('T', ' ');
    }

    function severity(c) {
        if (c.resolution === 'No') return 4;
        if (c.resolution === 'Partial') return 3;
        if (c.friction_score === 3) return 2;
        if (c.friction_score === 2) return 1;
        return 0;
    }

    function resolutionPill(r) {
        if (r === 'No') return '<span class="px-1.5 py-0.5 rounded bg-accent-red/20 text-accent-red font-bold text-[10px]">No</span>';
        if (r === 'Partial') return '<span class="px-1.5 py-0.5 rounded bg-accent-yellow/20 text-accent-yellow font-bold text-[10px]">Partial</span>';
        if (r === 'Yes') return '<span class="px-1.5 py-0.5 rounded bg-accent-green/20 text-accent-green font-bold text-[10px]">Yes</span>';
        return '';
    }

    function frictionPill(f) {
        if (f == null || isNaN(f)) return '';
        const tone = f >= 3 ? 'red' : f >= 1 ? 'yellow' : 'green';
        return `<span class="px-1.5 py-0.5 rounded bg-accent-${tone}/20 text-accent-${tone} font-bold text-[10px]">F${f}</span>`;
    }

    function escalationChip(c) {
        if (c.escalation_requested !== '1') return '';
        return '<span class="px-2 py-0.5 rounded bg-accent-purple/20 text-accent-purple font-bold text-[10px]"><i class="fa-solid fa-arrow-up mr-1"></i>Escalated</span>';
    }

    function sentimentChip(s) {
        if (!s) return '';
        let tone = 'gray';
        if (s === 'Satisfied') tone = 'green';
        else if (s === 'Frustrated' || s === 'Angry') tone = 'red';
        else if (s === 'Inquisitive') tone = 'blue';
        return `<span class="px-2 py-0.5 rounded bg-accent-${tone}/20 text-accent-${tone} font-bold text-[10px]">${esc(s)}</span>`;
    }

    function orderChips(c) {
        const raw = String(c.order_number || '').trim();
        if (!raw) return '';
        const ids = raw.split(',').map((s) => s.trim()).filter(Boolean);
        if (!ids.length) return '';
        return ids
            .map((id) => `<span class="px-2 py-0.5 rounded bg-slate-800 text-gray-300 text-[10px] font-mono">#${esc(id)}</span>`)
            .join(' ');
    }

    function expandedHtml(c) {
        const intentTriple = [c.intent_action, c.intent_object, c.intent_qualifier].filter(Boolean).join(' · ');
        const chips = [sentimentChip(c.sentiment), escalationChip(c)].filter(Boolean).join(' ');
        const orders = orderChips(c);
        const partial = c.resolution === 'Partial' && c.partial_reason
            ? `<div><p class="text-[10px] uppercase tracking-wider text-gray-500 font-semibold mb-1">Partial reason</p><p class="text-gray-300">${esc(c.partial_reason)}</p></div>`
            : '';
        const intent = intentTriple
            ? `<div><p class="text-[10px] uppercase tracking-wider text-gray-500 font-semibold mb-1">Intent</p><p class="text-gray-300">${esc(intentTriple)}</p></div>`
            : '';
        return `
            <div class="px-3 pb-3 pt-3 border-t border-slate-700/50 text-xs space-y-3 bg-slate-900/50">
                <div>
                    <p class="text-[10px] uppercase tracking-wider text-gray-500 font-semibold mb-1">Summary</p>
                    <p class="text-gray-300 whitespace-pre-wrap">${esc(c.call_summary || '—')}</p>
                </div>
                ${intent}
                ${partial}
                ${orders ? `<div><p class="text-[10px] uppercase tracking-wider text-gray-500 font-semibold mb-1">Orders</p><div class="flex flex-wrap gap-1">${orders}</div></div>` : ''}
                ${chips ? `<div class="flex flex-wrap gap-1">${chips}</div>` : ''}
                <div class="pt-1">
                    <button class="text-[11px] text-accent-blue hover:text-blue-300 font-bold"
                            onclick="window.EvidenceDrawer._openCallView('${esc(c.call_id)}')">
                        <i class="fa-solid fa-arrow-up-right-from-square mr-1"></i>Open full call view
                    </button>
                </div>
            </div>
        `;
    }

    function rowHtml(c, isExpanded) {
        const preview = (c.call_summary || '').replace(/\s+/g, ' ').trim();
        return `
            <div class="rounded-lg border border-slate-700/50 bg-slate-800/40 overflow-hidden">
                <button class="w-full text-left p-3 hover:bg-slate-800/80 transition-colors"
                        onclick="window.EvidenceDrawer._toggle('${esc(c.call_id)}')">
                    <div class="flex items-center gap-2 text-[10px] text-gray-400 mb-1">
                        <span>${esc(fmtDate(c.started_at))}</span>
                        <span class="text-gray-600">·</span>
                        <span>${esc(c.country || '—')}</span>
                        <span class="text-gray-600">·</span>
                        <span class="truncate max-w-[120px]">${esc(c.queue_name || '—')}</span>
                        <span class="ml-auto flex items-center gap-1">${resolutionPill(c.resolution)} ${frictionPill(c.friction_score)}</span>
                    </div>
                    <p class="text-xs text-gray-300 line-clamp-2">${esc(preview) || '<span class="text-gray-500">No summary</span>'}</p>
                </button>
                ${isExpanded ? expandedHtml(c) : ''}
            </div>
        `;
    }

    function bodyHtml() {
        if (!currentCalls.length) {
            return '<p class="text-gray-400 text-sm py-6 text-center">No calls to show.</p>';
        }
        return currentCalls.map((c) => rowHtml(c, c.call_id === expandedCallId)).join('');
    }

    function shellHtml() {
        return `
            <div id="evidenceDrawerBackdrop" class="fixed inset-0 bg-black/30 z-[60]"
                 onclick="window.EvidenceDrawer.close()"></div>
            <aside id="evidenceDrawer"
                   class="fixed top-0 right-0 bottom-0 w-[420px] max-w-full bg-slate-900 border-l border-slate-700 shadow-2xl z-[61] flex flex-col">
                <div class="p-4 border-b border-slate-700/50 flex items-start justify-between gap-3">
                    <div class="flex-1 min-w-0">
                        <p class="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">Evidence</p>
                        <h3 class="text-sm font-bold text-white truncate">${esc(currentLabel)}</h3>
                        <p class="text-[11px] text-gray-500 mt-0.5">${currentCalls.length.toLocaleString()} call${currentCalls.length === 1 ? '' : 's'}</p>
                    </div>
                    <button onclick="window.EvidenceDrawer.close()" class="text-gray-400 hover:text-white">
                        <i class="fa-solid fa-xmark text-lg"></i>
                    </button>
                </div>
                <div id="evidenceDrawerList" class="flex-1 overflow-y-auto p-3 space-y-2">
                    ${bodyHtml()}
                </div>
            </aside>
        `;
    }

    function rebuildList() {
        const list = document.getElementById('evidenceDrawerList');
        if (list) list.innerHTML = bodyHtml();
    }

    function mount() {
        unmount();
        const container = document.createElement('div');
        container.id = 'evidenceDrawerContainer';
        container.innerHTML = shellHtml();
        document.body.appendChild(container);
        document.addEventListener('keydown', onKeydown);
    }

    function unmount() {
        const el = document.getElementById('evidenceDrawerContainer');
        if (el) el.remove();
        document.removeEventListener('keydown', onKeydown);
    }

    function onKeydown(e) {
        if (e.key === 'Escape') close();
    }

    // ---- Public API ----

    function open(opts) {
        const { clusterLabel, callIds } = opts || {};
        const allCalls = (window.__callsApp && window.__callsApp.state && window.__callsApp.state.calls) || [];
        const byId = new Map();
        for (const c of allCalls) byId.set(String(c.call_id), c);

        const resolved = [];
        for (const id of callIds || []) {
            const c = byId.get(String(id));
            if (c) resolved.push(c);
        }
        resolved.sort((a, b) => {
            const sd = severity(b) - severity(a);
            if (sd !== 0) return sd;
            return String(b.started_at || '').localeCompare(String(a.started_at || ''));
        });

        currentCalls = resolved;
        currentLabel = clusterLabel || 'Evidence';
        expandedCallId = null;
        mount();
    }

    function close() {
        expandedCallId = null;
        currentCalls = [];
        currentLabel = '';
        unmount();
    }

    function _toggle(callId) {
        expandedCallId = expandedCallId === callId ? null : callId;
        rebuildList();
    }

    function _openCallView(callId) {
        const call = currentCalls.find((c) => String(c.call_id) === String(callId));
        if (!call) return;
        try {
            localStorage.setItem('current_call_view', JSON.stringify(call));
        } catch (e) {
            console.warn('localStorage failed, call may be too large', e);
        }
        window.open('views/call_view.html', '_blank');
    }

    window.EvidenceDrawer = { open, close, _toggle, _openCallView };
})();

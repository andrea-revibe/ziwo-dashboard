// Call Intelligence modal — STUB.
// Phase 9: canned output so the interaction surface exists.
// Phase 7+ (follow-up): wire to Gemini like tickets/js/ticket_intelligence.js.

(function () {
    'use strict';

    function buildStubSummary(calls) {
        if (!calls.length) {
            return `_No calls in the current filter — adjust filters and try again._`;
        }

        // Quick top-5 by qualifier_theme so the stub feels grounded in actual data.
        const themeCounts = new Map();
        let unresolved = 0;
        let highFriction = 0;
        for (const c of calls) {
            const t = c.qualifier_theme || 'Unspecified';
            themeCounts.set(t, (themeCounts.get(t) || 0) + 1);
            if (c.resolution === 'No') unresolved++;
            if (c.friction_score >= 2) highFriction++;
        }
        const topThemes = Array.from(themeCounts.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 5)
            .map(([t, n]) => `- **${t}** — ${n} call${n === 1 ? '' : 's'}`)
            .join('\n');

        const pct = (x) => `${(x * 100).toFixed(1)}%`;

        return `
**Executive Summary** _(stub — real Gemini wiring pending)_

Reviewed **${calls.length.toLocaleString()} call${calls.length === 1 ? '' : 's'}** in the current filter. ${pct(unresolved / calls.length)} are unresolved and ${pct(highFriction / calls.length)} carry a friction score of 2.

**Top qualifier themes driving volume:**

${topThemes}

**Risk areas:** placeholder — the real prompt will summarize recurring customer pain points, flag disproportionately high-friction themes, and call out queue-misrouting patterns.

**Recommendations:** placeholder — the real prompt will propose 2–3 concrete ops actions (process fixes, training targets, routing changes) grounded in the highest-friction theme groups.
        `.trim();
    }

    function mdToHtml(md) {
        // Minimal: **bold**, _italic_, headings via ** at start of line, newlines, bullets.
        const lines = md.split(/\r?\n/);
        let html = '';
        let inList = false;
        for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed.startsWith('- ')) {
                if (!inList) { html += '<ul class="list-disc list-inside space-y-1 my-2">'; inList = true; }
                html += `<li>${inlineMd(trimmed.slice(2))}</li>`;
            } else {
                if (inList) { html += '</ul>'; inList = false; }
                if (trimmed === '') html += '<div class="h-2"></div>';
                else html += `<p class="my-1.5">${inlineMd(trimmed)}</p>`;
            }
        }
        if (inList) html += '</ul>';
        return html;
    }

    function inlineMd(s) {
        return s
            .replace(/\*\*(.+?)\*\*/g, '<strong class="text-white">$1</strong>')
            .replace(/_(.+?)_/g, '<em class="text-gray-400">$1</em>');
    }

    function open(calls) {
        const md = buildStubSummary(calls || []);
        const html = `
            <div id="aiModalBackdrop" class="fixed inset-0 bg-black/60 z-40" onclick="window.CallIntelligence.close()"></div>
            <div id="aiModal" class="fixed inset-0 z-50 flex items-center justify-center p-6 pointer-events-none">
                <div class="glass rounded-xl max-w-3xl w-full max-h-[85vh] flex flex-col pointer-events-auto border border-slate-700">
                    <div class="flex items-center justify-between p-5 border-b border-slate-700/50">
                        <div class="flex items-center gap-3">
                            <div class="w-10 h-10 bg-accent-blue/20 rounded-lg flex items-center justify-center text-accent-blue">
                                <i class="fa-solid fa-wand-magic-sparkles"></i>
                            </div>
                            <div>
                                <p class="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">AI Report</p>
                                <h2 class="text-lg font-extrabold text-white">Call Intelligence</h2>
                            </div>
                        </div>
                        <button onclick="window.CallIntelligence.close()" class="text-gray-400 hover:text-white">
                            <i class="fa-solid fa-xmark text-xl"></i>
                        </button>
                    </div>
                    <div class="overflow-y-auto p-6 text-sm text-gray-300 leading-relaxed">
                        ${mdToHtml(md)}
                    </div>
                    <div class="p-4 border-t border-slate-700/50 flex items-center justify-between text-[11px] text-gray-500">
                        <span><i class="fa-solid fa-circle-info mr-1"></i> Stub output. Gemini integration pending.</span>
                        <button onclick="window.CallIntelligence.close()" class="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-gray-300 text-xs font-bold">
                            Close
                        </button>
                    </div>
                </div>
            </div>
        `;
        const container = document.createElement('div');
        container.id = 'aiModalContainer';
        container.innerHTML = html;
        document.body.appendChild(container);
    }

    function close() {
        const el = document.getElementById('aiModalContainer');
        if (el) el.remove();
    }

    window.CallIntelligence = { open, close };
})();

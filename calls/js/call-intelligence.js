// AI-insights modal — orchestrates views (key-entry / loading / result / error).
//
// Public API: CallIntelligence.open(calls, opts)
//   opts.level         'overview' (default) | 'theme'
//   opts.context       { category, subcategory, theme }  — required when level='theme'
//   opts.filterParams  current filter state (required — caller reads from its UI)
//
// Caching lives in ai-cache.js (step 4). This file just orchestrates.

(function () {
    'use strict';

    let currentOpts = null;
    let currentCalls = [];
    let abortController = null;

    // ---- Markdown rendering ----

    function mdToHtml(md) {
        const lines = String(md || '').split(/\r?\n/);
        let html = '';
        let inList = false;
        const flushList = () => { if (inList) { html += '</ul>'; inList = false; } };
        for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
                if (!inList) { html += '<ul class="list-disc list-inside space-y-1 my-2">'; inList = true; }
                html += `<li>${inlineMd(trimmed.slice(2))}</li>`;
            } else {
                flushList();
                if (trimmed === '') html += '<div class="h-2"></div>';
                else if (trimmed.startsWith('### ')) html += `<h4 class="text-sm font-bold text-white mt-3 mb-1.5">${inlineMd(trimmed.slice(4))}</h4>`;
                else if (trimmed.startsWith('## ')) html += `<h3 class="text-base font-bold text-white mt-4 mb-2">${inlineMd(trimmed.slice(3))}</h3>`;
                else if (trimmed.startsWith('# ')) html += `<h2 class="text-lg font-extrabold text-white mt-4 mb-2">${inlineMd(trimmed.slice(2))}</h2>`;
                else html += `<p class="my-1.5">${inlineMd(trimmed)}</p>`;
            }
        }
        flushList();
        return html;
    }

    function inlineMd(s) {
        return s
            .replace(/\*\*(.+?)\*\*/g, '<strong class="text-white">$1</strong>')
            .replace(/_(.+?)_/g, '<em class="text-gray-400">$1</em>');
    }

    // ---- Modal shell ----

    function levelTitle(opts) {
        if (opts && opts.level === 'theme' && opts.context) {
            const { category, theme } = opts.context;
            return `AI Insights — ${theme || category}`;
        }
        return 'Call Intelligence';
    }

    function shellHtml(bodyHtml, footerHtml) {
        const title = levelTitle(currentOpts);
        return `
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
                                <h2 class="text-lg font-extrabold text-white">${title}</h2>
                            </div>
                        </div>
                        <button onclick="window.CallIntelligence.close()" class="text-gray-400 hover:text-white">
                            <i class="fa-solid fa-xmark text-xl"></i>
                        </button>
                    </div>
                    <div id="aiModalBody" class="overflow-y-auto p-6 text-sm text-gray-300 leading-relaxed">
                        ${bodyHtml}
                    </div>
                    <div class="p-4 border-t border-slate-700/50 flex items-center justify-between text-[11px] text-gray-500 gap-4">
                        <div id="aiModalFooterLeft" class="flex-1 flex items-center gap-3">${footerHtml || ''}</div>
                        <button onclick="window.CallIntelligence.close()" class="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-gray-300 text-xs font-bold">
                            Close
                        </button>
                    </div>
                </div>
            </div>
        `;
    }

    function mount(bodyHtml, footerHtml) {
        close();
        const container = document.createElement('div');
        container.id = 'aiModalContainer';
        container.innerHTML = shellHtml(bodyHtml, footerHtml);
        document.body.appendChild(container);
    }

    function setBody(bodyHtml) {
        const el = document.getElementById('aiModalBody');
        if (el) el.innerHTML = bodyHtml;
    }

    function setFooter(footerHtml) {
        const el = document.getElementById('aiModalFooterLeft');
        if (el) el.innerHTML = footerHtml || '';
    }

    // ---- Views ----

    function renderKeyEntry() {
        mount(window.AISettings.renderKeyEntryHtml(), '');
        window.AISettings.attachKeyEntryHandlers(() => {
            renderLoadingAndGenerate();
        });
    }

    function renderLoading(n) {
        const body = `
            <div class="flex flex-col items-center justify-center py-10 text-center">
                <div class="animate-spin rounded-full h-10 w-10 border-t-2 border-b-2 border-accent-blue mb-4"></div>
                <p class="text-sm text-white font-semibold mb-1">Analyzing ${n.toLocaleString()} call${n === 1 ? '' : 's'}…</p>
                <p class="text-xs text-gray-500">Typically 5–15 seconds.</p>
            </div>
        `;
        mount(body, '');
    }

    function renderError(err) {
        const msg = (err && err.message) ? err.message : String(err || 'Unknown error');
        const body = `
            <div class="py-6">
                <div class="flex items-start gap-3 mb-4">
                    <i class="fa-solid fa-triangle-exclamation text-accent-red text-lg mt-0.5"></i>
                    <div>
                        <p class="text-sm font-bold text-white mb-1">Couldn't generate the report</p>
                        <p class="text-xs text-gray-400">${escapeHtml(msg)}</p>
                    </div>
                </div>
                <div class="flex gap-2">
                    <button id="aiRetryBtn" class="px-3 py-1.5 rounded bg-accent-blue hover:bg-blue-600 text-white text-xs font-bold">
                        <i class="fa-solid fa-rotate mr-1"></i>Retry
                    </button>
                    <button id="aiEditKeyBtn" class="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-gray-300 text-xs font-bold">
                        <i class="fa-solid fa-key mr-1"></i>Edit API key
                    </button>
                </div>
            </div>
        `;
        mount(body, '');
        document.getElementById('aiRetryBtn').addEventListener('click', renderLoadingAndGenerate);
        document.getElementById('aiEditKeyBtn').addEventListener('click', () => {
            window.AISettings.clearKey();
            renderKeyEntry();
        });
    }

    function renderResult(markdown, meta) {
        const age = meta && meta.generated_at
            ? window.AICache.formatAge(meta.generated_at)
            : 'just now';
        const nCalls = meta && meta.n_calls != null ? meta.n_calls : currentCalls.length;
        const footer = `
            <span class="text-gray-500">
                <i class="fa-solid fa-circle-check text-accent-green mr-1"></i>
                Generated ${escapeHtml(age)} · ${nCalls.toLocaleString()} call${nCalls === 1 ? '' : 's'}
            </span>
            <button id="aiRegenerateBtn" class="text-gray-400 hover:text-white text-[11px]">
                <i class="fa-solid fa-rotate mr-1"></i>Regenerate
            </button>
            ${window.AISettings.renderKeyControlsHtml()}
        `;
        mount(mdToHtml(markdown), footer);
        document.getElementById('aiRegenerateBtn').addEventListener('click', () => {
            renderLoadingAndGenerate({ bypassCache: true });
        });
        window.AISettings.attachKeyControlsHandlers(() => {
            if (!window.AISettings.hasKey()) renderKeyEntry();
        });
    }

    // ---- Generation ----

    function currentSignature() {
        const filterParams = currentOpts.filterParams || {};
        return window.AIAggregator.filterSignature(
            filterParams,
            currentOpts.level || 'overview',
            currentOpts.context || null,
        );
    }

    async function renderLoadingAndGenerate(genOpts) {
        const bypassCache = !!(genOpts && genOpts.bypassCache);

        if (!currentCalls.length) {
            mount('<p class="text-gray-400 text-sm py-4">No calls in the current filter — adjust filters and try again.</p>', '');
            return;
        }

        const apiKey = window.AISettings.getKey();
        if (!apiKey) { renderKeyEntry(); return; }

        renderLoading(currentCalls.length);

        if (abortController) abortController.abort();
        abortController = new AbortController();

        try {
            const filterParams = currentOpts.filterParams || {};
            const sig = currentSignature();
            let markdown;

            if (currentOpts.level === 'theme') {
                const payload = window.AIAggregator.buildThemePayload(
                    currentCalls, filterParams, currentOpts.context || {}
                );
                markdown = await window.AIGemini.generateTheme(payload, apiKey, {
                    signal: abortController.signal,
                });
            } else {
                const payload = window.AIAggregator.buildOverviewPayload(currentCalls, filterParams);
                markdown = await window.AIGemini.generateOverview(payload, apiKey, {
                    signal: abortController.signal,
                });
            }

            window.AICache.set(sig, {
                markdown,
                n_calls: currentCalls.length,
                filter_snapshot: filterParams,
            });

            renderResult(markdown, { generated_at: new Date().toISOString(), n_calls: currentCalls.length });
        } catch (err) {
            if (err && err.name === 'AbortError') return;
            console.error('AI generation failed', err);
            renderError(err);
        }
    }

    // ---- Utilities ----

    function escapeHtml(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        }[m]));
    }

    // ---- Public API ----

    function open(calls, opts) {
        currentOpts = opts || { level: 'overview' };
        currentCalls = Array.isArray(calls) ? calls : [];

        if (!window.AISettings || !window.AISettings.hasKey()) {
            renderKeyEntry();
            return;
        }

        const cached = window.AICache && window.AICache.get(currentSignature());
        if (cached && cached.markdown) {
            renderResult(cached.markdown, cached);
            return;
        }

        renderLoadingAndGenerate();
    }

    function close() {
        if (abortController) { abortController.abort(); abortController = null; }
        const el = document.getElementById('aiModalContainer');
        if (el) el.remove();
    }

    window.CallIntelligence = { open, close };
})();

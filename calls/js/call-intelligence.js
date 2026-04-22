// AI-insights modal — orchestrates views across two Gemini calls at theme level.
//
// Public API: CallIntelligence.open(calls, opts)
//   opts.level         'overview' (default) | 'theme'
//   opts.context       { category, subcategory, theme }  — required when level='theme'
//   opts.filterParams  current filter state (required — caller reads from its UI)
//
// Theme flow:
//   key-entry? → cache hit? → insufficient-evidence? → clustering → narrating → result
//   clustering errors out → error view
//   narrative errors out after clustering → fallback (raw cluster list + evidence buttons)
//
// Validated clusters are stashed on window.__aiLastClusters keyed by cluster_id so
// EvidenceDrawer can resolve call_ids when a bullet's "▸ N calls" button is clicked.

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

    // Replace [[CID:cl_N]] markers emitted by the narrative prompt with a rendered
    // evidence button. The model's job is to emit the marker in bullet order; JS looks
    // up the cluster (for n + label) and hooks the button to the drawer.
    //
    // Pipeline: CID marker → §§EV§§ placeholder (survives markdown rendering) → HTML button.
    function renderNarrativeMarkdown(md, clusterMap) {
        const transformed = String(md || '').replace(
            /^(\s*[-*]\s+)\[\[CID:(cl_\d+)\]\]\s*(.+)$/gm,
            (_, bullet, cid, rest) => `${bullet}${rest} §§EV:${cid}§§`,
        );
        let html = mdToHtml(transformed);
        html = html.replace(/§§EV:(cl_\d+)§§/g, (_, cid) => {
            const c = (clusterMap || {})[cid];
            if (!c) return '';
            const label = `▸ ${c.n.toLocaleString()} call${c.n === 1 ? '' : 's'}`;
            return `<button class="ai-evidence-btn ml-1 inline-flex items-center px-1.5 py-0.5 rounded text-[11px] text-accent-blue hover:bg-accent-blue/10 font-bold align-baseline" data-cluster-id="${cid}">${label}</button>`;
        });
        return html;
    }

    function attachEvidenceHandlers() {
        const btns = document.querySelectorAll('.ai-evidence-btn');
        btns.forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const cid = btn.getAttribute('data-cluster-id');
                const cluster = (window.__aiLastClusters || {})[cid];
                if (!cluster || !window.EvidenceDrawer) return;
                window.EvidenceDrawer.open({
                    clusterId: cid,
                    clusterLabel: cluster.label,
                    callIds: cluster.call_ids,
                });
            });
        });
    }

    function stashClusters(clusters) {
        const map = {};
        for (const c of (clusters || [])) map[c.cluster_id] = c;
        window.__aiLastClusters = map;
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
        unmountModal();
        const container = document.createElement('div');
        container.id = 'aiModalContainer';
        container.innerHTML = shellHtml(bodyHtml, footerHtml);
        document.body.appendChild(container);
    }

    function unmountModal() {
        const el = document.getElementById('aiModalContainer');
        if (el) el.remove();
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
            runGeneration();
        });
    }

    function loadingView(label, sublabel) {
        return `
            <div class="flex flex-col items-center justify-center py-10 text-center">
                <div class="animate-spin rounded-full h-10 w-10 border-t-2 border-b-2 border-accent-blue mb-4"></div>
                <p class="text-sm text-white font-semibold mb-1">${label}</p>
                <p class="text-xs text-gray-500">${sublabel}</p>
            </div>
        `;
    }

    function renderLoadingStage(label, sublabel) {
        const body = loadingView(label, sublabel);
        if (document.getElementById('aiModalBody')) {
            setBody(body);
            setFooter('');
        } else {
            mount(body, '');
        }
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
        document.getElementById('aiRetryBtn').addEventListener('click', runGeneration);
        document.getElementById('aiEditKeyBtn').addEventListener('click', () => {
            window.AISettings.clearKey();
            renderKeyEntry();
        });
    }

    function renderInsufficientEvidence(reason) {
        const kpis = window.AIAggregator.baseMetrics(currentCalls);
        const ctx = (currentOpts && currentOpts.context) || {};
        const header = `
            <div class="mb-4 pb-3 border-b border-slate-700/50">
                <p class="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">${escapeHtml(ctx.category || '')} · ${escapeHtml(ctx.subcategory || '')}</p>
                <h3 class="text-base font-bold text-white">${escapeHtml(ctx.theme || '')}</h3>
                <p class="text-[11px] text-gray-500 mt-1">${kpis.n.toLocaleString()} call${kpis.n === 1 ? '' : 's'} in this theme</p>
            </div>
        `;
        const kpiGrid = `
            <div class="grid grid-cols-4 gap-3 mb-5">
                ${kpiTile('Unresolved', `${(kpis.unresolved_pct * 100).toFixed(1)}%`)}
                ${kpiTile('Partial', `${(kpis.partial_pct * 100).toFixed(1)}%`)}
                ${kpiTile('Avg friction', kpis.avg_friction.toFixed(2))}
                ${kpiTile('Escalation', `${(kpis.escalation_pct * 100).toFixed(1)}%`)}
            </div>
        `;
        const explain = reason === 'no-clusters'
            ? 'No recurring issue pattern reached the minimum of 10 calls needed to be reported as evidence-backed.'
            : 'Fewer than 10 calls in this theme have poor resolution (No / Partial) or friction ≥2. Key-issue extraction requires more evidence.';
        const body = `
            ${header}
            ${kpiGrid}
            <div class="flex items-start gap-3 p-4 rounded-lg bg-slate-800/50 border border-slate-700/50">
                <i class="fa-solid fa-circle-info text-accent-yellow text-lg mt-0.5"></i>
                <div>
                    <p class="text-sm font-bold text-white mb-1">Insufficient evidence</p>
                    <p class="text-xs text-gray-400">${escapeHtml(explain)}</p>
                </div>
            </div>
        `;
        mount(body, '');
    }

    function kpiTile(label, value) {
        return `
            <div class="rounded-lg bg-slate-800/40 border border-slate-700/50 p-3">
                <p class="text-[10px] uppercase tracking-wider text-gray-500 font-semibold">${escapeHtml(label)}</p>
                <p class="text-lg font-extrabold text-white mt-0.5">${escapeHtml(value)}</p>
            </div>
        `;
    }

    function renderResult(markdown, meta) {
        stashClusters(meta && meta.clusters);
        const age = meta && meta.generated_at
            ? window.AICache.formatAge(meta.generated_at)
            : 'just now';
        const nCalls = meta && meta.n_calls != null ? meta.n_calls : currentCalls.length;
        const clusterMap = window.__aiLastClusters || {};
        const html = renderNarrativeMarkdown(markdown, clusterMap);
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
        mount(html, footer);
        attachEvidenceHandlers();
        document.getElementById('aiRegenerateBtn').addEventListener('click', () => {
            runGeneration({ bypassCache: true });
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

    async function runGeneration(genOpts) {
        if (!currentCalls.length) {
            mount('<p class="text-gray-400 text-sm py-4">No calls in the current filter — adjust filters and try again.</p>', '');
            return;
        }

        const apiKey = window.AISettings.getKey();
        if (!apiKey) { renderKeyEntry(); return; }

        if (abortController) abortController.abort();
        abortController = new AbortController();

        try {
            if (currentOpts.level === 'theme') {
                await runThemeGeneration(apiKey, genOpts || {});
            } else {
                await runOverviewGeneration(apiKey);
            }
        } catch (err) {
            if (err && err.name === 'AbortError') return;
            console.error('AI generation failed', err);
            renderError(err);
        }
    }

    async function runOverviewGeneration(apiKey) {
        renderLoadingStage(`Analyzing ${currentCalls.length.toLocaleString()} calls…`, 'Typically 5–15 seconds.');

        const filterParams = currentOpts.filterParams || {};
        const payload = window.AIAggregator.buildOverviewPayload(currentCalls, filterParams);
        const markdown = await window.AIGemini.generateOverview(payload, apiKey, {
            signal: abortController.signal,
        });

        const sig = currentSignature();
        window.AICache.set(sig, {
            markdown,
            n_calls: currentCalls.length,
            filter_snapshot: filterParams,
            clusters: null,
        });

        renderResult(markdown, {
            generated_at: new Date().toISOString(),
            n_calls: currentCalls.length,
            clusters: null,
        });
    }

    async function runThemeGeneration(apiKey, _genOpts) {
        const filterParams = currentOpts.filterParams || {};
        const context = currentOpts.context || {};

        // Stage 0: pool check.
        const { pool, poolSize, skipReason } = window.AIAggregator.buildProblemPool(currentCalls);
        if (skipReason === 'insufficient-evidence') {
            renderInsufficientEvidence('insufficient-pool');
            return;
        }

        // Stage 1: clustering.
        renderLoadingStage('Finding recurring issues…', `Analyzing ${pool.length.toLocaleString()} of ${poolSize.toLocaleString()} calls with resolution or friction signals.`);
        const clusterPayload = window.AIClustering.buildClusterPayload(pool, context);
        const clusterResp = await window.AIGemini.clusterProblemPool(clusterPayload, apiKey, {
            signal: abortController.signal,
        });
        const validated = window.AIClustering.validateClusters(clusterResp && clusterResp.clusters, pool);

        if (!validated.length) {
            renderInsufficientEvidence('no-clusters');
            return;
        }

        // Stage 2: narrative.
        renderLoadingStage('Writing report…', `${validated.length} cluster${validated.length === 1 ? '' : 's'} identified.`);
        const themeKpis = window.AIAggregator.baseMetrics(currentCalls);
        const narrativePayload = window.AIClustering.buildNarrativePayload(validated, context, filterParams, themeKpis);

        let markdown;
        try {
            markdown = await window.AIGemini.generateThemeNarrative(narrativePayload, apiKey, {
                signal: abortController.signal,
            });
        } catch (err) {
            if (err && err.name === 'AbortError') return;
            console.warn('Narrative call failed; falling back to cluster list.', err);
            renderFallback(validated, context, themeKpis);
            return;
        }

        const sig = currentSignature();
        window.AICache.set(sig, {
            markdown,
            n_calls: currentCalls.length,
            filter_snapshot: filterParams,
            clusters: validated,
        });

        renderResult(markdown, {
            generated_at: new Date().toISOString(),
            n_calls: currentCalls.length,
            clusters: validated,
        });
    }

    function renderFallback(clusters, context, kpis) {
        stashClusters(clusters);
        const header = `
            <div class="mb-4 pb-3 border-b border-slate-700/50">
                <p class="text-[10px] uppercase tracking-wider text-gray-400 font-semibold">${escapeHtml(context.category || '')} · ${escapeHtml(context.subcategory || '')}</p>
                <h3 class="text-base font-bold text-white">${escapeHtml(context.theme || '')}</h3>
                <p class="text-[11px] text-gray-500 mt-1">${kpis.n.toLocaleString()} call${kpis.n === 1 ? '' : 's'} · ${clusters.length} cluster${clusters.length === 1 ? '' : 's'}</p>
            </div>
        `;
        const notice = `
            <div class="flex items-start gap-3 p-3 mb-5 rounded-lg bg-slate-800/50 border border-slate-700/50">
                <i class="fa-solid fa-triangle-exclamation text-accent-yellow text-sm mt-0.5"></i>
                <p class="text-[11px] text-gray-400">Narrative generation failed — showing raw cluster data. Click "Regenerate" to try again.</p>
            </div>
        `;
        const md = clusters
            .map((c) => `- [[CID:${c.cluster_id}]] **${c.label}** — ${c.definition || `${c.n} calls in this cluster.`}`)
            .join('\n');
        const clusterHtml = renderNarrativeMarkdown(`## Key Issues\n${md}`, window.__aiLastClusters);
        const footer = `
            <span class="text-gray-500">
                <i class="fa-solid fa-triangle-exclamation text-accent-yellow mr-1"></i>
                Fallback · ${kpis.n.toLocaleString()} call${kpis.n === 1 ? '' : 's'}
            </span>
            <button id="aiRegenerateBtn" class="text-gray-400 hover:text-white text-[11px]">
                <i class="fa-solid fa-rotate mr-1"></i>Regenerate
            </button>
        `;
        mount(header + notice + clusterHtml, footer);
        attachEvidenceHandlers();
        document.getElementById('aiRegenerateBtn').addEventListener('click', () => {
            runGeneration({ bypassCache: true });
        });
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

        runGeneration();
    }

    function close() {
        if (abortController) { abortController.abort(); abortController = null; }
        // Drawer lives above the modal; close it too so we don't orphan it.
        if (window.EvidenceDrawer) window.EvidenceDrawer.close();
        unmountModal();
    }

    window.CallIntelligence = { open, close };
})();

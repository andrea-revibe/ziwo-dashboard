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
    // Drill calls have their own abort controller so a drill mid-flight gets cancelled
    // when the modal closes, but does not interfere with the main report generation.
    let drillAbortController = null;
    // Cached-report state so the Drill-deeper click can access the current cluster set
    // without re-parsing the DOM or re-hitting Gemini's clustering call.
    let currentClusters = [];
    let currentSubclusters = {}; // parent cluster_id → [subs]
    // Taxonomy-mode 'other' bucket (unclassified calls). Rendered as a chip, not a narrative bullet.
    let currentOtherCluster = null;
    // Taxonomy buckets below the narrative threshold (1–4 calls). Rendered as chips for
    // visibility — pre/post comparison needs to see shrinking buckets, not hide them.
    let currentSparseClusters = [];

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

    // Narrative rendering: parse Gemini's markdown into sections, then render Key Issues
    // as structured cluster cards (with stat chips, partial-reason chips, drill button,
    // sub-cluster container). Other sections stay as plain markdown.
    //
    // In taxonomy mode, the 'other' (unclassified) bucket is rendered as a small chip
    // right after the Context section — no narrative bullet for it.
    //
    // Subclusters, if present for a parent, are rendered inline on initial draw so cache
    // hits restore the drilled state.
    function renderNarrativeReport(md, clusters, subclustersByParent, otherCluster, sparseClusters) {
        const sections = parseSections(String(md || ''));
        const clusterMap = {};
        for (const c of (clusters || [])) clusterMap[c.cluster_id] = c;
        const sparseTotal = (sparseClusters || []).reduce((s, c) => s + (c.n || 0), 0);
        const poolSize =
            (clusters || []).reduce((s, c) => s + (c.n || 0), 0)
            + (otherCluster ? otherCluster.n : 0)
            + sparseTotal;

        const parts = [];
        let coverageRendered = false;
        for (const section of sections) {
            if (!section.heading && !section.body.trim()) continue;
            if (!section.heading) {
                parts.push(mdToHtml(section.body));
                continue;
            }
            if (/^key issues$/i.test(section.heading)) {
                if (!coverageRendered) {
                    parts.push(renderCoverageStrip(otherCluster, sparseClusters));
                    coverageRendered = true;
                }
                parts.push(renderKeyIssuesSection(section.body, clusterMap, subclustersByParent || {}, poolSize));
            } else {
                parts.push(`<h3 class="text-base font-bold text-white mt-4 mb-2">${escapeHtml(section.heading)}</h3>${mdToHtml(section.body)}`);
                if (/^context$/i.test(section.heading)) {
                    parts.push(renderCoverageStrip(otherCluster, sparseClusters));
                    coverageRendered = true;
                }
            }
        }
        return parts.join('');
    }

    // Coverage strip: "Unclassified" chip (for 'other' bucket) + "Below threshold" chips
    // (for 1–4-call buckets). Both feed into the evidence drawer on click. Kept visible
    // even at 0 count for sparse buckets that ARE defined in the taxonomy but currently
    // have no calls — those never reach here (validator only emits buckets with n≥1),
    // but showing shrinkage to 1 is exactly the pre/post-comparison signal we want.
    function renderCoverageStrip(otherCluster, sparseClusters) {
        const chips = [];
        if (otherCluster && otherCluster.n) {
            chips.push(`
                <button class="ai-evidence-btn inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800/60 border border-slate-700/50 text-[11px] text-gray-300 hover:bg-slate-700 font-bold"
                        data-cluster-id="${otherCluster.cluster_id}"
                        title="Calls that didn't match any mechanism bucket. If this count stays high, consider adding a taxonomy label for the missing pattern.">
                    <i class="fa-solid fa-circle-question text-gray-500"></i>
                    Unclassified · ${otherCluster.n.toLocaleString()}
                </button>
            `);
        }
        for (const sc of (sparseClusters || [])) {
            if (!sc || !sc.n) continue;
            chips.push(`
                <button class="ai-evidence-btn inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800/40 border border-slate-700/30 text-[11px] text-gray-400 hover:bg-slate-700 font-bold"
                        data-cluster-id="${sc.cluster_id}"
                        title="Below the ${window.AIClustering.MIN_TAXONOMY_CLUSTER_CALLS}-call narrative threshold — shown here so shrinking buckets stay visible for pre/post comparison.">
                    ${escapeHtml(sc.label)} · ${sc.n}
                </button>
            `);
        }
        if (!chips.length) return '';
        return `
            <div class="flex items-center gap-2 flex-wrap my-3">
                <span class="text-[10px] uppercase tracking-wider text-gray-500 font-semibold">Coverage:</span>
                ${chips.join('')}
            </div>
        `;
    }

    function parseSections(md) {
        const out = [];
        let current = { heading: null, body: '' };
        const buf = [];
        const flush = () => {
            current.body = buf.join('\n');
            out.push(current);
            buf.length = 0;
        };
        for (const line of md.split(/\r?\n/)) {
            const m = line.match(/^##\s+(.+)$/);
            if (m) {
                if (current.heading !== null || buf.length) flush();
                current = { heading: m[1].trim(), body: '' };
            } else {
                buf.push(line);
            }
        }
        flush();
        return out;
    }

    function renderKeyIssuesSection(body, clusterMap, subclustersByParent, poolSize) {
        // Cluster IDs take two forms in this codebase:
        //   - `cl_N`        (free-form clustering)
        //   - `tax_<slug>`  (taxonomy-mode, e.g. tax_processing_delay)
        // A prior version of this regex only matched `cl_\d+`, which caused the ENTIRE
        // Key Issues section to disappear silently in taxonomy mode. Accept any id shape.
        const CID_RE = /^\s*[-*]\s+\[\[CID:([A-Za-z0-9_\-]+)\]\]\s*(.+)$/;

        const cards = [];
        const unmatched = [];
        for (const line of body.split(/\r?\n/)) {
            if (!/^\s*[-*]\s+/.test(line)) continue;
            const m = line.match(CID_RE);
            if (!m) {
                unmatched.push(line);
                continue;
            }
            const [, cid, rest] = m;
            const cluster = clusterMap[cid];
            if (!cluster) {
                console.warn('[AI] Key Issues bullet references unknown cluster id', cid);
                unmatched.push(line);
                continue;
            }
            const subs = Array.isArray(subclustersByParent[cid]) ? subclustersByParent[cid] : null;
            cards.push(renderClusterCard(cluster, rest, subs, poolSize));
        }

        if (!cards.length && !unmatched.length) return '';

        // Defensive fallback: if the model emitted bullets we couldn't pair with clusters,
        // render them as plain markdown under a warning so nothing disappears silently.
        const fallbackHtml = unmatched.length
            ? `<div class="rounded-lg bg-accent-yellow/10 border border-accent-yellow/30 p-3 text-[11px] text-gray-300 space-y-1">
                   <p class="font-bold text-accent-yellow"><i class="fa-solid fa-triangle-exclamation mr-1"></i>Some bullets couldn't be matched to clusters</p>
                   ${mdToHtml(unmatched.join('\n'))}
               </div>`
            : '';

        return `<h3 class="text-base font-bold text-white mt-4 mb-3">Key Issues</h3><div class="space-y-3">${cards.join('')}${fallbackHtml}</div>`;
    }

    function renderClusterCard(cluster, narrativeText, subs, poolSize) {
        const cid = cluster.cluster_id;
        const context = (currentOpts && currentOpts.context) || {};
        const themeTaxonomy = window.AIClustering.getThemeTaxonomy(context.theme || '');
        const isTaxonomyParent = !!cluster.taxonomy_id;
        // Drill uses exploratory mode when: (a) we're already inside a taxonomy bucket (top
        // level IS the taxonomy, so drill finds sub-patterns), or (b) no taxonomy exists.
        const drillIsExploratory = isTaxonomyParent || !themeTaxonomy;
        const canDrill = cluster.n >= window.AIClustering.DRILL_MIN_PARENT_CALLS;
        const evidenceBtn = `<button class="ai-evidence-btn flex-shrink-0 px-2 py-1 rounded text-[11px] text-accent-blue hover:bg-accent-blue/10 font-bold self-start" data-cluster-id="${cid}">▸ ${cluster.n.toLocaleString()} call${cluster.n === 1 ? '' : 's'}</button>`;

        const chips = renderStatChips(cluster, poolSize);
        const reasonChips = renderPartialReasonChips(cluster.top_partial_reasons);
        const drillBtn = canDrill ? renderDrillButton(cid, !drillIsExploratory, !!subs) : '';
        const subsHtml = subs ? renderSubRowsHtml(subs, cluster, drillIsExploratory) : '';

        return `
            <div class="rounded-lg border border-slate-700/50 bg-slate-800/30 p-3" data-ai-cluster-card="${cid}">
                <div class="flex items-start gap-3">
                    <p class="flex-1 text-sm text-gray-300 leading-relaxed">${inlineMd(narrativeText)}</p>
                    ${evidenceBtn}
                </div>
                <div class="mt-2 flex flex-wrap gap-1.5">${chips}</div>
                ${reasonChips ? `<div class="mt-1.5 flex flex-wrap gap-1.5">${reasonChips}</div>` : ''}
                ${drillBtn}
                <div class="ai-subs-container mt-2" id="aiSubs-${cid}">${subsHtml}</div>
            </div>
        `;
    }

    function frictionTone(f) {
        if (f == null) return 'gray';
        if (f < 1.05) return 'green';
        if (f < 1.95) return 'yellow';
        return 'red';
    }
    function escalationTone(p) {
        if (p == null) return 'gray';
        if (p < 0.05) return 'green';
        if (p <= 0.10) return 'yellow';
        return 'red';
    }
    function unresolvedTone(p) {
        if (p == null) return 'gray';
        if (p < 0.20) return 'green';
        if (p <= 0.50) return 'yellow';
        return 'red';
    }

    function chipHtml(tone, text) {
        return `<span class="px-1.5 py-0.5 rounded bg-accent-${tone}/15 text-accent-${tone} text-[10px] font-bold">${text}</span>`;
    }
    function grayChipHtml(text) {
        return `<span class="px-1.5 py-0.5 rounded bg-slate-700/60 text-gray-300 text-[10px] font-bold">${text}</span>`;
    }

    function resolutionMixChip(mix) {
        if (!mix) return '';
        const parts = [];
        const order = ['No', 'Partial', 'Yes'];
        const toneByKey = { No: 'red', Partial: 'yellow', Yes: 'green' };
        for (const k of order) {
            const p = mix[k] || 0;
            if (p < 0.01) continue;
            parts.push(`<span class="text-accent-${toneByKey[k]}">${Math.round(p * 100)}% ${k}</span>`);
        }
        if (!parts.length) return '';
        return `<span class="px-1.5 py-0.5 rounded bg-slate-700/60 text-[10px] font-bold">${parts.join(' · ')}</span>`;
    }

    function renderStatChips(cluster, poolSize) {
        const fr = cluster.avg_friction;
        const ep = cluster.escalation_pct;
        const share = poolSize > 0 ? cluster.n / poolSize : 0;
        const chips = [
            chipHtml(frictionTone(fr), `friction ${Number(fr).toFixed(2)}`),
            grayChipHtml(`${(share * 100).toFixed(1)}% of pool`),
            chipHtml(escalationTone(ep), `esc ${(ep * 100).toFixed(1)}%`),
            resolutionMixChip(cluster.resolution_mix),
        ];
        return chips.filter(Boolean).join('');
    }

    function renderSubclusterStatChips(stats) {
        if (!stats) return '';
        const fr = stats.avg_friction;
        const ep = stats.escalation_pct;
        const share = stats.share_pct || 0;
        const chips = [
            chipHtml(frictionTone(fr), `friction ${Number(fr).toFixed(2)}`),
            grayChipHtml(`${(share * 100).toFixed(1)}% of parent`),
            chipHtml(escalationTone(ep), `esc ${(ep * 100).toFixed(1)}%`),
            resolutionMixChip(stats.resolution_mix),
        ];
        return chips.filter(Boolean).join('');
    }

    function renderPartialReasonChips(reasons) {
        if (!Array.isArray(reasons) || !reasons.length) return '';
        return reasons.map((r) => {
            const tag = r.n > 1 ? `<span class="text-gray-500 ml-1">×${r.n}</span>` : '';
            return `<span class="px-1.5 py-0.5 rounded bg-slate-800/80 text-gray-400 text-[10px] italic border border-slate-700/50">“${escapeHtml(r.reason)}”${tag}</span>`;
        }).join('');
    }

    function renderDrillButton(cid, hasTaxonomy, alreadyDrilled) {
        const redo = alreadyDrilled;
        const tooltip = hasTaxonomy
            ? 'Break this bucket into mechanism sub-clusters (taxonomy-based, stable across runs).'
            : 'Explore sub-patterns within this bucket. No taxonomy defined for this theme — labels are generated by the model and are NOT stable across runs.';
        const label = redo
            ? (hasTaxonomy ? 'Re-run drill' : 'Re-run exploratory drill')
            : (hasTaxonomy ? '▸ Drill deeper' : '▸ Drill deeper (exploratory)');
        const tone = hasTaxonomy ? 'accent-blue' : 'accent-yellow';
        return `
            <div class="mt-2.5">
                <button class="ai-drill-btn text-[11px] px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-${tone} font-bold border border-slate-700/50"
                        data-cluster-id="${cid}" title="${escapeHtml(tooltip)}">
                    ${label}
                </button>
            </div>
        `;
    }

    function renderSubRowsHtml(subs, parentCluster, isExploratory) {
        if (!Array.isArray(subs) || !subs.length) {
            return `<p class="text-[11px] text-gray-500 py-2">No sub-patterns met the minimum ${window.AIClustering.MIN_SUBCLUSTER_CALLS}-call threshold.</p>`;
        }
        const warning = isExploratory
            ? `<div class="flex items-start gap-2 px-2 py-1.5 mb-2 rounded bg-accent-yellow/10 border border-accent-yellow/30">
                   <i class="fa-solid fa-triangle-exclamation text-accent-yellow text-[11px] mt-0.5"></i>
                   <p class="text-[10px] text-gray-300"><strong class="text-accent-yellow">Exploratory drill</strong> — no taxonomy defined for this theme. Labels are generated by the model and may shift between runs; not suitable for pre/post-project comparison.</p>
               </div>`
            : '';
        const rows = subs.map((s) => renderSubRowCard(s, parentCluster)).join('');
        return `<div class="mt-2 pl-3 border-l-2 border-slate-700/50 space-y-2">${warning}${rows}</div>`;
    }

    function renderSubRowCard(sub, parentCluster) {
        const reasonChips = renderPartialReasonChips(sub.stats && sub.stats.top_partial_reasons);
        const statChips = renderSubclusterStatChips(sub.stats);
        const evidenceBtn = `<button class="ai-evidence-btn flex-shrink-0 px-2 py-0.5 rounded text-[11px] text-accent-blue hover:bg-accent-blue/10 font-bold self-start" data-cluster-id="${sub.sub_id}">▸ ${sub.stats.n.toLocaleString()} call${sub.stats.n === 1 ? '' : 's'}</button>`;
        const definition = sub.definition
            ? `<p class="text-[11px] text-gray-500 mt-0.5">${escapeHtml(sub.definition)}</p>`
            : '';
        return `
            <div class="rounded-lg bg-slate-900/50 border border-slate-700/30 p-2.5">
                <div class="flex items-start gap-3">
                    <div class="flex-1 min-w-0">
                        <p class="text-[13px] font-bold text-white">${escapeHtml(sub.label)}</p>
                        ${definition}
                    </div>
                    ${evidenceBtn}
                </div>
                <div class="mt-1.5 flex flex-wrap gap-1.5">${statChips}</div>
                ${reasonChips ? `<div class="mt-1 flex flex-wrap gap-1.5">${reasonChips}</div>` : ''}
            </div>
        `;
    }

    function attachEvidenceHandlers() {
        const btns = document.querySelectorAll('.ai-evidence-btn');
        btns.forEach((btn) => {
            if (btn.dataset.handlerAttached === '1') return;
            btn.dataset.handlerAttached = '1';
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

    function attachDrillHandlers() {
        const btns = document.querySelectorAll('.ai-drill-btn');
        btns.forEach((btn) => {
            if (btn.dataset.handlerAttached === '1') return;
            btn.dataset.handlerAttached = '1';
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const cid = btn.getAttribute('data-cluster-id');
                handleDrillClick(cid, btn);
            });
        });
    }

    async function handleDrillClick(cid, btn) {
        const parent = currentClusters.find((c) => c.cluster_id === cid);
        if (!parent) return;
        const apiKey = window.AISettings.getKey();
        if (!apiKey) { renderKeyEntry(); return; }

        const context = (currentOpts && currentOpts.context) || {};
        const themeTaxonomy = window.AIClustering.getThemeTaxonomy(context.theme || '');
        const isTaxonomyParent = !!parent.taxonomy_id;
        // Same rule as renderClusterCard: drill is exploratory when parent IS a taxonomy
        // bucket (taxonomy already consumed at top level) or when no taxonomy exists.
        // `taxonomy` below is non-null only when we should do a taxonomy-drill — a path
        // that's unused in Option B's themed themes but kept for flexibility.
        const taxonomy = isTaxonomyParent ? null : themeTaxonomy;

        // Resolve full call objects for the parent cluster from the full dataset.
        // Using the full dataset (not currentCalls) matches the evidence drawer's
        // convention — filter changes after the report was generated shouldn't orphan drills.
        const allCalls = (window.__callsApp && window.__callsApp.state && window.__callsApp.state.calls) || [];
        const byId = new Map();
        for (const c of allCalls) byId.set(String(c.call_id), c);
        const parentCalls = (parent.call_ids || []).map((id) => byId.get(String(id))).filter(Boolean);
        if (!parentCalls.length) {
            renderDrillError(cid, 'Could not resolve parent calls from the current dataset.', btn);
            return;
        }

        if (btn) {
            btn.disabled = true;
            btn.classList.add('opacity-50', 'cursor-not-allowed');
        }
        const container = document.getElementById(`aiSubs-${cid}`);
        if (container) {
            container.innerHTML = `
                <div class="flex items-center gap-2 py-2 text-[11px] text-gray-400">
                    <div class="animate-spin rounded-full h-3 w-3 border-t-2 border-b-2 border-accent-blue"></div>
                    ${taxonomy ? 'Classifying calls into mechanism buckets…' : 'Exploring sub-patterns…'}
                </div>
            `;
        }

        if (drillAbortController) drillAbortController.abort();
        drillAbortController = new AbortController();
        const controller = drillAbortController;
        try {
            let subs;
            if (taxonomy) {
                const payload = window.AIClustering.buildMechanismPayload(parent, parentCalls, taxonomy, context);
                const resp = await window.AIGemini.classifyMechanisms(payload, apiKey, { signal: controller.signal });
                subs = window.AIClustering.validateTaxonomySubclusters(
                    resp && resp.classifications,
                    parent,
                    parentCalls,
                    taxonomy,
                );
            } else {
                const payload = window.AIClustering.buildExploratoryPayload(parent, parentCalls, context);
                const resp = await window.AIGemini.exploratorySubclusters(payload, apiKey, { signal: controller.signal });
                subs = window.AIClustering.validateExploratorySubclusters(
                    resp && resp.sub_clusters,
                    parent,
                    parentCalls,
                );
            }

            currentSubclusters[cid] = subs;
            stashClustersForDrawer(currentClusters, currentSubclusters);

            if (container) {
                container.innerHTML = renderSubRowsHtml(subs, parent, !taxonomy);
            }
            if (btn) {
                btn.disabled = false;
                btn.classList.remove('opacity-50', 'cursor-not-allowed');
                btn.textContent = taxonomy ? 'Re-run drill' : 'Re-run exploratory drill';
            }
            attachEvidenceHandlers();

            const sig = currentSignature();
            window.AICache.setSubclusters(sig, cid, subs);
        } catch (err) {
            if (err && err.name === 'AbortError') return;
            console.error('Drill classification failed', err);
            renderDrillError(cid, (err && err.message) || String(err), btn);
        }
    }

    function renderDrillError(cid, msg, btn) {
        const container = document.getElementById(`aiSubs-${cid}`);
        if (container) {
            container.innerHTML = `
                <div class="flex items-start gap-2 px-2 py-2 rounded bg-accent-red/10 border border-accent-red/30 text-[11px] text-gray-300">
                    <i class="fa-solid fa-triangle-exclamation text-accent-red mt-0.5"></i>
                    <span>Drill failed: ${escapeHtml(msg)}. Click the button again to retry.</span>
                </div>
            `;
        }
        if (btn) {
            btn.disabled = false;
            btn.classList.remove('opacity-50', 'cursor-not-allowed');
        }
    }

    // Stash everything keyed by id (parent cluster_id OR sub_id) for the drawer.
    // Parent clusters store full enriched objects; sub-clusters store the minimum shape
    // the drawer needs (label + call_ids). The drawer reads from window.__callsApp.state.calls
    // to resolve actual call objects, so we don't duplicate that here.
    function stashClustersForDrawer(clusters, subclustersByParent, otherCluster, sparseClusters) {
        const map = {};
        for (const c of (clusters || [])) map[c.cluster_id] = c;
        const subsMap = subclustersByParent || {};
        for (const parentId of Object.keys(subsMap)) {
            const parent = (clusters || []).find((c) => c.cluster_id === parentId);
            const parentLabel = parent ? parent.label : '';
            for (const s of (subsMap[parentId] || [])) {
                map[s.sub_id] = {
                    label: parentLabel ? `${parentLabel} — ${s.label}` : s.label,
                    call_ids: s.call_ids,
                    n: (s.stats && s.stats.n) || 0,
                };
            }
        }
        if (otherCluster && otherCluster.cluster_id) {
            map[otherCluster.cluster_id] = otherCluster;
        }
        for (const sc of (sparseClusters || [])) {
            if (sc && sc.cluster_id) map[sc.cluster_id] = sc;
        }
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
        const clusters = (meta && meta.clusters) || [];
        const subclustersByParent = (meta && meta.subclusters) || {};
        const otherCluster = (meta && meta.otherCluster) || null;
        const sparseClusters = (meta && Array.isArray(meta.sparseClusters)) ? meta.sparseClusters : [];
        currentClusters = clusters;
        currentSubclusters = subclustersByParent;
        currentOtherCluster = otherCluster;
        currentSparseClusters = sparseClusters;

        stashClustersForDrawer(clusters, subclustersByParent, otherCluster, sparseClusters);

        const age = meta && meta.generated_at
            ? window.AICache.formatAge(meta.generated_at)
            : 'just now';
        const nCalls = meta && meta.n_calls != null ? meta.n_calls : currentCalls.length;

        // Overview reports have no clusters — fall back to plain markdown rendering.
        const html = clusters.length
            ? renderNarrativeReport(markdown, clusters, subclustersByParent, otherCluster, sparseClusters)
            : mdToHtml(markdown);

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
        attachDrillHandlers();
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

        // Branch on taxonomy availability. Taxonomy-first for stable pre/post comparison;
        // free-form for themes without a defined taxonomy.
        const taxonomy = window.AIClustering.getThemeTaxonomy(context.theme || '');
        if (taxonomy) {
            await runTaxonomyThemeGeneration(apiKey, pool, poolSize, context, filterParams, taxonomy);
        } else {
            await runFreeFormThemeGeneration(apiKey, pool, poolSize, context, filterParams);
        }
    }

    async function runTaxonomyThemeGeneration(apiKey, pool, poolSize, context, filterParams, taxonomy) {
        // Stage 1: classify the whole pool into taxonomy buckets. Replaces the free-form
        // clusterProblemPool call for themes with a taxonomy.
        renderLoadingStage(
            'Classifying by mechanism…',
            `Assigning ${pool.length.toLocaleString()} of ${poolSize.toLocaleString()} pool calls into ${taxonomy.length} buckets.`,
        );
        const classifyPayload = window.AIClustering.buildTaxonomyClusterPayload(pool, taxonomy, context);
        const classifyResp = await window.AIGemini.classifyMechanisms(classifyPayload, apiKey, {
            signal: abortController.signal,
        });
        const { narrativeClusters, sparseClusters, otherCluster } = window.AIClustering.validateTaxonomyClusters(
            classifyResp && classifyResp.classifications,
            pool,
            taxonomy,
        );

        if (!narrativeClusters.length) {
            renderInsufficientEvidence('no-clusters');
            return;
        }

        // Stage 2: narrative over the taxonomy-based clusters. 'other' + sparse buckets
        // are NOT narrated — they render as chips so shrinking buckets stay visible.
        renderLoadingStage(
            'Writing report…',
            `${narrativeClusters.length} mechanism${narrativeClusters.length === 1 ? '' : 's'} identified.`,
        );
        const themeKpis = window.AIAggregator.baseMetrics(currentCalls);
        const narrativePayload = window.AIClustering.buildNarrativePayload(narrativeClusters, context, filterParams, themeKpis);

        let markdown;
        try {
            markdown = await window.AIGemini.generateThemeNarrative(narrativePayload, apiKey, {
                signal: abortController.signal,
            });
        } catch (err) {
            if (err && err.name === 'AbortError') return;
            console.warn('Narrative call failed; falling back to cluster list.', err);
            renderFallback(narrativeClusters, context, themeKpis, otherCluster, sparseClusters);
            return;
        }

        const sig = currentSignature();
        window.AICache.set(sig, {
            markdown,
            n_calls: currentCalls.length,
            filter_snapshot: filterParams,
            clusters: narrativeClusters,
            otherCluster,
            sparseClusters,
        });

        renderResult(markdown, {
            generated_at: new Date().toISOString(),
            n_calls: currentCalls.length,
            clusters: narrativeClusters,
            otherCluster,
            sparseClusters,
        });
    }

    async function runFreeFormThemeGeneration(apiKey, pool, poolSize, context, filterParams) {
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
            renderFallback(validated, context, themeKpis, null);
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

    function renderFallback(clusters, context, kpis, otherCluster, sparseClusters) {
        currentClusters = clusters;
        currentSubclusters = {};
        currentOtherCluster = otherCluster || null;
        currentSparseClusters = Array.isArray(sparseClusters) ? sparseClusters : [];
        stashClustersForDrawer(clusters, {}, otherCluster, sparseClusters);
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
        const clusterHtml = renderNarrativeReport(`## Key Issues\n${md}`, clusters, {}, otherCluster, sparseClusters);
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
        attachDrillHandlers();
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
        if (drillAbortController) { drillAbortController.abort(); drillAbortController = null; }
        // Drawer lives above the modal; close it too so we don't orphan it.
        if (window.EvidenceDrawer) window.EvidenceDrawer.close();
        unmountModal();
    }

    window.CallIntelligence = { open, close };
})();

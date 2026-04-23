// Gemini REST wrapper + prompt templates.
// Called directly from the browser with the user's BYO key.
//
// Public API:
//   AIGemini.generateOverview(payload, apiKey, opts)       → Promise<markdown string>
//   AIGemini.clusterProblemPool(payload, apiKey, opts)     → Promise<{ clusters: [...] }>
//   AIGemini.generateThemeNarrative(payload, apiKey, opts) → Promise<markdown string>
//
// opts.model (default GEMINI_MODEL), opts.signal (AbortSignal), opts.maxAttempts.

(function () {
    'use strict';

    const GEMINI_MODEL = 'gemini-2.5-flash';
    const ENDPOINT = (model, key) =>
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;

    // ---- Prompt templates ----

    const OVERVIEW_PROMPT = (payload) => `
You are a senior customer-experience analyst reviewing call-center data for Revibe (a resale platform).
Turn the structured metrics below into a concise, actionable report for operations leads.

GROUNDING RULES (non-negotiable):
- Every claim must trace to a number in the JSON payload. Do NOT invent counts, percentages, categories, or themes.
- When quoting numbers, use the payload values verbatim (already rounded). Example: "14.2% unresolved, 8.3% partial", "avg friction 1.95".
- Resolution is three-valued: Yes / Partial / No. unresolved_pct counts only "No"; partial_pct is reported separately. Treat Partial as a distinct signal, not a softer "No".
- If by_country is null, OMIT the "Country Differences" section entirely.
- If by_country has 2–3 countries, do explicit pairwise comparisons (e.g. "UAE escalation is 2× KSA's").
- If by_country has 4+ countries, flag outliers against the mean instead of pairwise.
- Tone thresholds:
  - friction (0–3 scale): <1.05 low, 1.05–1.95 medium, ≥1.95 high
  - unresolved: <20% low, 20–50% medium, >50% high
  - escalation: <5% low, 5–10% medium, >10% high

OUTPUT FORMAT (markdown, no preamble, no JSON, no code blocks):

## Overview
Two sentences max. Total volume, overall unresolved + friction + escalation, and the headline finding.

## Top Drivers
3–5 bullets. Each names a **category** (or **category → top theme**) with its volume share and the KPI that stands out.

## Country Differences
(Omit entirely if by_country is null.) 2–4 bullets applying the pairwise/outlier rule above.

## Recommended Actions
2–3 bullets. Each is a concrete operational step (training target, routing change, process fix, product signal) tied to the highest-impact finding. Do NOT restate a KPI — propose a fix. Keep each bullet under 25 words.

DATA:
${JSON.stringify(payload)}
`.trim();

    const CLUSTER_PROMPT = (payload) => `
You are an analyst grouping customer-support calls into recurring issue clusters.

TASK:
Group the calls below into clusters. Two calls belong to the same cluster when they describe the same customer pain point — judged primarily from call_summary, and consistent with resolution + partial_reason.

GROUPING RULES (strict, non-negotiable):
- Each cluster must contain AT LEAST ${payload.constraints.min_calls_per_cluster} call_ids. If a proposed cluster would have fewer, either merge it into a broader cluster (if the pain point truly matches) or omit it.
- Return AT MOST ${payload.constraints.max_clusters} clusters.
- Only use call_ids that appear in the "calls" array below. Do NOT invent call_ids.
- Each call_id may appear in AT MOST one cluster. Calls that don't fit any cluster should be omitted entirely.
- Prefer clusters unified by shared resolution patterns (same partial_reason, same failure mode). A cluster where every call is Partial with the same partial_reason is stronger than a cluster that mixes resolutions loosely.
- Avoid generic catch-all labels ("Other", "General issues", "Miscellaneous"). Split further or omit.

LABELING:
- label: short descriptive title, ≤6 words, names the specific issue.
- definition: one sentence that would let a human verify whether an unseen call belongs.

OUTPUT:
Return valid JSON matching the provided response schema. No prose, no explanation, no markdown, no code fences.

CONTEXT:
category: ${payload.context.category}
subcategory: ${payload.context.subcategory}
theme: ${payload.context.theme}

CALLS:
${JSON.stringify(payload.calls)}
`.trim();

    const MECHANISM_CLASSIFY_PROMPT = (payload) => {
        const hasParent = !!(payload.context && payload.context.parent_cluster_label);
        const parentLines = hasParent
            ? `parent cluster label: ${payload.context.parent_cluster_label}\nparent cluster definition: ${payload.context.parent_cluster_definition}\n`
            : '';
        const parentRule = hasParent
            ? '- Base the decision on evidence in the call text, not on assumptions about the parent cluster\'s title.\n'
            : '';
        return `
You are classifying customer-support calls into predefined mechanism buckets.

TASK:
For each call below, pick exactly one taxonomy id that best describes the underlying mechanism / cause. Judge primarily from call_summary, using partial_reason and resolution as supporting signals.

TAXONOMY (pick one id per call):
${payload.taxonomy.map((t) => `- ${t.id}: ${t.label} — ${t.hint}`).join('\n')}

RULES (strict, non-negotiable):
- Use ONLY the taxonomy ids above. No other values.
- Each call_id from the "calls" array must appear exactly once in the output.
- Do NOT invent call_ids, taxonomy ids, or new labels.
- If a call could fit two buckets, pick the most specific one that clearly applies. Use "other" only when none of the specific mechanisms clearly fit — avoid it when a specific bucket applies.
${parentRule}
CONTEXT (for reference only — does NOT force a classification):
category: ${payload.context.category}
subcategory: ${payload.context.subcategory}
theme: ${payload.context.theme}
${parentLines}
OUTPUT:
Return valid JSON matching the provided response schema. No prose, no markdown, no code fences.

CALLS:
${JSON.stringify(payload.calls)}
`.trim();
    };

    const MECHANISM_CLASSIFY_SCHEMA = {
        type: 'object',
        properties: {
            classifications: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        call_id: { type: 'string' },
                        mechanism: { type: 'string' },
                    },
                    required: ['call_id', 'mechanism'],
                },
            },
        },
        required: ['classifications'],
    };

    const EXPLORATORY_SUBCLUSTER_PROMPT = (payload) => `
You are splitting a group of related customer-support calls into recurring sub-patterns.

TASK:
The calls below all belong to a broader issue cluster (see "parent cluster label"). Find recurring sub-patterns within this group — distinct mechanisms or specific sub-causes that distinguish one set of calls from another. Group primarily by call_summary, using partial_reason and resolution as supporting signals.

GROUPING RULES (strict, non-negotiable):
- Each sub-cluster must contain AT LEAST ${payload.constraints.min_calls_per_subcluster} call_ids. If a proposed sub-cluster would have fewer, either merge it or omit it.
- Return AT MOST ${payload.constraints.max_subclusters} sub-clusters.
- Only use call_ids that appear in the "calls" array below. Do NOT invent call_ids.
- Each call_id may appear in AT MOST one sub-cluster. Calls that don't fit any sub-pattern may be omitted.
- Avoid generic catch-all labels ("Other", "General", "Miscellaneous"). Split further or omit.

LABELING:
- label: short descriptive title, ≤6 words, names the specific sub-mechanism (not the parent's title).
- definition: one sentence that would let a human verify whether an unseen call belongs.

CONTEXT (for reference only):
category: ${payload.context.category}
subcategory: ${payload.context.subcategory}
theme: ${payload.context.theme}
parent cluster label: ${payload.context.parent_cluster_label}
parent cluster definition: ${payload.context.parent_cluster_definition}

OUTPUT:
Return valid JSON matching the provided response schema. No prose, no markdown, no code fences.

CALLS:
${JSON.stringify(payload.calls)}
`.trim();

    const EXPLORATORY_SUBCLUSTER_SCHEMA = {
        type: 'object',
        properties: {
            sub_clusters: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        label: { type: 'string' },
                        definition: { type: 'string' },
                        call_ids: {
                            type: 'array',
                            items: { type: 'string' },
                        },
                    },
                    required: ['label', 'definition', 'call_ids'],
                },
            },
        },
        required: ['sub_clusters'],
    };

    const CLUSTER_RESPONSE_SCHEMA = {
        type: 'object',
        properties: {
            clusters: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        label: { type: 'string' },
                        definition: { type: 'string' },
                        call_ids: {
                            type: 'array',
                            items: { type: 'string' },
                        },
                    },
                    required: ['label', 'definition', 'call_ids'],
                },
            },
        },
        required: ['clusters'],
    };

    const THEME_NARRATIVE_PROMPT = (payload) => `
You are a senior customer-experience analyst reviewing a specific call-theme slice for Revibe.
You have been handed a set of pre-computed issue CLUSTERS — each cluster is a group of real calls that share a customer pain point. Your job is to narrate the report over these clusters.

GROUNDING RULES (non-negotiable):
- DO NOT invent new clusters, issues, counts, or percentages. The clusters[] array is fixed.
- Produce exactly ONE Key Issues bullet per cluster, in the same order as clusters[].
- Cluster labels are canonical — render them verbatim in the bold **label**. Do not paraphrase, translate, or invent synonyms.
- Numbers you reference (n, resolution_mix, avg_friction, escalation_pct, country_split, top_intent) must come from the cluster object verbatim (they are already rounded).
- Short quoted phrases (≤8 words, in "quotes") are allowed ONLY when the phrase appears in that cluster's sample_summaries (or its partial_reason field). Never quote text not in the payload.
- Resolution is three-valued: Yes / Partial / No. Partial is a distinct signal, not a softer No.
- friction_score is on a 0–3 scale.

BULLET MARKER (required):
Each Key Issues bullet MUST begin with the exact marker "[[CID:<cluster_id>]]" before the bold label, where <cluster_id> is the value of the cluster's cluster_id field VERBATIM (do not shorten, rename, or reformat it — cluster_ids may look like "cl_1", "tax_processing_delay", etc., and the UI matches on the exact string).
Example using a cluster whose cluster_id is "cl_1": - [[CID:cl_1]] **Refund delays** — 11 of 14 unresolved; customers report waiting "more than 72 hours" for the refund to post.
The marker will be stripped before display — it's how the UI attaches evidence links to each bullet.

OUTPUT FORMAT (markdown, no preamble, no JSON, no code fences):

## Context
One sentence naming the category / subcategory / theme and the slice size (filter.n_calls_in_theme) and pool size analysed (filter.n_calls_in_pool).

## Key Issues
One bullet per cluster, in order. Format each bullet exactly as:
- [[CID:<cluster_id>]] **{label}** — {one-sentence description that cites the cluster's most distinctive metric, e.g. "11 of 14 unresolved" or "avg friction 2.6", and optionally a short quoted phrase from sample_summaries}.

## Likely Root Causes
2–3 bullets. Infer from the clusters as a whole: shared top_intent patterns, shared failure modes across resolution_mix, cross-cluster signals. Be specific; avoid platitudes.

## Recommended Resolutions
2–3 bullets. Each a concrete operational step (process, training, product fix, routing, script change) tied to the highest-impact cluster(s). Keep under 25 words each. Do not restate a KPI.

DATA:
${JSON.stringify(payload)}
`.trim();

    // ---- Core call ----

    async function callGemini(prompt, apiKey, opts) {
        const { model = GEMINI_MODEL, signal, maxAttempts = 3 } = opts || {};
        if (!apiKey) throw new Error('Missing Gemini API key.');

        let lastErr = null;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                const res = await fetch(ENDPOINT(model, apiKey), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    signal,
                    body: JSON.stringify({
                        contents: [{ role: 'user', parts: [{ text: prompt }] }],
                        generationConfig: {
                            temperature: 0.3,
                            topP: 0.95,
                            maxOutputTokens: 4096,
                            // Gemini 2.5 Flash defaults to "thinking" mode where reasoning
                            // tokens count against maxOutputTokens — it will happily spend the
                            // whole budget thinking and truncate the user-visible answer.
                            // We want concise summaries, not deep reasoning, so disable it.
                            thinkingConfig: { thinkingBudget: 0 },
                        },
                    }),
                });

                const data = await res.json().catch(() => ({}));

                if (!res.ok) {
                    const msg = data?.error?.message || `HTTP ${res.status}`;
                    // 401/403/400 (bad key, bad request) → don't retry.
                    if (res.status === 400 || res.status === 401 || res.status === 403) {
                        throw new Error(msg);
                    }
                    throw new Error(`Gemini ${res.status}: ${msg}`);
                }

                const candidate = data?.candidates?.[0];
                const text = candidate?.content?.parts?.[0]?.text;
                const finish = candidate?.finishReason;
                if (!text) {
                    throw new Error(`Empty response${finish ? ` (${finish})` : ''}.`);
                }
                if (finish === 'MAX_TOKENS') {
                    console.warn('Gemini response hit MAX_TOKENS — output truncated.');
                }
                return stripCodeFences(text.trim());
            } catch (err) {
                lastErr = err;
                if (err.name === 'AbortError') throw err;
                // Don't retry on auth / bad-request failures.
                const msg = String(err.message || '');
                if (/API key|401|403|400/i.test(msg)) throw err;
                if (attempt < maxAttempts) {
                    await new Promise((r) => setTimeout(r, attempt * 1500));
                }
            }
        }
        throw lastErr || new Error('Gemini request failed.');
    }

    // Gemini occasionally wraps output in ```markdown ... ``` despite instructions.
    function stripCodeFences(s) {
        const m = s.match(/^```(?:\w+)?\s*\n([\s\S]*?)\n```\s*$/);
        return m ? m[1].trim() : s;
    }

    // ---- Structured-output core call (for clustering) ----
    //
    // Mirrors callGemini but sets responseMimeType=application/json + responseSchema,
    // parses the JSON, and on MAX_TOKENS retries once with a doubled token budget
    // (JSON truncation = parse error, unlike markdown which just gets a short answer).
    async function callGeminiStructured(prompt, schema, apiKey, opts) {
        const {
            model = GEMINI_MODEL,
            signal,
            maxAttempts = 3,
            maxOutputTokens = 8192,
        } = opts || {};
        if (!apiKey) throw new Error('Missing Gemini API key.');

        async function once(tokenBudget) {
            let lastErr = null;
            for (let attempt = 1; attempt <= maxAttempts; attempt++) {
                try {
                    const res = await fetch(ENDPOINT(model, apiKey), {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        signal,
                        body: JSON.stringify({
                            contents: [{ role: 'user', parts: [{ text: prompt }] }],
                            generationConfig: {
                                temperature: 0.2,
                                topP: 0.9,
                                maxOutputTokens: tokenBudget,
                                responseMimeType: 'application/json',
                                responseSchema: schema,
                                thinkingConfig: { thinkingBudget: 0 },
                            },
                        }),
                    });

                    const data = await res.json().catch(() => ({}));

                    if (!res.ok) {
                        const msg = data?.error?.message || `HTTP ${res.status}`;
                        if (res.status === 400 || res.status === 401 || res.status === 403) throw new Error(msg);
                        throw new Error(`Gemini ${res.status}: ${msg}`);
                    }

                    const candidate = data?.candidates?.[0];
                    const text = candidate?.content?.parts?.[0]?.text;
                    const finish = candidate?.finishReason;
                    if (!text) throw new Error(`Empty response${finish ? ` (${finish})` : ''}.`);
                    return { text, finish };
                } catch (err) {
                    lastErr = err;
                    if (err.name === 'AbortError') throw err;
                    const msg = String(err.message || '');
                    if (/API key|401|403|400/i.test(msg)) throw err;
                    if (attempt < maxAttempts) {
                        await new Promise((r) => setTimeout(r, attempt * 1500));
                    }
                }
            }
            throw lastErr || new Error('Gemini request failed.');
        }

        let { text, finish } = await once(maxOutputTokens);
        // MAX_TOKENS on JSON output almost always means truncated/invalid JSON —
        // retry once with a doubled budget before giving up.
        if (finish === 'MAX_TOKENS') {
            console.warn('Gemini structured response hit MAX_TOKENS — retrying with doubled token budget.');
            ({ text, finish } = await once(maxOutputTokens * 2));
        }

        try {
            return JSON.parse(text);
        } catch (err) {
            throw new Error(`Gemini returned invalid JSON${finish ? ` (${finish})` : ''}: ${err.message}`);
        }
    }

    // ---- Public API ----

    function generateOverview(payload, apiKey, opts) {
        return callGemini(OVERVIEW_PROMPT(payload), apiKey, opts);
    }

    function clusterProblemPool(payload, apiKey, opts) {
        return callGeminiStructured(CLUSTER_PROMPT(payload), CLUSTER_RESPONSE_SCHEMA, apiKey, opts);
    }

    function generateThemeNarrative(payload, apiKey, opts) {
        return callGemini(THEME_NARRATIVE_PROMPT(payload), apiKey, opts);
    }

    // Drill-down: classify each call into a fixed taxonomy id.
    // payload built by AIClustering.buildMechanismPayload.
    function classifyMechanisms(payload, apiKey, opts) {
        return callGeminiStructured(MECHANISM_CLASSIFY_PROMPT(payload), MECHANISM_CLASSIFY_SCHEMA, apiKey, opts);
    }

    // Drill-down: exploratory (free-form) sub-clustering for themes without a taxonomy.
    // payload built by AIClustering.buildExploratoryPayload.
    function exploratorySubclusters(payload, apiKey, opts) {
        return callGeminiStructured(EXPLORATORY_SUBCLUSTER_PROMPT(payload), EXPLORATORY_SUBCLUSTER_SCHEMA, apiKey, opts);
    }

    window.AIGemini = {
        generateOverview,
        clusterProblemPool,
        generateThemeNarrative,
        classifyMechanisms,
        exploratorySubclusters,
        GEMINI_MODEL,
    };
})();

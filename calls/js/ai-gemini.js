// Gemini REST wrapper + prompt templates.
// Called directly from the browser with the user's BYO key.
//
// Public API:
//   AIGemini.generateOverview(payload, apiKey, opts) → Promise<markdown string>
//   AIGemini.generateTheme(payload, apiKey, opts)    → Promise<markdown string>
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

    const THEME_PROMPT = (payload) => `
You are a senior customer-experience analyst reviewing a specific call-theme slice for Revibe.
Turn the structured metrics + sampled call summaries below into a deep-dive report for operations leads.

GROUNDING RULES (non-negotiable):
- Every claim must trace to either a number in the JSON or a pattern visible across at least 2 of the sample_calls.
- Do NOT invent counts, percentages, or themes not in the payload.
- Quote short phrases from sample_calls (≤8 words, in "quotes") when illustrating a pain point.
- sample_calls is a stratified sample (oversampled for unresolved + partial + friction=3). Treat it as representative of pain points, not of the full distribution.
- friction_score is on a 0–3 scale. When a sample call has resolution="Partial", partial_reason explains why it was only partially resolved — use it to characterize partial-resolution patterns distinctly from unresolved ones.

OUTPUT FORMAT (markdown, no preamble, no JSON, no code blocks):

## Context
One sentence naming the category / subcategory / theme and the slice size.

## Key Issues
3–5 bullets. Each is a recurring customer pain point grounded in the sample_calls and intent_distribution. Lead with a **short label** then a one-sentence description with a quoted phrase where it helps.

## Likely Root Causes
2–3 bullets. Infer from the intent triples + sample patterns. Be specific; avoid platitudes.

## Recommended Resolutions
2–3 bullets. Each a concrete action (process, training, product fix, routing, script change). Keep under 25 words each.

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

    // ---- Public API ----

    function generateOverview(payload, apiKey, opts) {
        return callGemini(OVERVIEW_PROMPT(payload), apiKey, opts);
    }

    function generateTheme(payload, apiKey, opts) {
        return callGemini(THEME_PROMPT(payload), apiKey, opts);
    }

    window.AIGemini = {
        generateOverview,
        generateTheme,
        GEMINI_MODEL,
    };
})();

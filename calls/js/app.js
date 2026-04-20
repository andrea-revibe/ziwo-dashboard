// Calls Analytics — main-thread controller.

(function () {
    'use strict';

    const state = {
        manifest: null,
        calls: [],
        filteredCalls: [],
        kpiData: null,
    };

    const $ = (id) => document.getElementById(id);

    function setLoaderSub(msg) {
        const el = $('loaderSub');
        if (el) el.textContent = msg;
    }

    function hideLoader() {
        const el = $('loader');
        if (el) el.style.display = 'none';
    }

    function showBanner(title, body) {
        $('statusBannerTitle').textContent = title;
        $('statusBannerBody').textContent = body;
        $('statusBanner').classList.remove('hidden');
    }

    function populateSelect(selectId, values) {
        const el = $(selectId);
        if (!el) return;
        const current = el.value;
        const opts = values
            .filter((v) => v != null && v !== '')
            .sort()
            .map((v) => `<option value="${v}">${v}</option>`)
            .join('');
        el.innerHTML = '<option value="All">All</option>' + opts;
        if (current) el.value = current;
    }

    function uniqueValues(calls, field) {
        return Array.from(new Set(calls.map((c) => c[field]).filter(Boolean)));
    }

    function updateHeader() {
        $('rowCount').textContent = state.filteredCalls.length.toLocaleString();
        const manifest = state.manifest;
        if (manifest) {
            $('manifestGenAt').textContent = manifest.generated_at
                ? new Date(manifest.generated_at).toLocaleString()
                : '—';
            // Sheets source has no files array — show source label instead.
            $('manifestFileCount').textContent = manifest.source === 'google-sheets'
                ? 'Google Sheets'
                : String((manifest.files || []).length);
            $('dateRangeLabel').textContent = `${$('dateStart').value} → ${$('dateEnd').value}`;
        }
    }

    function readFilterParams() {
        return {
            dateStart: $('dateStart').value || null,
            dateEnd: $('dateEnd').value || null,
            country: $('countryFilter').value,
            language: $('languageFilter').value,
            queue: $('queueFilter').value,
            category: $('categoryFilter').value,
            frictionOnly: $('frictionOnly').checked,
            unresolvedOnly: $('unresolvedOnly').checked,
            escalationOnly: $('escalationOnly').checked,
        };
    }

    function renderKpis(k) {
        const host = $('kpiRow');
        const pct = (x) => `${(x * 100).toFixed(1)}%`;
        const mmss = (x) => {
            const total = Math.round(x || 0);
            const m = Math.floor(total / 60);
            const s = total % 60;
            return `${m}m ${s.toString().padStart(2, '0')}s`;
        };

        const cards = [
            { label: 'Total Calls', value: k.total.toLocaleString(), accent: 'purple', icon: 'fa-phone-volume' },
            { label: 'Unresolved Rate', value: pct(k.unresolvedPct), accent: 'red', icon: 'fa-triangle-exclamation' },
            { label: 'Avg Friction', value: k.avgFriction.toFixed(2), accent: 'yellow', icon: 'fa-gauge-high' },
            { label: 'Escalation %', value: pct(k.escalationPct), accent: 'yellow', icon: 'fa-arrow-up-right-dots' },
            { label: 'Avg Talk Time', value: mmss(k.avgTalkTime), accent: 'blue', icon: 'fa-stopwatch' },
        ];

        host.innerHTML = cards.map((c) => `
            <div class="glass rounded-xl p-4 border-l-4 border-accent-${c.accent}">
                <div class="flex items-start justify-between">
                    <div>
                        <p class="text-[11px] uppercase tracking-wider text-gray-400 font-semibold">${c.label}</p>
                        <p class="text-2xl font-extrabold text-white mt-1">${c.value}</p>
                    </div>
                    <i class="fa-solid ${c.icon} text-accent-${c.accent} opacity-60"></i>
                </div>
            </div>
        `).join('');
    }

    function applyFiltersAndRender() {
        const filterParams = readFilterParams();
        const { filteredCalls, kpiData } = CallsFilterEngine.run({
            calls: state.calls,
            filterParams,
        });
        state.filteredCalls = filteredCalls;
        state.kpiData = kpiData;

        updateHeader();
        renderKpis(kpiData);

        // Theme explorer render hook (Phase 4).
        if (window.ThemeExplorer) {
            window.ThemeExplorer.render(filteredCalls);
        }

        // Filtered-calls table (Phase 6).
        if (window.CallTable) {
            window.CallTable.reset();
            window.CallTable.render(filteredCalls);
        }

        // Charts (Phase 8).
        if (window.CallsCharts) {
            window.CallsCharts.render(filteredCalls);
        }
    }

    function wireFilterControls() {
        $('applyFiltersBtn').addEventListener('click', applyFiltersAndRender);
        $('syncDataBtn').addEventListener('click', () => window.location.reload());
        $('aiBtn').addEventListener('click', () => {
            if (!window.CallIntelligence) return;
            window.CallIntelligence.open(state.filteredCalls, {
                level: 'overview',
                filterParams: readFilterParams(),
            });
        });
    }

    async function boot() {
        try {
            setLoaderSub('Reading manifest');
            const { calls, manifest, errors } = await CallsDataLoader.loadAll({
                onProgress: setLoaderSub,
            });

            state.calls = calls;
            state.manifest = manifest;

            setLoaderSub(`Parsed ${calls.length} calls`);

            populateSelect('queueFilter', uniqueValues(calls, 'queue_name'));
            populateSelect('categoryFilter', uniqueValues(calls, 'category'));

            // Default date range to manifest extent.
            if (manifest) {
                $('dateStart').min = manifest.min_date;
                $('dateStart').max = manifest.max_date;
                $('dateStart').value = manifest.min_date;
                $('dateEnd').min = manifest.min_date;
                $('dateEnd').max = manifest.max_date;
                $('dateEnd').value = manifest.max_date;
            }

            wireFilterControls();
            applyFiltersAndRender();

            if (errors.length) {
                showBanner(
                    `${errors.length} file${errors.length === 1 ? '' : 's'} failed to load`,
                    errors.map((e) => `${e.filename}: ${e.message}`).join('; '),
                );
            }

            hideLoader();
        } catch (err) {
            console.error('Boot failed', err);
            setLoaderSub(`Failed: ${err.message}`);
        }
    }

    document.addEventListener('DOMContentLoaded', boot);

    window.__callsApp = { state, applyFiltersAndRender, readFilterParams };
})();

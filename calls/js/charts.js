// Chart.js visualizations. Destroys + recreates on each render (pattern from tickets/).

(function () {
    'use strict';

    const HOST_ID = 'chartsRow';
    const charts = {};

    const COLORS = {
        purple: '#8b5cf6',
        blue: '#3b82f6',
        red: '#ef4444',
        green: '#10b981',
        yellow: '#f59e0b',
        slate: '#475569',
    };

    const DOUGHNUT_PALETTE = ['#8b5cf6', '#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#06b6d4', '#84cc16'];

    function destroy(id) {
        if (charts[id]) {
            charts[id].destroy();
            delete charts[id];
        }
    }

    function ensureLayout() {
        const host = document.getElementById(HOST_ID);
        if (!host) return;
        if (host.dataset.ready === '1') return;
        host.innerHTML = `
            <div class="glass rounded-xl p-5 lg:col-span-2">
                <h3 class="text-sm font-bold text-white mb-3 flex items-center gap-2">
                    <i class="fa-solid fa-chart-line text-accent-blue"></i> Calls Over Time
                </h3>
                <div class="relative h-64">
                    <canvas id="volumeChart"></canvas>
                </div>
            </div>
            <div class="glass rounded-xl p-5">
                <h3 class="text-sm font-bold text-white mb-3 flex items-center gap-2">
                    <i class="fa-solid fa-chart-pie text-accent-purple"></i> Category Distribution
                </h3>
                <div class="relative h-64">
                    <canvas id="categoryChart"></canvas>
                </div>
            </div>
        `;
        host.dataset.ready = '1';
    }

    function groupByDate(calls) {
        const map = new Map();
        for (const c of calls) {
            const d = (c.started_at || '').slice(0, 10);
            if (!d) continue;
            map.set(d, (map.get(d) || 0) + 1);
        }
        return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
    }

    function groupByCategory(calls) {
        const map = new Map();
        for (const c of calls) {
            const k = c.category || 'Uncategorized';
            map.set(k, (map.get(k) || 0) + 1);
        }
        return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
    }

    function renderVolume(calls) {
        destroy('volume');
        const points = groupByDate(calls);
        const ctx = document.getElementById('volumeChart');
        if (!ctx) return;
        charts.volume = new Chart(ctx, {
            type: 'line',
            data: {
                labels: points.map(([d]) => d),
                datasets: [{
                    label: 'Calls',
                    data: points.map(([, n]) => n),
                    borderColor: COLORS.blue,
                    backgroundColor: 'rgba(59, 130, 246, 0.15)',
                    borderWidth: 2,
                    tension: 0.25,
                    fill: true,
                    pointRadius: points.length <= 14 ? 4 : 2,
                    pointBackgroundColor: COLORS.blue,
                }],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: {
                    x: { ticks: { color: '#94a3b8' }, grid: { color: 'rgba(148, 163, 184, 0.08)' } },
                    y: { ticks: { color: '#94a3b8', precision: 0 }, grid: { color: 'rgba(148, 163, 184, 0.08)' }, beginAtZero: true },
                },
            },
        });
    }

    function renderCategory(calls) {
        destroy('category');
        const entries = groupByCategory(calls);
        const ctx = document.getElementById('categoryChart');
        if (!ctx) return;
        charts.category = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels: entries.map(([k]) => k),
                datasets: [{
                    data: entries.map(([, n]) => n),
                    backgroundColor: entries.map((_, i) => DOUGHNUT_PALETTE[i % DOUGHNUT_PALETTE.length]),
                    borderColor: '#0f172a',
                    borderWidth: 2,
                }],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        position: 'right',
                        labels: { color: '#cbd5e1', font: { size: 10 }, boxWidth: 12 },
                    },
                },
            },
        });
    }

    function render(calls) {
        ensureLayout();
        renderVolume(calls);
        renderCategory(calls);
    }

    window.CallsCharts = { render };
})();

// Chart.js instances manager harmonized with TATA warm tangerine / terracotta / emerald palette

const instances = {};

function destroyChart(key) {
  if (instances[key]) {
    instances[key].destroy();
    delete instances[key];
  }
}

function getPalette() {
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  return {
    ink: isDark ? "#F5F0EA" : "#241D18",
    muted: isDark ? "#9E9288" : "#7F7368",
    grid: isDark ? "rgba(255,244,230,0.07)" : "rgba(58,37,22,0.07)",
    emerald: "#16A34A",
    emeraldFill: isDark ? "rgba(34,197,94,0.16)" : "rgba(22,163,74,0.11)",
    tangerine: "#E86A1E",
    terracotta: "#B6422C",
    amber: "#D97706",
    crimson: "#D43826",
  };
}

export function renderRevenueCashChart(canvasId, trends) {
  destroyChart(canvasId);
  const el = document.getElementById(canvasId);
  if (!el || !window.Chart) return;
  const p = getPalette();

  instances[canvasId] = new window.Chart(el, {
    type: "line",
    data: {
      labels: trends.labels,
      datasets: [
        {
          label: "当日营业总营收",
          data: trends.true_revenue,
          borderColor: p.emerald,
          backgroundColor: p.emeraldFill,
          borderWidth: 2.4,
          pointRadius: 3,
          pointHoverRadius: 5,
          tension: 0.28,
          fill: true,
        },
        {
          label: "当日货品成本 / 进货额",
          data: trends.goods_cost || trends.cash_inflow,
          borderColor: p.tangerine,
          borderDash: [5, 4],
          borderWidth: 2.0,
          pointRadius: 2.5,
          pointHoverRadius: 4.5,
          tension: 0.25,
          fill: false,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          align: "end",
          labels: { color: p.ink, boxWidth: 12, usePointStyle: true, font: { size: 12 } },
        },
        tooltip: {
          callbacks: {
            label: (ctx) => `${ctx.dataset.label}: ¥${Number(ctx.parsed.y || 0).toFixed(2)}`,
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: p.muted, font: { family: "JetBrains Mono, monospace", size: 11 } },
        },
        y: {
          beginAtZero: true,
          grid: { color: p.grid },
          ticks: {
            color: p.muted,
            font: { family: "JetBrains Mono, monospace", size: 11 },
            callback: (v) => `¥${v}`,
          },
        },
      },
    },
  });
}

export function renderShrinkageBarChart(canvasId, trends) {
  destroyChart(canvasId);
  const el = document.getElementById(canvasId);
  if (!el || !window.Chart) return;
  const p = getPalette();
  const colors = trends.shrinkage_amount.map((v) => (v >= 80 ? p.crimson : p.tangerine));

  instances[canvasId] = new window.Chart(el, {
    type: "bar",
    data: {
      labels: trends.labels,
      datasets: [
        {
          label: "当日报损折算金额",
          data: trends.shrinkage_amount,
          backgroundColor: colors,
          borderRadius: 6,
          maxBarThickness: 22,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => `报损成本: ¥${Number(ctx.parsed.y || 0).toFixed(2)}`,
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: p.muted, font: { family: "JetBrains Mono, monospace", size: 11 } },
        },
        y: {
          beginAtZero: true,
          grid: { color: p.grid },
          ticks: {
            color: p.muted,
            font: { family: "JetBrains Mono, monospace", size: 11 },
            callback: (v) => `¥${v}`,
          },
        },
      },
    },
  });
}

export function renderMarketHistoryChart(canvasId, points) {
  destroyChart(canvasId);
  const el = document.getElementById(canvasId);
  if (!el || !window.Chart) return;
  const p = getPalette();

  instances[canvasId] = new window.Chart(el, {
    type: "line",
    data: {
      labels: points.map((pt) => pt.price_date.slice(5)),
      datasets: [
        {
          label: "最高价 (元/KG)",
          data: points.map((pt) => pt.max_price),
          borderColor: p.terracotta,
          borderWidth: 2.3,
          pointRadius: 3.5,
          tension: 0.25,
        },
        {
          label: "平均价 (元/KG)",
          data: points.map((pt) => pt.avg_price),
          borderColor: p.tangerine,
          borderWidth: 2.0,
          pointRadius: 3,
          tension: 0.25,
        },
        {
          label: "最低价 (元/KG)",
          data: points.map((pt) => pt.min_price),
          borderColor: p.muted,
          borderDash: [4, 3],
          borderWidth: 1.6,
          pointRadius: 2.5,
          tension: 0.25,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          align: "end",
          labels: { color: p.ink, boxWidth: 10, usePointStyle: true, font: { size: 11 } },
        },
        tooltip: {
          callbacks: {
            afterBody: (items) => {
              const idx = items[0]?.dataIndex ?? -1;
              if (idx >= 0 && points[idx]) {
                return `折合最高进价: ¥${points[idx].max_price_jin.toFixed(2)} 元/斤`;
              }
              return "";
            },
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: p.muted, font: { family: "JetBrains Mono, monospace", size: 11 } },
        },
        y: {
          beginAtZero: false,
          grid: { color: p.grid },
          ticks: {
            color: p.muted,
            font: { family: "JetBrains Mono, monospace", size: 11 },
            callback: (v) => `¥${v}`,
          },
        },
      },
    },
  });
}

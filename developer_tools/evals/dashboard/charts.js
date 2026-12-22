const models = {
  Small: ["Mistral Small", "#f59a38"],
  Medium: ["Mistral Medium", "#bd480e"],
  Sol: ["OpenAI Sol", "#2377ce"],
};
const harnesses = ["ReAct", "Deep"];
const percent = (n) => (n == null ? "Unavailable" : n.toFixed(1) + "%");
const dollars = (n) => (n == null ? "Unavailable" : "$" + n.toFixed(4));
const seconds = (n) => (n == null ? "Unavailable" : n.toFixed(1) + " s");

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return (sorted[mid] + sorted[sorted.length - 1 - mid]) / 2;
}

function attempts(key, run) {
  if (repeated[key]?.[run]) return repeated[key][run];
  const row = data[key][1].find((item) => item[0] === run);
  return row ? [{ verdict: row[2], seconds: row[5], usd: row[6] }] : [];
}

function summarize(run, trials, metric) {
  const [model, harness, variant] = run.split(" / ");
  const [label, color] = models[model] || [model, "#64748b"];
  const series = label + (variant === "Baseline" ? "" : " / " + variant);
  const times = trials.map((t) => t.seconds).filter(Number.isFinite);
  const priced = trials.filter((t) => Number.isFinite(t.usd));
  const costs = priced.map((t) => t.usd);
  const total = costs.reduce((a, b) => a + b, 0);
  const successes = priced.filter((t) => t.verdict === "pass").length;
  const passed = trials.filter((t) => t.verdict === "pass").length;
  const count = trials.length;
  const cost = costs.length
    ? {
        mean: total / costs.length,
        median: median(costs),
        total,
        success: successes ? total / successes : null,
      }[metric]
    : null;
  return {
    run,
    series,
    variant,
    harness,
    color,
    count,
    passed,
    rate: count ? (100 * passed) / count : null,
    time: median(times),
    timed: times.length,
    cost,
    priced: priced.length,
  };
}

function describe(r) {
  return [
    r.run,
    percent(r.rate) + " (" + r.passed + "/" + r.count + " passed)",
    seconds(r.time) + " (" + r.timed + "/" + r.count + " timed)",
    dollars(r.cost) + " (" + r.priced + "/" + r.count + " priced)",
  ];
}

function plot(id, xAxis, series, empty) {
  const node = document.getElementById(id);
  let chart = echarts.getInstanceByDom(node);
  if (!chart) {
    chart = echarts.init(node, null, { renderer: "svg" });
    new ResizeObserver(() => {
      if (node.clientWidth) chart.resize();
    }).observe(node);
  }
  chart.setOption(
    {
      animation: false,
      aria: { enabled: true },
      grid: { left: 55, right: 34, top: 32, bottom: 56 },
      tooltip: {
        renderMode: "richText",
        confine: true,
        formatter: (p) => describe(p.data.run).join("\n"),
      },
      xAxis,
      yAxis: {
        type: "value",
        min: 0,
        max: 100,
        interval: 20,
        name: "Pass rate",
        nameLocation: "end",
        axisLabel: { formatter: "{value}%" },
        splitLine: { lineStyle: { color: "#e5ebef" } },
      },
      graphic: empty
        ? [
            {
              type: "text",
              left: "center",
              top: "middle",
              style: { text: empty, fill: "#526879" },
            },
          ]
        : [],
      series,
    },
    true,
  );
}

function scatter(rows, field, title) {
  const points = rows.filter((r) => r[field] != null && r.rate != null);
  plot(
    field,
    {
      type: "value",
      min: 0,
      name: title,
      nameLocation: "middle",
      nameGap: 32,
      splitNumber: 4,
      axisLabel: { hideOverlap: true },
    },
    points.map((r) => ({
      type: "scatter",
      name: r.run,
      symbol: r.harness === "Deep" ? "diamond" : "circle",
      symbolSize: 19,
      label: {
        show: r.variant !== "Baseline",
        formatter: r.variant,
        position: "top",
      },
      labelLayout: { hideOverlap: true },
      clip: false,
      itemStyle: {
        color: r.color,
        opacity: 0.94,
        borderWidth: 1,
        borderColor: "white",
      },
      data: [{ value: [r[field], r.rate], run: r }],
    })),
    points.length ? "" : "No comparable measurements",
  );
}

function drawCharts() {
  const shared = $("#shared").checked;
  const keys = Object.keys(data).filter(
    (k) =>
      !k.startsWith("gdpval-") &&
      (!shared || selected.every((run) => attempts(k, run).length)),
  );
  const metric = $("#metric");
  const rows = selected.map((run) =>
    summarize(
      run,
      keys.flatMap((k) => attempts(k, run)),
      metric.value,
    ),
  );
  $("#scope").textContent =
    (shared ? keys.length + " shared tasks" : "Available tasks per run") +
    " excluding GDPval";
  const legend = $("#legend");
  legend.replaceChildren();
  const series = [...new Set(rows.map((r) => r.series))]
    .sort((a, b) => b.startsWith("Mistral") - a.startsWith("Mistral"))
    .map((name) => {
      const color = rows.find((r) => r.series === name).color;
      el("span", name, legend).style.setProperty("--model", color);
      return {
        type: "bar",
        name,
        barMaxWidth: 96,
        itemStyle: { color, borderRadius: [4, 4, 0, 0] },
        label: {
          show: true,
          position: "top",
          formatter: (p) =>
            p.data.run.variant === "Baseline"
              ? percent(p.value)
              : p.data.run.variant + "\n" + percent(p.value),
        },
        labelLayout: { hideOverlap: true },
        data: harnesses.map((h) => {
          const run = rows.find((r) => r.series === name && r.harness === h);
          return run?.rate == null ? null : { value: run.rate, run };
        }),
      };
    });
  el("small", "ReAct (circle)    Deep (diamond)", legend);
  plot(
    "passes",
    { type: "category", data: harnesses },
    series,
    keys.length ? "" : "No shared tasks. Clear the shared tasks filter.",
  );
  scatter(rows, "time", "Median seconds");
  scatter(rows, "cost", metric.selectedOptions[0].text + " (USD)");
  const priced = rows.reduce((n, r) => n + r.priced, 0),
    count = rows.reduce((n, r) => n + r.count, 0);
  $("#coverage").textContent =
    priced +
    "/" +
    count +
    " attempts priced. Estimates use parent tokens and may omit delegated work. Missing costs are excluded." +
    (priced < count ? " Totals may be partial." : "") +
    (metric.value === "total"
      ? " Totals include all rounds. Check attempt counts before comparing."
      : "");
  const table = $("#values");
  table.replaceChildren();
  const header = table.insertRow();
  for (const title of [
    "Run",
    "Pass rate",
    "Median time",
    metric.selectedOptions[0].text,
  ])
    el("th", title, header);
  for (const row of rows) {
    const tr = table.insertRow();
    for (const value of describe(row)) el("td", value, tr);
  }
}

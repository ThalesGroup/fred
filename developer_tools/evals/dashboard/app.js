const $ = (selector) => document.querySelector(selector);
const task = $("#task"),
  main = $("main"),
  choices = $("#choices");
const runs = [
  ...new Set(
    Object.values(data).flatMap(([, rows]) => rows.map((row) => row[0])),
  ),
];
const repeatedRuns = new Set(Object.values(repeated).flatMap(Object.keys));
const extra = [...repeatedRuns].filter((run) => !runs.includes(run));
runs.push(...extra);
const baseline = runs.filter((run) => run.endsWith("/ Baseline"));
const names = {
  pass: "Pass",
  fail: "Fail",
  review: "Review",
  execution_error: "Error",
  error: "Error",
  collection_error: "Error",
  awaiting_human: "Paused",
  execution_interrupted: "Interrupted",
};
const states = [
  "pass",
  "fail",
  "review",
  "awaiting_human",
  "execution_interrupted",
];
function status(verdict) {
  return names[verdict] || verdict.replaceAll("_", " ");
}
function tally(trials, verdict) {
  return trials.filter((trial) => trial.verdict === verdict).length;
}
function breakdown(trials, includePass) {
  const counts = states
    .filter((verdict) => includePass || verdict !== "pass")
    .map((verdict) => [tally(trials, verdict), status(verdict).toLowerCase()]);
  counts.push([
    trials.filter((trial) => status(trial.verdict) === "Error").length,
    "error",
  ]);
  return counts
    .filter(([count]) => count)
    .map(([count, label]) => count + " " + label)
    .join(" / ");
}
let selected;
const url = (key) =>
  "#" + key + "?runs=" + selected.map((run) => runs.indexOf(run)).join(",");
function el(tag, text, parent) {
  const item = document.createElement(tag);
  item.textContent = text;
  parent.append(item);
  return item;
}
function badge(parent, label, style) {
  el("b", label, parent).className = style;
}
function meanPercent(quality) {
  return (
    (
      quality.reduce((sum, score) => sum + score[0], 0) / quality.length
    ).toFixed(1) + "%"
  );
}
for (const [key, [name]] of Object.entries(data))
  task.add(new Option(name, key));

function overview() {
  const head = $("#outcomes thead"),
    body = $("#outcomes tbody"),
    foot = $("#outcomes tfoot");
  for (const section of [head, body, foot]) section.replaceChildren();
  const pickers = $("#pickers");
  pickers.replaceChildren();
  const totals = selected.map(() => ({
    count: 0,
    pass: 0,
    review: 0,
    quality: [],
  }));
  const headers = head.insertRow();
  el("th", "Task (" + Object.keys(data).length + ")", headers);
  selected.forEach((name, index) => {
    const label = "Run for column " + (index + 1);
    const th = el("th", name.replace(" / Baseline", ""), headers),
      picker = el("select", "", pickers);
    picker.setAttribute("aria-label", label);
    runs.forEach((run) =>
      picker.add(
        new Option(
          run.replaceAll(" / ", " ").replace(/ Baseline$/, ""),
          run,
          false,
          name === run,
        ),
      ),
    );
    if (repeatedRuns.has(name)) el("small", "5 rounds", th);
    else if (baseline.includes(name)) el("small", "1 round", th);
    picker.onchange = () => {
      const previous = selected.indexOf(picker.value);
      if (previous >= 0) selected[previous] = name;
      selected[index] = picker.value;
      location.hash = url("");
    };
  });
  drawCharts();
  let previousGroup;
  const groups = {
    qasper: "Retrieval / Research papers",
    finqa: "Retrieval / Financial questions",
    spreadsheetbench: "Spreadsheet editing",
    batch: "Batch requirements review",
    gdpval: "Professional deliverables / GDPval",
  };
  const group = (key) => groups[key.split("-")[0]] || "Other";
  const tasks = Object.entries(data).sort(
    ([a], [b]) =>
      Object.values(groups).indexOf(group(a)) -
      Object.values(groups).indexOf(group(b)),
  );
  for (const [key, [name, singles]] of tasks) {
    if (group(key) !== previousGroup) {
      previousGroup = group(key);
      const heading = el("th", previousGroup, body.insertRow());
      heading.colSpan = selected.length + 1;
      heading.className = "category";
    }
    const tr = body.insertRow(),
      href = url(key),
      th = el("th", "", tr);
    th.scope = "row";
    el("a", name, th).href = href;
    tr.onclick = (event) => {
      if (!event.target.closest("a")) location.hash = href;
    };
    selected.forEach((run, index) => {
      const td = tr.insertCell(),
        trials = repeated[key]?.[run],
        row = singles.find((item) => item[0] === run);
      if (!trials && !row) {
        el("small", "No run", td);
        return;
      }
      const a = el("a", "", td);
      a.href = href;
      const total = totals[index],
        gdp = key.startsWith("gdpval-");
      if (!trials) {
        const [, , verdict, score, quality] = row;
        badge(
          a,
          quality ? quality[0].toFixed(1) + "%" : status(verdict),
          verdict,
        );
        if (score) el("small", score.slice(3), a);
        if (gdp) {
          if (quality) total.quality.push(quality);
        } else {
          total.count++;
          total.pass += +(verdict === "pass");
          total.review += +(verdict === "review");
        }
        return;
      }
      const passed = tally(trials, "pass"),
        count = trials.length;
      if (gdp) {
        const files = trials.filter((trial) => trial.office).length;
        const quality = trials.flatMap((trial) =>
          trial.quality ? [trial.quality] : [],
        );
        total.quality.push(...quality);
        badge(a, files + "/" + count + " artifacts", "review");
        el(
          "small",
          quality.length
            ? meanPercent(quality) +
                " rubric (" +
                quality.length +
                "/" +
                count +
                " scored)"
            : "Rubric review pending",
          a,
        );
      } else {
        badge(
          a,
          passed + "/" + count + " pass",
          passed === count ? "pass" : passed ? "mixed" : "fail",
        );
        total.count += count;
        total.pass += passed;
        total.review += tally(trials, "review");
      }
      const outcomes = breakdown(trials, gdp);
      if (outcomes) el("small", outcomes, a);
      if (key.startsWith("batch-")) {
        el(
          "small",
          "Rows: " +
            trials
              .map(
                (trial) => trial.score ?? status(trial.verdict).toLowerCase(),
              )
              .join(", "),
          a,
        );
      }
      a.setAttribute("aria-label", [name, run, a.innerText].join(" / "));
    });
  }
  const scores = foot.insertRow(),
    mean = foot.insertRow(),
    preference = foot.insertRow();
  el("th", "Passed / recorded (excluding GDPval)", scores);
  el("th", "GDPval mean (scored files)", mean);
  el("th", "Win or tie vs gold", preference);
  for (const { count, pass, review, quality } of totals) {
    const score = scores.insertCell();
    score.textContent = pass + " / " + count;
    if (review) el("small", review + " pending review", score);
    const settled = quality.filter((q) =>
      ["win", "tie", "loss"].includes(q[1]),
    );
    const wins = settled.filter((q) => q[1] !== "loss").length;
    mean.insertCell().textContent = quality.length
      ? meanPercent(quality) + " (" + quality.length + " files)"
      : "No scores";
    const cell = preference.insertCell();
    cell.textContent = settled.length
      ? wins +
        " / " +
        settled.length +
        " (" +
        Math.round((100 * wins) / settled.length) +
        "%)"
      : "No consistent votes";
    for (const state of ["pending", "inconsistent"]) {
      const n = quality.filter((q) => q[1] === state).length;
      if (n) el("small", n + " " + state, cell);
    }
  }
}

function show() {
  const [key, query] = location.hash.slice(1).split("?");
  const ids = new URLSearchParams(query)
    .get("runs")
    ?.split(",")
    .map((index) => runs[index]);
  selected = [...baseline];
  if (
    ids &&
    [4, baseline.length].includes(ids.length) &&
    ids.every(Boolean) &&
    new Set(ids).size === ids.length
  ) {
    selected = [...new Set([...ids, ...extra, ...baseline])].slice(
      0,
      baseline.length,
    );
  }
  const detail = Object.hasOwn(data, key);
  $("#overview").hidden = detail;
  $("#detail").hidden = !detail;
  const suite = "suite.html" + url("").slice(1);
  $("#suite").href = suite;
  $("#inputs").href = suite + "#" + key;
  main.replaceChildren();
  choices.replaceChildren();
  if (!detail) {
    overview();
    return;
  }
  task.value = key;
  $("#back").href = url("");
  const singles = data[key][1];
  let visible = 0;
  for (const name of [...new Set([...selected, ...runs])]) {
    const trials = repeated[key]?.[name],
      row = singles.find((item) => item[0] === name);
    if (!trials && !row) {
      if (selected.includes(name)) el("p", name + " / No run", choices);
      continue;
    }
    const label = el("label", "", choices),
      checkbox = el("input", "", label);
    checkbox.type = "checkbox";
    checkbox.checked = selected.includes(name);
    label.append(name);
    let card;
    if (trials) {
      card = el("article", "", main);
      card.className = "repeat-group";
      el("h2", name.split(" / ").slice(0, 2).join(" / "), card);
      el("p", "Five rounds", card);
      for (const trial of trials) {
        const entry = el("details", "", card),
          summary = el("summary", "Round " + trial.round + " / ", entry);
        badge(summary, status(trial.verdict), trial.verdict);
        if (trial.score !== null)
          summary.append(" / " + trial.score + "/" + trial.expected + " rows");
        if (trial.quality)
          summary.append(" / " + trial.quality[0].toFixed(1) + "% rubric");
        if (trial.delegations)
          summary.append(" / " + trial.delegations + " delegations");
        if (trial.seconds !== null)
          el("small", " · " + trial.seconds + " s", summary);
        entry.insertAdjacentHTML("beforeend", trial.card);
      }
    } else {
      main.insertAdjacentHTML("beforeend", row[1]);
      card = main.lastElementChild;
    }
    checkbox.onchange = () => {
      card.hidden = !checkbox.checked;
    };
    checkbox.onchange();
    if (checkbox.checked) visible++;
  }
  if (!visible)
    el(
      "p",
      "None of the selected runs covered this task. Choose an available trace above.",
      choices,
    );
}
$("#reset").onclick = () => {
  selected = [...baseline];
  location.hash = url("");
};
task.onchange = () => {
  location.hash = url(task.value);
};
for (const [model, rate] of Object.entries(rates))
  el(
    "p",
    models[model][0] +
      " - input $" +
      rate.input +
      ", cached $" +
      rate.read +
      ", output $" +
      rate.output +
      (rate.write_30m ? ", short writes $" + rate.write_30m : ""),
    $("#rates"),
  );
$("#shared").onchange = $("#metric").onchange = drawCharts;
window.onhashchange = show;
show();

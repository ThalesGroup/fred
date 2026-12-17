const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const context = {};
vm.runInNewContext(fs.readFileSync(__dirname + "/charts.js", "utf8"), context);
test("missing costs stay unknown and failed attempts contribute to cost per success", () => {
  const attempts = [
    { verdict: "pass", seconds: 2, usd: 1 },
    { verdict: "fail", seconds: 4, usd: 2 },
    { verdict: "fail", seconds: null, usd: 9 },
    { verdict: "pass", seconds: 8, usd: null },
  ];
  const summary = (metric) =>
    context.summarize("Small / Deep / Baseline", attempts, metric);
  assert.equal(summary("mean").rate, 50);
  assert.equal(summary("mean").time, 4);
  assert.equal(summary("mean").priced, 3);
  assert.equal(summary("mean").cost, 4);
  assert.equal(summary("median").cost, 2);
  assert.equal(summary("total").cost, 12);
  assert.equal(summary("success").cost, 12);
  assert.equal(
    context.summarize("Sol / Deep / Baseline", [], "mean").cost,
    null,
  );
});

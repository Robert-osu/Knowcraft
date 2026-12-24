// Run from repository root: node checks/assistant/thought-process.check.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const context = { window: {} };
for (const file of ["thought-method-registry.js", "thought-evaluation.js",
  "knowledge-consolidation.js", "thought-process.js"]) {
  vm.runInNewContext(fs.readFileSync("app/static/assistant/engine/" + file, "utf8"), context, { filename: file });
}
const engine = context.window.KnowcraftAssistant.thoughtProcess;
const claims = [
  { sentence_index: 0, subject: "кристалл", predicate: "содержит", object: "энергия" },
  { sentence_index: 1, subject: "энергия", predicate: "заряжает", object: "робот" },
  { sentence_index: 2, subject: "кристалл", predicate: "содержит", object: "минерал" }
];
async function main() {
  for (const [name, result] of [
    ["sync", engine.process({ claims, provenance: { kind: "test" } })],
    ["async", await engine.processAsync({ claims, provenance: { kind: "test" } })]
  ]) {
    assert.equal(result.schema, "knowcraft.thought-process.v1", name);
    assert.ok(result.retained_count > 0, name + ": no retained thoughts");
    assert.equal(result.retained_count, result.records.length);
    const required = ["interpretation", "decomposition", "association", "critical-thinking"];
    const missing = required.filter(method => !result.records.some(r => r.method === method));
    if (name === "sync") assert.deepEqual(missing, [], "sync: missing methods");
    if (missing.length) console.warn(name + ": methods absent from retained top results: " + missing.join(", "));
    for (const record of result.records) {
      assert.ok(record.source_indexes.length > 0, name + ": missing provenance");
      assert.ok(record.source_indexes.every(i => claims.some(c => c.sentence_index === i)));
      assert.equal(record.quality_score_meaning, "traceability_and_structure_not_truth");
      assert.ok(record.retained);
    }
    const association = result.records.find(r => r.method === "association");
    if (association) assert.ok(association.source_indexes.includes(0) && association.source_indexes.includes(1));
    const critical = result.records.find(r => r.method === "critical-thinking");
    if (critical) assert.ok(critical.source_indexes.includes(0) && critical.source_indexes.includes(2));
    console.log(name + ": thought pipeline passed; retained=" + result.retained_count);
  }
  const empty = engine.process({ claims: [] });
  assert.equal(empty.retained_count, 0, "empty input must not create thoughts");
  console.log("empty input passed");
}
main().catch(error => { console.error(error); process.exitCode = 1; });

import test from "node:test";
import assert from "node:assert/strict";
import {
  createInitialGraph, createNode, connectNodes, removeNode, removeEdge,
  getNodeLevels, validateGraph, GraphModelError, ROOT_NODE_IDS,
} from "../app/static/evolution-graph-model.js";

function fixture() {
  const graph = createInitialGraph();
  for (const [id, branch] of [
    ["round-a", "round"], ["round-b", "round"], ["round-c", "round"],
    ["square-a", "square"],
  ]) createNode(graph, { id, branch, title: id });
  return graph;
}
const root = branch => ROOT_NODE_IDS[branch];

test("initial graph has two independent fixed roots and no user nodes", () => {
  const graph = createInitialGraph();
  assert.equal(graph.roots.round.id, root("round"));
  assert.equal(graph.roots.square.id, root("square"));
  assert.equal(graph.roots.round.fixed, true);
  assert.equal(graph.roots.square.fixed, true);
  assert.deepEqual(graph.nodes, []);
  assert.deepEqual(Object.keys(graph.branches).sort(), ["round", "square"]);
});

test("nodes can be created in either branch", () => {
  const graph = createInitialGraph();
  assert.equal(createNode(graph, { id: "node-1", branch: "round" }).branch, "round");
  assert.equal(validateGraph(graph).valid, true);
});

test("each branch root connects only to its own branch", () => {
  const graph = fixture();
  connectNodes(graph, root("round"), "round-a");
  connectNodes(graph, root("square"), "square-a");
  assert.equal(validateGraph(graph).valid, true);
  assert.throws(() => connectNodes(graph, root("round"), "square-a"),
    error => error instanceof GraphModelError && error.code === "root_port_branch_mismatch");
});

test("each root exit can connect to only one node", () => {
  const graph = fixture();
  connectNodes(graph, root("round"), "round-a");
  assert.throws(() => connectNodes(graph, root("round"), "round-b"),
    error => error instanceof GraphModelError && error.code === "root_output_occupied");
  assert.equal(validateGraph(graph).errors.some(error => error.code === "root_output_occupied"), false);
});

test("validation catches multiple root edges", () => {
  const graph = fixture();
  graph.edges.push(
    { from: root("round"), to: "round-a" },
    { from: root("round"), to: "round-b" },
  );
  assert.equal(validateGraph(graph).errors.some(error => error.code === "root_output_occupied"), true);
});

test("a pair has one shared incoming edge and both cards share its level", () => {
  const graph = fixture();
  graph.nodes[0].pairId = "pair-round";
  graph.nodes[1].pairId = "pair-round";
  connectNodes(graph, root("round"), "round-b");
  assert.deepEqual(graph.edges, [{ from: root("round"), to: "pair-round" }]);
  assert.throws(() => connectNodes(graph, "round-c", "pair-round"), { code: "pair_input_occupied" });
  assert.equal(getNodeLevels(graph).get("round-a"), 1);
  assert.equal(getNodeLevels(graph).get("round-b"), 1);
  connectNodes(graph, "round-a", "round-c");
  connectNodes(graph, "round-b", "round-c");
  assert.equal(graph.edges.filter(edge => edge.to === "round-c").length, 2);
  assert.throws(() => connectNodes(graph, "round-a", "pair-round"), { code: "pair_self_connection" });
  assert.throws(() => connectNodes(graph, "round-b", "square-a"), { code: "cross_branch" });
  assert.equal(getNodeLevels(graph).get("round-c"), 2);
  assert.equal(validateGraph(graph).valid, true);
});

test("validation catches multiple incoming edges to one pair", () => {
  const graph = fixture();
  graph.nodes[0].pairId = "pair-round";
  graph.nodes[1].pairId = "pair-round";
  graph.edges.push(
    { from: root("round"), to: "pair-round" },
    { from: "round-c", to: "pair-round" },
  );
  assert.equal(validateGraph(graph).errors.some(error => error.code === "pair_input_occupied"), true);
});

test("cross-branch connections are rejected", () => {
  const graph = fixture();
  assert.throws(() => connectNodes(graph, "round-a", "square-a"),
    error => error instanceof GraphModelError && error.code === "cross_branch");
});

test("cycles, duplicate links and self-links are rejected", () => {
  const graph = fixture();
  connectNodes(graph, "round-a", "round-b");
  assert.throws(() => connectNodes(graph, "round-b", "round-a"), { code: "cycle" });
  assert.throws(() => connectNodes(graph, "round-a", "round-a"), { code: "self_connection" });
  assert.throws(() => connectNodes(graph, "round-a", "round-b"), { code: "duplicate_edge" });
});

test("a converging connection raises the target to a deeper level", () => {
  const graph = fixture();
  connectNodes(graph, root("round"), "round-a");
  connectNodes(graph, "round-a", "round-b");
  assert.equal(getNodeLevels(graph).get("round-a"), 1);
  assert.equal(getNodeLevels(graph).get("round-b"), 2);
  assert.equal(validateGraph(graph).valid, true);
});

test("level calculation supports branching and converging paths", () => {
  const graph = fixture();
  connectNodes(graph, root("round"), "round-a");
  connectNodes(graph, "round-a", "round-b");
  connectNodes(graph, "round-a", "round-c");
  connectNodes(graph, "round-b", "round-c");
  const levels = getNodeLevels(graph);
  assert.equal(levels.get("round-a"), 1);
  assert.equal(levels.get("round-b"), 2);
  assert.equal(levels.get("round-c"), 3);
  assert.equal(levels.get("square-a"), null);
});

test("unreachable sources cannot connect into the reachable graph", () => {
  const graph = fixture();
  connectNodes(graph, root("round"), "round-a");
  graph.edges.push({ from: "round-b", to: "round-a" });
  assert.equal(validateGraph(graph).errors.some(error => error.code === "invalid_level"), true);
});

test("removing a node removes incident edges", () => {
  const graph = fixture();
  connectNodes(graph, root("round"), "round-a");
  connectNodes(graph, "round-a", "round-b");
  assert.equal(removeNode(graph, "round-a"), true);
  assert.equal(graph.edges.length, 0);
  assert.equal(removeNode(graph, "round-a"), false);
});

test("roots cannot be removed and edges can be removed separately", () => {
  const graph = fixture();
  connectNodes(graph, root("round"), "round-a");
  assert.throws(() => removeNode(graph, root("round")), { code: "fixed_root" });
  assert.equal(removeEdge(graph, root("round"), "round-a"), true);
  assert.equal(graph.nodes.length, 4);
});

test("level calculation terminates safely for imported cycles", () => {
  const graph = fixture();
  graph.edges.push(
    { from: root("round"), to: "round-a" },
    { from: "round-a", to: "round-b" },
    { from: "round-b", to: "round-a" },
  );
  const levels = getNodeLevels(graph);
  assert.equal(levels.get("round-a"), null);
  assert.equal(levels.get("round-b"), null);
});

test("conditional nodes require independent yes/no exits", () => {
  const graph = fixture();
  createNode(graph, { id: "condition", type: "conditional", branch: "round" });
  assert.throws(() => connectNodes(graph, "condition", "round-a"), { code: "conditional_outcome_required" });
  connectNodes(graph, "condition", "round-a", "yes");
  connectNodes(graph, "condition", "round-b", "no");
  assert.equal(validateGraph(graph).valid, true);
  assert.throws(() => connectNodes(graph, "condition", "round-c", "yes"),
    { code: "conditional_output_occupied" });
});

test("normalization migrates legacy single-root graphs", async () => {
  const { normalizeGraph } = await import("../app/static/evolution-graph-model.js");
  const graph = normalizeGraph({
    root: { title: "Начало" },
    nodes: [{ id: "old-node", branch: "square", createdFrom: "root" }],
    edges: [{ from: "root", to: "old-node" }],
  });
  assert.equal(graph.roots.round.title, "Начало");
  assert.equal(graph.roots.square.title, "Начало");
  assert.equal(graph.nodes[0].createdFrom, root("square"));
  assert.deepEqual(graph.edges, [{ from: root("square"), to: "old-node" }]);
  assert.equal(validateGraph(graph).valid, true);
});

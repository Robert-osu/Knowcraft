import test from "node:test";
import assert from "node:assert/strict";
import {
  createInitialGraph,
  createNode,
  connectNodes,
  removeNode,
  removeEdge,
  getNodeLevels,
  validateGraph,
  GraphModelError,
  ROOT_NODE_ID,
} from "../app/static/evolution-graph-model.js";

function fixture() {
  const graph = createInitialGraph();
  createNode(graph, { id: "round-a", branch: "round", title: "Круглая A" });
  createNode(graph, { id: "round-b", branch: "round", title: "Круглая B" });
  createNode(graph, { id: "round-c", branch: "round", title: "Круглая C" });
  createNode(graph, { id: "square-a", branch: "square", title: "Квадратная A" });
  return graph;
}

test("initial graph has a fixed root, two branches and no user nodes", () => {
  const graph = createInitialGraph();
  assert.equal(graph.root.id, ROOT_NODE_ID);
  assert.equal(graph.root.fixed, true);
  assert.deepEqual(graph.nodes, []);
  assert.deepEqual(Object.keys(graph.branches).sort(), ["round", "square"]);
});

test("nodes can be created in either branch", () => {
  const graph = createInitialGraph();
  const node = createNode(graph, { id: "node-1", branch: "round" });
  assert.equal(node.branch, "round");
  assert.equal(validateGraph(graph).valid, true);
});

test("root can connect to a node in either branch", () => {
  const graph = fixture();
  connectNodes(graph, ROOT_NODE_ID, "round-a");
  connectNodes(graph, ROOT_NODE_ID, "square-a");
  assert.equal(validateGraph(graph).valid, true);
});

test("each root exit can connect to only one node in its branch", () => {
  const graph = fixture();
  const pairId = "pair-round";
  graph.nodes.find(node => node.id === "round-a").pairId = pairId;
  graph.nodes.find(node => node.id === "round-b").pairId = pairId;
  connectNodes(graph, ROOT_NODE_ID, pairId, "round");
  assert.throws(
    () => connectNodes(graph, ROOT_NODE_ID, "round-b", "round"),
    (error) => error instanceof GraphModelError && error.code === "root_output_occupied",
  );
  assert.throws(
    () => connectNodes(graph, ROOT_NODE_ID, "square-a", "round"),
    (error) => error instanceof GraphModelError && error.code === "root_port_branch_mismatch",
  );
  connectNodes(graph, ROOT_NODE_ID, "square-a", "square");
  assert.equal(validateGraph(graph).valid, true);
});

test("validation catches multiple root edges in the same branch", () => {
  const graph = fixture();
  graph.edges.push(
    { from: ROOT_NODE_ID, to: "round-a" },
    { from: ROOT_NODE_ID, to: "round-b" },
  );
  assert.equal(validateGraph(graph).errors.some(error => error.code === "root_output_occupied"), true);
});

test("a card pair has one shared incoming edge and both cards share its level", () => {
  const graph = fixture();
  const pairId = "pair-round";
  graph.nodes.find(node => node.id === "round-a").pairId = pairId;
  graph.nodes.find(node => node.id === "round-b").pairId = pairId;
  connectNodes(graph, ROOT_NODE_ID, "round-b", "round");
  assert.deepEqual(graph.edges, [{ from: ROOT_NODE_ID, to: pairId }]);
  assert.throws(() => connectNodes(graph, "round-c", pairId), { code: "pair_input_occupied" });
  assert.equal(getNodeLevels(graph).get("round-a"), 1);
  assert.equal(getNodeLevels(graph).get("round-b"), 1);
  connectNodes(graph, "round-a", "round-c");
  connectNodes(graph, "round-b", "round-c");
  assert.equal(graph.edges.filter(edge => edge.to === "round-c").length, 2);
  assert.throws(() => connectNodes(graph, "round-a", pairId), { code: "pair_self_connection" });
  assert.throws(() => connectNodes(graph, "round-b", "square-a"), { code: "cross_branch" });
  assert.equal(getNodeLevels(graph).get("round-c"), 2);
  assert.equal(validateGraph(graph).valid, true);
});

test("validation catches multiple incoming edges to one pair", () => {
  const graph = fixture();
  const pairId = "pair-round";
  graph.nodes.find(node => node.id === "round-a").pairId = pairId;
  graph.nodes.find(node => node.id === "round-b").pairId = pairId;
  graph.edges.push(
    { from: ROOT_NODE_ID, to: pairId },
    { from: "round-c", to: pairId },
  );
  assert.equal(validateGraph(graph).errors.some(error => error.code === "pair_input_occupied"), true);
});

test("cross-branch connections are rejected", () => {
  const graph = fixture();
  assert.throws(
    () => connectNodes(graph, "round-a", "square-a"),
    (error) => error instanceof GraphModelError && error.code === "cross_branch",
  );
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
  connectNodes(graph, ROOT_NODE_ID, "round-a");
  connectNodes(graph, "round-a", "round-b");
  assert.equal(getNodeLevels(graph).get("round-a"), 1);
  assert.equal(getNodeLevels(graph).get("round-b"), 2);
  assert.equal(validateGraph(graph).valid, true);
});

test("level calculation supports branching and converging paths", () => {
  const graph = fixture();
  connectNodes(graph, ROOT_NODE_ID, "round-a");
  connectNodes(graph, "round-a", "round-b");
  connectNodes(graph, "round-a", "round-c");
  connectNodes(graph, "round-b", "round-c");
  const levels = getNodeLevels(graph);
  assert.equal(levels.get("round-a"), 1);
  assert.equal(levels.get("round-b"), 2);
  assert.equal(levels.get("round-c"), 3);
  assert.equal(levels.get("square-a"), null);
});

test("validation rejects a connection from an unreachable node into the reachable graph", () => {
  const graph = fixture();
  connectNodes(graph, ROOT_NODE_ID, "round-a");
  graph.edges.push({ from: "round-b", to: "round-a" });
  assert.equal(validateGraph(graph).errors.some(error => error.code === "invalid_level"), true);
});

test("removing a node removes all of its incident edges", () => {
  const graph = fixture();
  connectNodes(graph, ROOT_NODE_ID, "round-a");
  connectNodes(graph, "round-a", "round-b");
  assert.equal(removeNode(graph, "round-a"), true);
  assert.equal(graph.edges.length, 0);
  assert.equal(removeNode(graph, "round-a"), false);
});

test("the root cannot be removed and edges can be removed separately", () => {
  const graph = fixture();
  connectNodes(graph, ROOT_NODE_ID, "round-a");
  assert.throws(() => removeNode(graph, ROOT_NODE_ID), { code: "fixed_root" });
  assert.equal(removeEdge(graph, ROOT_NODE_ID, "round-a"), true);
  assert.equal(graph.nodes.length, 4);
});


test("level calculation terminates safely for a cyclic imported graph", () => {
  const graph = fixture();
  graph.edges.push(
    { from: ROOT_NODE_ID, to: "round-a" },
    { from: "round-a", to: "round-b" },
    { from: "round-b", to: "round-a" },
  );
  const levels = getNodeLevels(graph);
  assert.equal(levels.get("round-a"), null);
  assert.equal(levels.get("round-b"), null);
});

# Knowledge Grid architecture

The background knowledge grid is assembled by `../knowledge-grid.js`. The entrypoint creates browser surfaces, constructs the modules, injects their interfaces, and starts the viewport controller. Domain logic is kept in the modules below.

## Module responsibilities

| Module | Owns | Must not do |
|---|---|---|
| `graph-model.js` | Node/link collections, IDs, adjacency, spatial index, graph generation, hydration and graph mutations | Read storage, move spiders, draw canvas |
| `persistence.js` | Storage keys, graph snapshot format, validation, backup rotation, debounced writes, spider checkpoints | Draw, choose routes, mutate graph entities |
| `spider-runtime.js` | Three independent agents, checkpoints, route selection, movement, growth, dynamic graph elements and crowded-node tracking | Draw canvas or access browser storage directly |
| `renderer.js` | Canvas drawing, coordinate buffers, static/dynamic caches and spider presentation | Mutate graph or spider state, save data |
| `scheduler.js` | The single animation-frame loop, simulation time step, dynamic element fading and retraction completion | Register page or pointer events |
| `viewport-controller.js` | Canvas dimensions, backing-store size, DPR, theme palette and graph scaling on resize | Own graph topology or spider identity |
| `event-adapters.js` | Pointer, resize, theme, visibility and page-lifecycle listeners | Implement graph, persistence or movement rules |
| `bootstrap.js` | Restore-or-create startup order and initial spider placement | Own rendering, events or storage formats |

## Dependency direction

The modules are loaded in this order by `index.html`:

1. Graph Model
2. Persistence
3. Spider Runtime
4. Renderer
5. Scheduler
6. Viewport Controller
7. Event Adapters
8. Bootstrap
9. Entrypoint

The dependency graph is intentionally one-directional:

- Graph Model has no domain-module dependencies. It publishes graph-change notifications; Renderer subscribes to them.
- Persistence uses Graph Model's hydration API. Graph Model does not call Persistence.
- Spider Runtime uses Graph Model and the Persistence controller. It does not call Renderer or Scheduler.
- Renderer reads Graph Model and receives a read-only agent getter. It does not call Spider Runtime.
- Scheduler coordinates Graph Model and Spider Runtime, then invokes Renderer through a render callback.
- Viewport Controller coordinates Renderer and Scheduler.
- Event Adapters forward browser events to Viewport Controller and Scheduler.
- Bootstrap coordinates Graph Model, Persistence and Spider Runtime.
- The entrypoint wires the modules together.

There are no ES-module imports between these scripts and no import cycles. Cross-module communication uses injected functions or the Graph Model subscription interface.

## Persistence contract

Existing storage keys and the version-1 graph snapshot format are retained:

- `knowcraft-graph-state`
- `knowcraft-graph-state-backup`
- `knowcraft-graph-spider-position`

Graph coordinates are stored normalized to the saved viewport. A valid primary snapshot is preferred; if it is invalid, Persistence tries the backup. Graph writes are debounced and flushed on page exit/visibility changes.

Spider checkpoints store three `{ nodeId }` entries. If a checkpoint node exists in the restored graph, that exact node is authoritative: viewport visibility and edge alpha do not invalidate it. An isolated checkpoint node receives a stationary temporary route until Runtime can create a usable edge. Random placement is used only when the checkpoint node is absent or there is no checkpoint for that spider. If a restored graph has fewer than three usable distinct nodes, all three independent agents are still created; agents may share a node rather than disappear.

If browser storage is unavailable, Persistence catches storage failures and reports unsuccessful writes. The graph and spiders can still initialize and run in memory.

## Verification performed

The source was syntax-checked module by module. Isolated tests exercised graph generation, hydration, node/link addition and removal, spatial-index updates, backup fallback, legacy checkpoint normalization, and storage denial.

A mocked-browser integration run exercised initial startup, the first rendered frame, three-spider initialization, exact checkpoint restoration on a second load, resize stability, 100+ simulation frames, graph/link consistency, hidden-tab pause/resume, and startup with unavailable storage.

These checks are not a substitute for running the actual application in a browser. Final visual and real-browser verification remains to be performed against the local app.

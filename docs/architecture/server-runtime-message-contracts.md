# Knowcraft Server Runtime — Command and Event Contracts

Status: **Stage 2 — minimum interaction contract**  
Scope: one persistent shared world, independent Region schedulers and explicit ownership-unit authority boundaries; no global simulation tick is required.  
This document defines the logical contracts and records their implementation boundaries. The local runtime implements PostgreSQL-backed receipts and atomic state/receipt/event/outbox commits. An Oathkeeper-authenticated WebSocket handshake, RS256 identity verifier, browser WebSocket client, and initial player actor bootstrap now exist. The authenticated Gateway streams integrity-checked immutable World and allowlisted mutable actor snapshots, replays Region events, and accepts direction-only `player.move` intents through trusted `CommandEnvelope` admission. Server movement is limited to the Headquarters Region; the actor-transfer architecture is specified but not implemented, and broader gameplay commands, application-lifespan publisher injection, and authoritative bot assignment event emission remain open. A first Headquarters assignment-report consumer factory, local PostgresInboxPublisher bridge, isolated consumer Inbox, and append-only report/conflict projections are implemented in source; migrations 0012–0014 and operator/consumer credentials are not deployed.

## 1. Design goals

- Keep command intent separate from facts that have already happened.
- Ensure every world-changing operation enters the scheduler.
- Derive identity and fairness source on the server, never from untrusted payload fields.
- Keep per-source command order while preventing one source from monopolizing service.
- Make event flow explicit and non-reentrant.
- Preserve stable identifiers for durable idempotency, tracing, and event delivery.
- Keep the initial contract small; do not design a distributed message broker for a single-process world.

## 2. Two message families

### Command — request for work

A command expresses an intent: "attempt this action against the current world state".

A command is not proof that the action is allowed and is not a statement that the action happened. The domain handler must validate current authoritative state when the command is executed.

### Event — fact about a completed transition

An event states that something has happened: "resource was depleted", "task assignment was accepted", "bot report was received".

An event is not a request and must not be used as a disguised command. Consumers may update derived/system-owned state inside the scheduler context, or enqueue a new command for a later command phase. They must not cause re-entrant world mutation from an external callback.

## 3. Minimum command envelope

Logical shape:

```text
CommandEnvelope
  protocol_version
  world_id
  command_id
  command_type
  payload

  actor_id          [trusted server metadata]
  source_id         [trusted server metadata; fairness principal]
  correlation_id    [optional tracing]
  received_at       [server timestamp; diagnostics only]
  client_sequence   [optional; ordering/replay protection policy deferred]
```

### Field rules

- `protocol_version`: version of the command contract.
- `world_id`: target world; initially the single configured world.
- `command_id`: opaque stable request ID reused unchanged for every retry of the same logical request. A client may provide it; the authenticated gateway binds it to the resolved actor. Internal producers generate it server-side. It is not an ordering sequence.
- `command_type`: stable domain operation name, not a free-form natural-language instruction.
- `payload`: operation-specific data only. It contains requested parameters, never trusted identity or authority claims.
- `actor_id`: server-resolved identity on whose behalf the action is requested. For a bot/internal operation, this may identify the bot or system actor according to authorization rules.
- `source_id`: server-resolved scheduling principal used for queue isolation/fairness. It is not necessarily identical to actor_id: multiple sessions may act for one actor, and internal producers may have separate quotas.
- `correlation_id`: optional trace grouping across command, events, and resulting notifications.
- `received_at`: server-generated observation time. It must not be used as the simulation clock or trusted client ordering.
- `client_sequence`: reserved optional field. Strict sequencing semantics are not decided in Stage 2.

Client wire input is not itself a trusted CommandEnvelope. Network Gateway authenticates the session, resolves actor/source identity, validates the operation and constructs the internal envelope. Client-supplied actor_id/source_id fields are ignored or rejected. The deduplication key is exactly `(world_id, source_id, command_id)`. `source_id` is server-assigned and represents the fairness principal; `actor_id` is included in the semantic fingerprint so reuse of an ID for another actor is a conflict. The same key with the same fingerprint is a duplicate delivery; the same key with a different fingerprint is rejected as an identity conflict. Fingerprints cover protocol version, world, actor, command type, and canonical payload digest.

## 4. Command admission and execution lifecycle

Logical states:

1. **Received** — trusted ingress has validated the envelope and resolved source identity.
2. **Queued** — accepted into the bounded source queue; admission is not execution success.
3. **Executing** — selected by the Scheduler; the command transaction is open.
4. **Completed** — the command's authoritative state transition and its events committed successfully, including the durable barrier when the operation requires exact durability.
5. **Rejected** — the request is invalid or current domain rules disallow it; no state mutation is committed.
6. **Failed** — execution failed; the transaction is rolled back, or an explicitly declared compensating outcome is recorded.

Ingress rejection (malformed, unauthorized, wrong-world, stale authority, or capacity) is a terminal rejection before queueing. A duplicate with the same identity and fingerprint resolves to the existing durable lifecycle/outcome and is not executed as a second mutation. A duplicate identity with a different fingerprint is an identity conflict. PostgreSQL receipts preserve command identity and status across process restarts. An existing EXECUTING receipt is ambiguous: it is not replayed automatically, and Region readiness remains closed until the dedicated operator procedure records an explicit REQUEUE or FAIL decision.

The scheduler executes commands serially in its authoritative context. Handlers must not spawn detached work that later mutates world state. Long-running activities are represented as durable task/system state advanced over multiple ticks, not as a handler that blocks the scheduler.

## 5. Command identity, payload immutability, and handler transaction

- The internal payload is a detached immutable JSON value: mappings become read-only mappings, arrays become tuples, and only null, booleans, strings, integers, finite floats, string-keyed mappings, and arrays are accepted.
- Canonical JSON (sorted mapping keys, compact separators, UTF-8, finite numbers only) produces `payload_digest`; the command fingerprint includes protocol version, world, actor, command type, and that digest.
- Handler execution uses one declared-resource command transaction. The handler receives callback-scoped read/write capabilities for its registered resources. Resource replacements and emitted events are staged; an exception discards the staged changes. In PostgreSQL mode, the authoritative state patch, terminal receipt/result, domain events, and outbox rows commit atomically under the current Owner/Coordinator fence. The Scheduler publishes prepared in-memory replacements only after PostgreSQL COMMIT.
- A command is **Completed** only after the authoritative PostgreSQL transaction commits in durable mode. The commit validates the installed Owner/Coordinator fence and atomically writes state, result, receipt, events, and outbox. System resource ownership grants no independent authority to commit. Returning normally without a committed transaction is not success.
- Command handler registration declares `owner_system_id`, `read_resources`, and `write_resources`. The owner must be a registered system; every referenced resource must exist; every written resource must be owned by that system. Write access implies read access, so the declaration lists are disjoint.
- The Scheduler issues callback-scoped `CommandResourceAccess` capabilities. Each write is staged against a detached copy; all staged replacements are prepared before one registry update. Events published by the handler are staged too. If the handler fails or event capacity cannot accommodate the staged events, staged resources/events are discarded. A command is `completed` only after resource commit and event enqueue.
- The ResourceRegistry transaction is an in-process staging/projection boundary within one Region, not a world-wide transaction. PostgreSQL is the durable authoritative boundary. Neither boundary covers closure-captured mutable state, direct mutation of external objects, I/O, or detached work. Handlers must not use those paths; external effects must be represented by committed outbox records. The host now owns an optional Outbox relay worker with bounded polling, retry backoff, shutdown join, and diagnostics. A concrete production publisher is still injected by the application and has not been selected.

### 5.1 Callback effect policy

- Every command handler and autonomous system update declares `effect_policy` as either `local_only` or `outbox_only`. The default is `local_only` so existing process-local scaffolds remain explicit and unchanged.
- A Region configured with PostgreSQL authority fails closed before its first system initialization/update if any command handler or autonomous system update is not declared `outbox_only`. The active policy is included in Scheduler diagnostics.
- `outbox_only` is a required code-review contract: callbacks may mutate only their declared resources and emit domain events that are committed with the authoritative state. They must not perform network/file/process I/O, call external services, mutate captured objects, start detached work, or directly publish to brokers. Those effects belong to an Outbox consumer after commit.
- `local_only` callbacks may be used only in process-local Scheduler mode. They must still avoid irreversible external effects because their state changes are not atomically committed with an external system.
- System `initialize`/`shutdown` lifecycle hooks and `subscribe` observers are process-local hooks, not transactional callbacks. They may manage local resources and local notifications only; they must not perform irreversible external effects. Subscriber exceptions are best-effort and are not retried.
- This policy gate is fail-closed metadata validation, **not a Python sandbox**. Python callbacks can still reach captured objects or import I/O libraries. The policy does not prove callback purity; production handlers require source/dependency review. The runtime exposes no external-effect capability to the callback context, but cannot technically prevent arbitrary Python code from bypassing that convention.

## 6. Source queues and ordering

- Each trusted scheduling source has its own bounded FIFO queue.
- FIFO order is guaranteed within a source queue at admission order.
- There is no global FIFO guarantee between different sources.
- Dispatcher chooses among non-empty sources under a bounded per-tick work budget.
- Fairness is between scheduling principals, not necessarily between actor IDs.
- One source must not be able to create arbitrary source IDs to evade quotas; source identity is assigned by trusted server code.
- Rejected-on-capacity commands receive an explicit overload result. They are not silently kept in an unbounded buffer.
- The current Scheduler implements local Deficit Round Robin with bounded command count, cost, and processing-time budgets. Numeric tuning and production workload validation remain open; fairness is per Region/process, not cluster-wide.

## 7. Minimum event envelope

Logical shape:

```text
DomainEvent
  event_id
  world_id
  ownership_unit_id
  event_type
  schema_version
  payload

  producer_id
  tick
  ordinal
  causation_id       [optional]
  correlation_id     [optional]
```

### Field rules

- `event_id`: unique stable identifier; later used for deduplication across durable boundaries.
- `world_id`: world in which the fact occurred.
- `ownership_unit_id`: Region/ownership unit whose authoritative Scheduler committed the fact.
- `event_type`: stable domain fact name, e.g. `ResourceDepleted`, `TaskCompleted`, `BotReportReceived`.
- `schema_version`: version of the event payload contract, independent of the transport protocol version.
- `payload`: immutable facts needed by consumers. It should carry identifiers and relevant values, not a mutable reference to live world objects.
- `producer_id`: domain system or subsystem that produced the fact.
- `tick`: simulation tick in which the fact was committed.
- `ordinal`: order of this event within the tick, assigned by the scheduler.
- `causation_id`: command_id or event_id that directly caused this event, when applicable.
- `correlation_id`: trace grouping inherited from the initiating command when applicable.

Event identity is an opaque unique `event_id`. Ordering is guaranteed only within one ownership unit by `(ownership_unit_id, tick, ordinal)`; no total order across independent Regions is promised. `tick` and `ordinal` are assigned by the authoritative Region Scheduler. Consumers deduplicate by `event_id`. A global durable world_sequence is intentionally not required.

## 8. Event dispatch rules

- Domain events are produced as part of scheduler-controlled state transitions.
- External network callbacks do not publish domain facts directly. They submit commands; the scheduler emits events after validating and applying the transition.
- Event delivery is FIFO in the order events are enqueued by the scheduler.
- Events emitted while a dispatch phase is running are deferred to a later dispatch phase; no recursive/re-entrant event dispatch.
- Subscriber registration belongs to runtime setup/control plane, not arbitrary concurrent mutation during a tick.
- Subscribers execute in scheduler-controlled context as process-local best-effort observers. Subscriber exceptions are isolated so one observer cannot abort delivery to later subscribers. They are not a durable delivery mechanism and must not perform irreversible external effects. Retry/dead-letter policy for critical consumers remains open.
- An event consumer that wants a new domain action schedules a command for a later command phase; it does not invoke another command handler directly.
- PostgreSQL outbox rows and delivery leases are durable and commit with the authoritative state transition. ServerMultiRegionRuntime can start/stop an injected relay worker and reports dispatch health/counters. Delivery remains at-least-once: publisher acceptance followed by a crash before acknowledgement can redeliver the same event_id. Migration 0013 and PostgresInboxConsumer provide a transactional consumer-side Inbox: dedupe marker and consumer-side PostgreSQL writes commit together under a separate restricted DB identity. PostgresInboxPublisher bridges the relay to that Inbox locally in the initial single-server deployment. Consumer handlers must not perform arbitrary external I/O; further effects go to the consumer's own outbox. The first domain consumer is implemented in source but is not yet wired from application lifespan to the authoritative bot assignment event producer; remote broker transport remains deferred.

## 9. System interaction contract

A domain system may:
- read authoritative world state during its scheduled execution;
- perform its own domain transition only in the scheduler context;
- emit immutable domain events after a completed transition;
- enqueue commands/work for a later scheduler phase;
- maintain derived state that can be rebuilt from authoritative state/events.

A domain system may not:
- mutate world state from a network, timer, UI, or detached worker thread;
- call another system's private mutation methods;
- bypass the command/event boundary with direct cross-system calls;
- block the scheduler on long-running I/O or external services;
- treat a client snapshot as authoritative state.

For direct synchronous queries, a later read-only query interface may be defined. It must not expose mutable world objects and must not become an alternate write path.

## 10. Minimal interaction examples

### Player asks to mine a resource

1. Network Gateway authenticates the session and resolves actor/source.
2. It constructs `MineResource` with a unique command_id and requested resource coordinate/id.
3. Command Ingress validates the envelope and enqueues it in that source's FIFO.
4. Scheduler selects it and invokes the registered domain handler.
5. Handler checks current position, reachability, resource state, permissions, and action constraints.
6. On success, authoritative state transition is committed; handler emits `ResourceMined` or `ResourceDepleted` as appropriate.
7. Replication/persistence consumers receive the result through their own defined boundaries.

### Bot reports at the Terminal

1. Bot physically reaches the Terminal interaction point.
2. Bot submits a report command through the authorized internal producer path.
3. Scheduler validates physical presence and report contents.
4. Terminal/coordination domain logic records the report.
5. Scheduler emits `BotReportReceived`.
6. Headquarters consumes information only from that report; no direct remote bot-to-Headquarters path is introduced.

### A system reacts to an event

1. Resource system emits `ResourceDepleted`.
2. Event Dispatcher delivers it in a later scheduler event phase.
3. A subscribed task/coordination system updates derived state or queues a new command.
4. Any new world-changing action is executed in a subsequent command phase.

## 11. Current implementation mapping and gaps

Existing `app/game_runtime/contracts.py`:
- defines `world_id`, `command_id`, `actor_id`, `command_type`, `payload`, and `protocol_version`;
- validates detached immutable JSON payloads and computes canonical payload digests and semantic fingerprints;
- defines the six command lifecycle states and allowed transitions;
- keeps `source_id` outside the client-controlled envelope; trusted ingress supplies it to identity and Scheduler APIs. A future Network Gateway must authenticate the sender and stamp this value.

Existing `app/game_runtime/scheduler.py`:
- command handler registration requires `owner_system_id`, `read_resources`, and `write_resources`; scopes are validated before execution;
- issues callback-scoped resource capabilities; command resource updates and emitted events are staged;
- persists `RECEIVED`/`QUEUED`/ `EXECUTING` lifecycle transitions through the PostgreSQL receipt repository;
- commits authoritative state, result, terminal `COMPLETED` receipt, domain events, and outbox through one fenced PostgreSQL transaction;
- publishes prepared in-memory resource replacements only after the durable commit succeeds;
- restores pending commands and blocks Region readiness on unresolved command/system executions;
- uses bounded per-source queues and local DRR with command-count, cost, and processing-time budgets;
- exposes an internal durable command-status projection without returning the stored command payload. This is not an authenticated external API;
- retains only a bounded process-local diagnostic history in addition to durable receipts;
- isolates event subscriber exceptions; durable retry/dead-letter semantics for critical consumers remain open.

Existing `app/game_runtime/postgres_gameplay_persistence.py`:
- provides durable receipt lookup, insert-if-absent claims, compare-and-set transitions, pending/executing queries, and explicit unresolved-system queries;
- refuses to mark `COMPLETED` outside the authoritative commit boundary.

Existing `app/game_runtime/postgres_authoritative_commit.py` and migrations:
- atomically commit Region state, command result/receipt, domain events, and outbox under the installed Owner/Coordinator fence;
- serialize authoritative commit with fence installation at the PostgreSQL ownership-fence row;
- define restricted database procedures and PostgreSQL-side verification in migrations 0010–0011; deployment and independent privilege/trust-boundary verification remain open.

Existing `app/game_runtime/postgres_outbox_relay.py` and `app/game_runtime/postgres_event_inbox.py`:
- provide leased at-least-once delivery, a host-owned polling worker, a transactional consumer Inbox keyed by `(consumer_id, event_id)`, and a local `PostgresInboxPublisher` bridge;
- the Inbox validates event-content identity and commits the processed marker atomically with consumer-side PostgreSQL writes;
- consumer login provisioning, application lifespan injection, and authoritative bot assignment event emission remain open; the first domain consumer factory is registered in source. A remote broker transport is deferred until remote consumers are required.

The first production domain command-handler registration is `player.spawn` in
`app/game_runtime/player_actors.py`. It is an internal host-generated command, not
a client-callable command: it allocates a verified Headquarters slot, writes the
Region-owned `game.actors` resource, and stages `player.actor.spawned` in the
same Scheduler/PostgreSQL transaction. Other gameplay command handlers and their
authorization policies remain unimplemented. These are static source findings,
not runtime verification.

## 12. Stage 2 decisions and remaining work

Decisions now fixed:

1. Command identity is `(world_id, trusted source_id, command_id)`; the semantic fingerprint detects changed content under a reused ID.
2. `command_id` is an opaque retry-stable identifier, not a sequence number. FIFO within a source remains admission order; no cross-source total order is promised.
3. Command lifecycle states are `received`, `queued`, `executing`, `completed`, `rejected`, and `failed`.
4. Payloads are immutable detached JSON values with a canonical digest.
5. Handler atomicity is all-or-nothing across staged state changes and emitted events. External effects occur only after commit through an outbox boundary.
6. Event identity is `event_id`; order is `(ownership_unit_id, tick, ordinal)` within one Region. There is no global total order; consumers deduplicate by event_id.

Still to implement or decide:

1. Define receipt retention, archival, and tombstone policy. Idempotency keys must remain protected for the full retry/replay horizon; deleting a receipt must not make an old command executable again.
2. Audit every production command-handler registration and mutation path before enabling domain commands. The Scheduler already enforces owner-scoped read/write declarations and callback-scoped resource capabilities; the initial `player.spawn` handler is now registered in `app/game_runtime`; all other application/domain integrations must be audited as they are introduced. Captured mutable state, direct external mutation, I/O, and detached work remain outside the transaction and are prohibited for authoritative handlers.
3. Operator-led reconciliation for ambiguous `EXECUTING` receipts is implemented in migration 0012. The dedicated NOLOGIN `knowcraft_gameplay_reconciler` role can call one SECURITY DEFINER procedure to make an explicit `REQUEUE` or `FAIL` decision. The procedure locks the receipt, checks the exact semantic fingerprint and current status, and writes an append-only audit record in the same transaction as the decision. Runtime/fencer roles cannot call it or mutate/read the audit table. Deployment, operator-login provisioning, and per-handler side-effect review remain required. Never blindly replay a receipt.
4. Durable callback admission now requires `effect_policy=outbox_only` for every command handler and autonomous system update before the Region starts. This is an explicit fail-closed declaration and diagnostics surface, not a sandbox; Python code/dependencies still require review for captured state and direct I/O. `subscribe` is explicitly best-effort local-only; guaranteed external delivery must use Outbox consumers.
5. Expose command status through authenticated ingress/API. The internal Region-scoped status projection exists and omits the original command payload; `source_id` is a lookup key, not caller authentication.
6. Complete event-consumer delivery policy: define retry/dead-letter semantics for critical consumers and consumer-specific retention/archival for Inbox rows. The host lifecycle worker, PostgreSQL Inbox/deduplication adapter, and first Headquarters assignment-report consumer are implemented in source; application lifespan injection, consumer login provisioning, and authoritative event emission remain open.
7. Define authorization principals and independent fairness sources for internal producers; prevent source-ID creation from bypassing per-source quotas.
8. Classify immediate commands versus durable long-running tasks and define their interruption, cancellation, and progress semantics.

## 13. Reference basis

- Nakama authoritative multiplayer documentation: https://heroiclabs.com/docs/nakama/concepts/multiplayer/authoritative/
- Nakama MatchHandler source (queue ownership, serialized callbacks, bounded queues, input queue overflow): https://github.com/heroiclabs/nakama/blob/master/server/match_handler.go
- Game Programming Patterns — Event Queue: https://gameprogrammingpatterns.com/event-queue.html
- Game Programming Patterns — Command: https://gameprogrammingpatterns.com/command.html
- Game Programming Patterns — Observer: https://gameprogrammingpatterns.com/observer.html

These references establish patterns and concrete implementation behavior. Knowcraft's contracts are an adaptation for one persistent world and must not be described as having Nakama's exact guarantees.

## 8. First downstream domain consumer — Headquarters assignment report

The first durable consumer is `headquarters.assignment-reports.v1`. It accepts
`headquarters.assignment.completed.v1` and
`headquarters.assignment.failed.v1`. The event's `aggregate_id` must equal
payload `assignment_id`; payload identity includes `base_id`, `bot_id`, and
`task_type`. A failed report requires `error_code`; a completed report forbids it.
An optional `result` must be a JSON object.

The consumer writes an append-only row to
`gameplay_headquarters_assignment_reports`, keyed by
`(world_id, assignment_id)`. A second, distinct terminal event for the same
assignment is recorded in the append-only conflict ledger without overwriting the
first report. The conflict row and Inbox processed marker commit in one transaction.
These are consumer-owned projections, not the canonical assignment registry and
not a substitute for the future durable assignment repository.

The application builds `PostgresInboxPublisher` with
`create_headquarters_assignment_report_publisher()` and injects it as
`ServerMultiRegionRuntime(outbox_publisher=...)`. The relay does not hold the
Owner transaction open during delivery. Consumer Inbox identity, report insert,
and Inbox processed marker share one consumer PostgreSQL transaction. The relay
acknowledges only after that transaction commits. If handler validation or insert
fails, both Inbox and report writes roll back; if the process crashes after consumer
commit but before relay acknowledgement, redelivery is deduplicated by
`(consumer_id, event_id)`.

The consumer credential has SELECT/INSERT only on the report and conflict
projections; it cannot update/delete either. Runtime, fencer, operator, and PUBLIC
have no access.
No authoritative bot/Headquarters event producer or application lifespan wiring
is registered yet; those remain explicit integration steps.


## 14. Initial player actor bootstrap contract

The authenticated Gateway resolves `player_id` from the Oathkeeper-verified token.
It calls `ServerMultiRegionRuntime.ensure_player_actor`; the host derives the stable
`actor_id`, `source_id`, and `command_id`. The client cannot select any of them.
The Region's `game.actors` resource stores the durable player/actor association and
initial world-tile position. The `player.spawn` handler selects the first free
prevalidated Headquarters slot and emits `player.actor.spawned` through the Outbox.
After commit, Gateway sends `player.actor.ready` with the committed actor projection.

This first slice is limited to one published Headquarters Region and its two spawn
slots. The browser opens the authenticated WebSocket, applies the committed actor tile position, and sends direction-only `player.move` intents. The Headquarters Region validates each adjacent tile against published terrain, resources, object collision grids, and actor occupancy, then commits the new position and `player.actor.moved` event together. The client interpolates from committed events. Movement cannot leave the Headquarters Region; Region transfer, world-wide actor lookup, other gameplay commands, and general entity replication remain open.


## Initial published World snapshot

The authenticated server-to-client bootstrap uses three message types:

- world.snapshot.begin: immutable World metadata (World/version/layout/manifest digest, Region dimensions/count).
- world.region.snapshot: one Region's verified terrain artifact and its versioned object/resource layer payloads.
- world.snapshot.end: terminates the transfer and repeats World ID and expected Region count.

The Gateway emits the snapshot only after session authentication and committed player actor readiness. It obtains data from the already-loaded PublishedWorldSnapshot; it does not regenerate terrain, read client-supplied coordinates, or mutate gameplay state. Before projection, the server checks exact World/Region coverage, manifest digest sets, terrain artifact digests, and each layer against its pinned generation request.

The browser rejects incomplete/duplicate Region transfers and does not start WorldBootstrap until the complete publication has arrived. WorldBootstrap builds terrain, resource anchors, and building group placements from the received artifacts. These messages contain immutable World Creation data only: mutable game.actors, depleted resources, bots, and other live Region resources are not included. A separate versioned runtime snapshot and domain-event replication contract remains required before gameplay commands are enabled.


## Mutable Region state replication

After the immutable World snapshot, the Gateway sends `world.runtime.snapshot.begin`, one `world.region.runtime.snapshot` per Region, and `world.runtime.snapshot.end`. Each Region projection contains `region_id`, committed `state_version`, and the allowlisted `actors` array. Live committed events use `world.region.event` with `event_id`, `region_id`, `state_version`, `event_index`, `event_type`, and payload.

The per-Region cursor is ordered by (`state_version`, `event_index`). Snapshot state and version come from one PostgreSQL row; Domain Events are inserted in the same transaction and stamped with that version. Replay starts strictly after the snapshot version. Outbox claim/ack is not used as a client cursor. The reducer applies `player.actor.spawned` and `player.actor.moved` to the allowlisted actor projection. The Gateway accepts only the direction-only `player.move` command at this stage. Bots, resource depletion, building state, actor transfer, and other gameplay commands remain outside this protocol.


Gateway polling uses a single bounded batch query across all Region cursors. Results are ordered by Region-local state version and event index, with Region identity as a tie-breaker; the client maintains independent cursors per Region and no global ordering is implied.

### Direction-only player movement request

The only currently accepted client gameplay command is:

- envelope: `type=world.command`, `protocolVersion=1`, verified `worldId`, client-generated UUID `commandId`;
- payload: `{type: "player.move", direction: "north" | "south" | "east" | "west"}`.

The client does not send `actor_id`, `player_id`, `source_id`, Region identity, or destination coordinates. The Gateway derives player identity from the Oathkeeper token and the stable actor/source IDs from the trusted host mapping. The host admits the command only to the locally owned Headquarters Region under its current ownership epoch. The Region handler computes the adjacent cell and checks the published walkability mask and actor occupancy. Gateway's `world.command.queued` response means admission only; the authoritative movement fact is `player.actor.moved` inside `world.region.event`, emitted only after the fenced state/receipt/event/outbox transaction commits. A blocked move commits its command outcome without a movement event. The actor cannot cross the Region boundary until the atomic dual-Region transfer protocol is implemented. Its normative design is in `region-actor-transfer-protocol.md`; this document does not imply that transfer is currently executable.

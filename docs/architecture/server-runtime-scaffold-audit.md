# Server Runtime Scaffold — Static Audit

> Implementation navigation: [Hierarchical implementation roadmap](server-runtime-implementation-roadmap.md). The roadmap maps each finding to L1 architecture, L2 subsystem, L3 module, and ordered L4/L5 work stages.

**Branch:** `feature/assistant-tts-improvements`  
**Review:** 2026-12-31 static re-audit after PostgreSQL authoritative commit, receipt integration, Outbox relay host lifecycle, transactional Inbox, Headquarters report consumer, fencing hardening, and scheduler fixes; source inspection only.  
**Scope:** `app/game_runtime/`, current architecture documents, and startup registration.  
**Method:** source inspection only. No tests, CI, workflows, or runtime were executed.

## 1. Executive summary

The repository contains a substantial server foundation: a per-Region Scheduler, bounded per-source command queues with DRR, system dependency ordering, capability-scoped in-memory resources, a chunk-to-Region directory, local durable placement snapshots, PostgreSQL authoritative commit/receipt/event/outbox adapters, a host-owned optional Outbox relay, a restricted transactional Inbox, an append-only Headquarters assignment-report consumer, and explicit gameplay-persistence/lifecycle contracts.

It is not yet a complete server-authoritative multiplayer runtime. Stage 1 now closes the local command-admission gaps, but the remaining work is still concentrated at enforcement and integration boundaries:

- full lifecycle orchestration, recovery, and generation-aware supervision are not implemented;
- network sender identity is not established by a server gateway;
- durable command identity, receipt deduplication, PostgreSQL atomic commit, and DB fence-row serialization now exist; migrations 0010–0011 implement typed SECURITY DEFINER write procedures, runtime/fencer privilege separation, and pgsodium-backed database verification of remote Coordinator Ed25519 attestations; deployment and independent verification of those controls remain outstanding;
- in-memory resource staging still does not roll back captured mutable references or external side effects; domain handlers require review against that boundary;
- Region hosting has a provisional first-successful-tick readiness/admission gate, but full generation-aware lifecycle supervision, recovery, drain, and checkpoint orchestration are not implemented;
- PostgreSQL commit, receipt, event/outbox, Inbox, Headquarters report/conflict projections, and recovery-read adapters exist in source; the authoritative assignment repository, checkpoint lifecycle, and recovery executor remain missing;
- the server runtime is not yet connected to the FastAPI application lifecycle or browser gameplay.

**Overall assessment:** good architecture scaffold, but do not treat it as production multiplayer authority yet.

## 2. Findings

### RESOLVED IN STAGE 1 — Local command admission is gated

**Where:** `region_runtime.py:ServerMultiRegionRuntime.submit_command`, `_run_region`, `stop`; `scheduler.py:bind_command_admission`, `submit_command`.

The Region host now opens admission only after the first Scheduler tick completes successfully. It closes admission before shutdown, and failed/stopped/not-ready Regions reject commands. A hosted Scheduler is bound to a private host token, so callers using the exposed Scheduler object cannot enqueue commands directly.

**Remaining boundary:** this is a local readiness/admission gate, not the full `RegionLifecycleController`. Recovery, generation transitions, drain/checkpoint orchestration, and distributed fencing remain future work.

### RESOLVED IN STAGE 1 — Local ingress requires an explicit ownership epoch

**Where:** `region_runtime.py:ServerMultiRegionRuntime.submit_command`, `submit_command_at`.

Both ingress methods now require an explicit integer `ownership_epoch`; missing, boolean, or stale values are rejected. The current owner server ID is checked against the local Control Plane placement before queue admission.

**Remaining boundary:** this is a local ingress metadata check, not proof of distributed ownership. The authoritative PostgreSQL commit separately validates the installed Owner fence, Coordinator grant metadata, lease, and proof under the database fence-row lock. A Network Gateway must attach trusted server-side identity and epoch; callers must not derive them from client data.

### RESOLVED — Command envelopes are detached and immutable

**Where:** `contracts.py:CommandEnvelope.__post_init__`, `_normalize_json`, `_freeze_json`.

The envelope validates JSON-compatible payload data, rejects unsupported/non-finite values and excessive nesting, detaches nested values, freezes mappings/sequences, and computes a canonical SHA-256 payload digest. The semantic fingerprint includes command meaning independently of transport identity.

**Boundary:** immutability prevents post-construction payload mutation. Durable deduplication is implemented in PostgreSQL; durable status query/API and trusted network ingress remain missing.

### PARTIAL — Receipt-backed authoritative commit is integrated; status API/reconciliation remain open

**Where:** `contracts.py:CommandIdentity`, `CommandEnvelope.fingerprint`, `COMMAND_STATUS_TRANSITIONS`; `gameplay_persistence.py:CommandReceipt`, `CommandReceiptRepository`; `scheduler.py:submit_command`, `_process_commands`.

The receipt contract defines the composite identity `(world_id, trusted source_id, command_id)`, semantic fingerprint, insert-if-absent claim, and compare-and-set transitions. Scheduler admission persists RECEIVED then QUEUED; restored pending commands are advanced to QUEUED; execution persists EXECUTING; COMPLETED is written only by the atomic PostgreSQL commit. CommandResult remains process-local diagnostics.

**Current guarantee:** PostgreSQL commits Region state, command result, COMPLETED receipt, domain events, and outbox rows in one transaction under the current Owner/Coordinator fence. A persisted EXECUTING receipt after restart remains ambiguous and blocks readiness until reconciliation. The in-memory ResourceRegistry is staged and published only after COMMIT; it is not an independently durable object store.

**Remaining TODO:** expose trusted durable status retrieval, complete operator reconciliation for ambiguous outcomes, and review every domain handler for captured mutable references/external side effects. Keep `source_id` assigned by trusted server ingress.

### RESOLVED WITH EXPLICIT LIMITS — Declared command writes have an in-memory transaction boundary

**Where:** `scheduler.py:ServerSimulationScheduler._process_commands`; `resources.py:CommandResourceTransaction`.

Command handlers receive declared resource capabilities. Resource replacements and emitted command events are staged and published together only after successful handler completion; handler failure discards the staged transaction.

**Boundary:** this is not a general rollback mechanism. Mutations through captured references and external side effects are outside the transaction and forbidden by the handler contract. Durable commit is provided separately by PostgreSQL after resource staging; the local resource transaction itself is not durable. Domain handlers still need review against this boundary before critical gameplay work is connected.

### P2 — Region startup is not supervised by the lifecycle contract

**Where:** `region_runtime.py:ServerMultiRegionRuntime.start`, `_run_region`.

The host still starts one thread per local Region directly and does not use the formal `RegionLifecycleController`. It now performs one initial Scheduler tick before opening local command admission, and reports local starting/running/stopped/failed status. It still does not perform ownership recovery, generation-aware READY -> RUNNING transitions, checkpoint drain, or supervised restart. If thread creation fails partway through, the instance is not reusable; startup is explicitly one-shot.

**Risk:** host startup success is not equivalent to Region readiness; partial startup is difficult to reason about.

**TODO:** add a per-Region lifecycle coordinator and supervisor. Track startup outcome for each Region separately. Define retry as a new lifecycle generation, not reuse of an arbitrary half-started scheduler.

### RESOLVED — DRR cost configuration cannot make commands permanently ineligible

**Where:** `scheduler.py:ServerSimulationScheduler.__init__`, `_process_commands`.

The Scheduler validates `max_command_cost <= max_command_cost_per_tick` and rejects handler-estimated costs above the configured maximum before execution.

**Status:** this configuration deadlock was corrected; no tests were run as part of this static review.

### PARTIAL — Local event subscriber failures are isolated; system failures still stop the Region

**Where:** `scheduler.py:ServerSimulationScheduler.step`.

Local event handlers are now isolated individually: an exception is logged and later subscribers still run. An exception from `system.update()` still fails the Region tick and stops that Region.

**Remaining risk/TODO:** system criticality is not classified. Define explicit per-system failure policy (stop, degrade, or isolate) and ensure critical state-transition failures cannot be silently ignored.

### P2 — Two runtime hosts overlap

**Where:** `runtime.py:ServerWorldRuntime`, `region_runtime.py:ServerMultiRegionRuntime`.

The former owns one world Scheduler thread; the latter owns multiple Region Scheduler threads. Both expose lifecycle and activity/shutdown responsibilities.

**Risk:** future wiring may accidentally instantiate both, creating competing lifecycle owners or unclear authority.

**TODO:** declare `ServerMultiRegionRuntime` as the target host. Keep `ServerWorldRuntime` clearly marked as legacy/single-Scheduler foundation, then decide when to deprecate it. Do not silently remove it while existing imports may depend on it.

### P2 — Activity listeners are not isolated or synchronized

**Where:** `activity.py:ServerWorldActivityManager`; current consumer: `runtime.py:ServerWorldRuntime`.

Mode and listener collections are mutated without an internal lock. Listener callbacks execute inline; an exception interrupts notification of later listeners. The legacy single-Scheduler host subscribes and forwards mode requests to its Scheduler. The canonical `ServerMultiRegionRuntime` does not currently subscribe to this manager, so this is not yet a multi-Region activity policy.

**Risk:** concurrent control requests may race, and one listener can prevent others from receiving a mode change. Do not assume activity changes currently propagate to every hosted Region.

**TODO:** decide whether activity policy is scheduler-thread-owned or thread-safe. If cross-thread calls remain supported, protect state and isolate callback failures; define explicit multi-Region mode propagation as part of lifecycle integration.

### P2 — Event and gameplay record contracts still need semantic decisions

**Where:** `scheduler.py:SimulationEvent`, `gameplay_persistence.py`.

The Scheduler's in-memory `SimulationEvent` is a transient dispatch object: its payload is not detached/frozen and it has no durable event identity or sequence. Separately, `DomainEventRecord` declares `event_id`, `aggregate_version`, and `event_index`; recovery reads now preserve the explicit `event_index` order within each aggregate version. Cross-aggregate/Region-wide ordering and consumer deduplication remain separate contracts. Assignment status remains free-form, and assignment ownership/Region scope plus checkpoint compatibility still need decisions.

**TODO:** finalize cross-aggregate ordering, event schema evolution, consumer inbox/deduplication, assignment semantics, and checkpoint compatibility. PostgreSQL domain-event/outbox tables and the standalone delivery-lease adapter already exist; host lifecycle integration and recovery execution remain open.

### P2 — Control Plane persistence is local metadata durability only

**Where:** `persistence.py:SQLAlchemyWorldControlPlaneRepository`, `control_plane.py:WorldControlPlane`, `app/database.py`.

The SQLAlchemy repository persists placement snapshots through the application's current SQLite engine. Optimistic revision checks protect the local snapshot against stale writers sharing that database. They do not provide membership, leader election, quorum, lease expiry, or fencing across isolated servers. The repository is a persistence adapter; SQLite is the current backend configuration.

**Risk:** it would be unsafe to interpret `validate_ownership()` as proof of exclusive distributed authority.

**TODO:** retain this SQLite-backed repository as the initial single-server placement scaffold. The etcd v3 Control Plane adapter and Region ownership protocol now exist in source, but production etcd provisioning, security, quorum, and failure behavior must be validated before multi-server use.

### P2 — Scheduler tick and world host are not application-wired

**Where:** `app/game_runtime/`, application startup, `postgres_outbox_relay.py`.

The Region runtime is not yet started through the FastAPI lifespan with a defined world/Region configuration. Browser-side bot coordination and world mutations are not connected to these server contracts. The Outbox relay worker is integrated into the canonical host lifecycle when a publisher is injected; the local PostgresInboxPublisher bridge and Headquarters assignment-report consumer factory exist in source, but application lifespan injection, consumer credential provisioning, and authoritative bot assignment event production remain open. Exporting `ServerMultiRegionRuntime` from the package does not wire or start it.

**TODO:** first define configuration and application lifecycle ownership; then wire exactly one authoritative host and the outbox relay. Do not connect the browser's current BotManager directly to server internals.

## 3. What is already structurally sound

- **Single-writer execution:** commands and system updates execute on the Scheduler owner thread.
- **Bounded ingress:** global and per-source command queue limits prevent unbounded command growth.
- **Fairness foundation:** per-source DRR avoids one busy source monopolizing the entire command phase. Global fairness across multiple Regions still needs a higher-level quota/dispatcher.
- **Explicit system dependencies:** initialization and update order are calculated from dependency graphs; cycles and missing references are rejected.
- **Resource ownership:** each registered resource has one declared writer, and systems receive scoped capabilities rather than direct registry access.
- **Region mapping:** each chunk maps to at most one Region; Region chunk sets are validated as four-way connected.
- **Metadata concurrency:** local Control Plane snapshots use optimistic revision checks.
- **Recovery boundaries:** gameplay records and planner interfaces are separated from the Region lifecycle; no premature concrete recovery engine remains.

## 4. Comparison with established systems

| Reference | Mature mechanism | Knowcraft adaptation |
|---|---|---|
| Microsoft Orleans | Ordered lifecycle stages; persistent state is restored as part of activation before normal request handling | Keep explicit Region readiness barriers; do not copy virtual-actor activation semantics |
| Akka Cluster Sharding / Persistence | Explicit shard handoff, ownership relocation, event replay and snapshots as distinct mechanisms | Add an explicit Region handoff protocol later; keep event journal and checkpoints as separate contracts |
| BigWorld | Spatial Cell ownership, real/ghost entities, Base-backed recovery paths | Keep spatial ownership as the model; add ghost replication and entity migration only when their contracts are needed |
| Nakama | Authoritative simulation loop can continue independently of connected players | Preserve continuous world simulation; a persistent Region is not identical to a match instance |

References:
- Orleans lifecycle: https://dotnet.github.io/orleans/docs/host/silo-lifecycle/
- Orleans grain lifecycle: https://dotnet.github.io/orleans/docs/grains/grain-lifecycle/
- Akka Cluster Sharding: https://doc.akka.io/libraries/akka-core/current/typed/cluster-sharding-concepts.html
- Akka Persistence: https://doc.akka.io/libraries/akka-core/current/typed/persistence.html
- BigWorld server programming guide: https://howarduong.github.io/github.io/doc/html/server_programming_guide/ch16.html
- Nakama authoritative matches: https://heroiclabs.com/docs/nakama/concepts/multiplayer/authoritative/

## 5. Recommended order of future work

1. [x] **Close local command admission:** readiness gate, explicit ownership epoch, one validation path, and protection against direct hosted-Scheduler ingress.
2. **Current stage — deploy and independently verify Stage 2A Gate A:** install pgsodium, apply migrations 0009–0011, provision Coordinator public keys and separate database logins, then verify effective privileges and Gateway credential isolation. The read-only catalog verifier is available at `scripts/postgres_gameplay_gate_a_verify.sh`; it checks migration head, role attributes/memberships, table and function ACLs, SECURITY DEFINER/search_path, and the pgsodium verifier owner. The source implementation is present; deployment evidence and controlled negative credential tests are not.
3. **Complete Region lifecycle orchestration:** ownership validation -> recovery plan -> system initialization -> READY -> RUNNING; independent failure supervision per Region.
4. **Define system update failure policy;** DRR cost invariants and local subscriber isolation are implemented.
5. **Define authenticated Network Gateway and application hosting:** trusted source identity, FastAPI lifespan, world/Region configuration, clean shutdown.
6. **Only then connect domain systems and gameplay persistence providers.**
7. **Later:** multi-server consensus-backed placement, cluster-wide ownership transfer, replication, and remote Workers. PostgreSQL commit-time fencing is already implemented in source; production deployment and multi-node durability evidence remain separate gates.

This order closes correctness gaps before adding more distributed infrastructure. Local rejection currently returns `False`; structured rejection reasons are a diagnostics/API improvement, not a claim of the current implementation.

## 6. Scope intentionally not implemented

This audit does not claim completed gameplay recovery, distributed consensus deployment, remote workers, entity migration, browser integration, or a production network gateway. The repository now contains ORM/schema and adapter source for gameplay recovery, outbox/inbox delivery, and the Headquarters report projection, but their operational lifecycle and domain producer wiring remain incomplete. It also contains the PostgreSQL authoritative commit foundation and source implementation of the restricted write boundary, including database-side remote Coordinator signature verification. It also contains an etcd v3 Control Plane adapter, Region ownership protocol, and Coordinator attestation primitives; these are source implementations, not evidence of a provisioned or operational multi-server deployment. The target database has not been provisioned or independently verified here; production lifecycle integration and recovery orchestration also remain incomplete.

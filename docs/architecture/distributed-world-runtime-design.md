# Knowcraft Distributed World Runtime — Architecture Baseline

Status: **Architecture direction — accepted decisions, implementation contracts pending**  
Scope: one persistent world, multiple Regions, an initial single-Linux-server deployment, and a scale-out path to multiple physical servers with cooperative execution within a Region.

This document defines the long-term world/runtime architecture and its incremental deployment path. Knowcraft starts on one ordinary Linux server with PostgreSQL; multi-server capabilities are added only when required. This document does not claim that distributed execution is implemented.

## 1. Purpose

Knowcraft operates one continuous persistent world. The world is divided into 16×16-cell chunks. Adjacent chunks are grouped into Regions. A Region is a logical simulation and coordination domain; it is not required to be rectangular or have a fixed size.

The runtime must use the available capacity of the initial server and later expand across additional servers or within one Region when required. Deployment size must not change authoritative ownership, fairness, bounded-work, or recovery guarantees.

## 2. Accepted architectural decisions

1. **One world.** There is one persistent shared world, not independent player worlds.
2. **Chunk geometry.** The world is partitioned into chunks of 16×16 cells.
3. **Flexible Regions.** A Region is a connected set of chunks. Its size and shape may change.
4. **One chunk owner.** Every chunk belongs to exactly one Region at a time.
5. **Region scheduler.** Each Region has its own scheduler and advances independently; there is no global simulation tick.
6. **One active Region Coordinator.** Each Region has one active Coordinator at a time.
7. **Cooperative execution.** A Region may use multiple server processes as Workers. Work may be divided spatially, by subsystem, or by a combination of both.
8. **Flexible placement.** A physical server may host multiple Region runtimes and/or Worker assignments, subject to its measured capacity.
9. **Hybrid balancing.** The system maintains a stable baseline allocation and automatically adapts it when load changes persistently. It must avoid oscillation and unnecessary movement.
10. **Failure recovery.** Worker failure causes its work to be reassigned when capacity permits. Coordinator failure triggers automatic election/replacement.
11. **Single-writer ownership.** Every authoritative state ownership unit has at most one active writer. Different disjoint ownership units may have different owners. No two servers may concurrently commit the same authoritative state.
12. **No shared process memory assumption.** Servers communicate through explicit messages and durable/shared infrastructure contracts, never by assuming common memory.
13. **Fairness.** Work admission and execution remain fair across players and independently identified internal producers. A single source must not monopolize a Region or server.
14. **Bounded work.** Queues and execution budgets remain bounded. Overload results in explicit backpressure, rejection, or controlled degradation, not unbounded buffering.
15. **Recovery guarantees remain data-specific.** Critical state and completed outcomes recover exactly; movement and resumable progress may recover from checkpoints; ephemeral presentation state is rebuilt.
16. **Incremental implementation.** The existing single-process runtime is retained as the initial implementation substrate for one Region. Distributed capabilities are added behind explicit contracts; old and new authoritative writers must never run concurrently for the same state.
17. **Workload-class capacity policy.** Server capacity is budgeted across player-facing work, critical world work, bot work, and background/infrastructure work. Player responsiveness is the first optimization target among safely deferrable work, while critical commits and invariants retain protected service.
18. **Local capacity veto.** A cluster placement planner may propose work placement, but the receiving server independently accepts or rejects new work against its projected safe capacity and protected reserve.
19. **Execution fidelity is operation-defined.** Domain operations declare when result/event-driven, coarse, or detailed simulation is valid. Runtime optimization may skip irrelevant computation but may not change authoritative game rules or logical world time.
20. **Presentation is not simulation authority.** Client animation/status is a projection of authoritative operation state; it cannot establish or commit a gameplay outcome.

### 2.1 Initial deployment and scale-out decision

The accepted starting topology is one ordinary Linux server running the Knowcraft server runtime and PostgreSQL. The runtime and database may share that host initially. This is a deliberate low-complexity starting point, not a claim of hardware high availability: loss of the host makes the service unavailable until recovery.

The design must preserve explicit process/service boundaries so additional application servers and database nodes can be introduced without redesigning Region ownership, command identity, persistence contracts, or the authoritative commit boundary. Do not deploy a multi-node HA stack solely for the single-host phase.

When PostgreSQL must become highly available across multiple machines, evaluate a ready-made HA solution; Patroni + etcd is the current preferred candidate, not an installed or production-approved configuration. A consensus-backed distributed Control Plane is also a scale-out capability, separate from PostgreSQL HA. The local Control Plane scaffold remains appropriate for the initial single-server phase.

Backups and restore procedures are required from the beginning but are not substitutes for HA. Patroni, etcd, PostgreSQL replicas, automated promotion, and distributed Control Plane membership/ownership are explicitly deferred until multi-server deployment.

## 3. Spatial and execution model

### 3.1 Chunk

A Chunk is a stable spatial unit identified by world coordinates. It contains 16×16 cells. Chunk identity does not change when Region grouping or server placement changes.

### 3.2 Region

A Region is a connected set of chunks with one Region Coordinator and one Region Scheduler. Region boundaries may be changed by a controlled repartition operation:

- split one Region into multiple Regions;
- merge adjacent Regions;
- transfer selected chunks between adjacent Regions.

Repartitioning is an ownership transition, not an ordinary gameplay operation. It must preserve state and prevent overlapping active writers.

### 3.3 Physical server

A physical server is a failure and capacity domain. It can host several runtime roles, including Region Coordinator, Region Scheduler, Worker, gateway, or control-plane service, if resource limits permit. Logical roles do not require separate physical machines in the first implementation.

### 3.4 Region Coordinator and Workers

Each Region has exactly one active logical Coordinator. A physical server may host multiple Region Coordinator instances, one for each Region it coordinates. The Coordinator owns Region-level coordination: work planning, assignment, membership view for the Region, overload policy, and coordination of ownership changes. It must not become a mandatory executor for all simulation work.

Workers execute assigned bounded work. They may process spatial partitions, subsystem workloads, or mixed assignments. A Worker does not gain authority to commit authoritative state merely because it computed a result.

### 3.5 Owner and Coordinator are separate roles

**Owner** and **Coordinator** represent different logical permissions and responsibilities:

- An **Owner** is the current authority for a specific authoritative ownership unit. It validates and commits state changes for that unit, and enforces the current ownership epoch/fencing token at the commit boundary. The exact granularity of ownership units remains an explicit design decision; it must not be assumed that one Owner necessarily owns an entire Region.
- A **Coordinator** organizes work for one Region: it plans and assigns tasks, manages the Region's Worker assignments, monitors load and progress, and coordinates handoff/recovery procedures. It does not gain commit authority merely by coordinating the Region.
- A **Worker** performs assigned computation and returns a result. It cannot commit authoritative state unless it separately holds the Owner role for the exact ownership unit and current epoch; ordinary Worker assignments do not grant that authority.

These roles are logically separate even when co-located in one process or on one physical server. A server may host several Region Coordinators, multiple Owner instances for disjoint ownership units, and Worker assignments, subject to capacity. The Coordinator for a Region may therefore be moved or replaced without automatically transferring ownership of the Region's authoritative state. Conversely, changing an ownership unit's Owner does not by itself require replacing the Region Coordinator.

The key invariant is that coordination authority never implies state-commit authority. Every authoritative commit must be fenced against the current Owner and epoch, regardless of which server computed the result or coordinated the task.

## 4. Authority and state ownership

The single-writer rule applies to an explicit **authoritative ownership unit**, not indiscriminately to the whole Region.

- Each ownership unit has one active Owner identified by a monotonically increasing ownership epoch/fencing token.
- Only the current Owner may commit authoritative changes for that unit; the current Owner and epoch must be checked at the commit boundary, not only when a command enters a queue.
- A Worker may perform read-only or isolated computation against a versioned input snapshot and return a result.
- The Owner validates the result against the relevant version/epoch and commits it, or rejects it as stale.
- If a workload needs independent authoritative writes on multiple servers, its state must first be divided into disjoint ownership units with explicit cross-unit message/transaction semantics.
- A Region Coordinator organizes work and ownership transitions but does not automatically own the state of the Region or any ownership unit.
- Owner and Coordinator may be co-located, but their permissions remain distinct. Coordinator replacement must not implicitly grant or transfer commit authority.

This distinction allows parallel computation without allowing two servers to mutate the same authoritative state.

## 5. Logical control-plane model

The control plane is a logical responsibility, not necessarily a separate service/process in the initial single-server implementation. A distributed consensus-backed Control Plane is introduced only when multi-server membership and ownership coordination are required.

The local directory/placement implementation exists in `app/game_runtime/control_plane.py` as `WorldControlPlane`. It maintains registered server-node identities, Region definitions, chunk-to-Region lookup, Region placement, and ownership/coordinator epoch metadata. Owner grant issuance is a separate responsibility implemented by the PostgreSQL-backed local provider in `app/game_runtime/postgres_local_control_plane.py`. `ServerMultiRegionRuntime` restores durable placement, creates local scheduler shells for Regions assigned to its server identity, seals placement at startup, and routes commands by Region ID or world chunk coordinate. A supplied stale ownership epoch is rejected before command admission.

Metadata snapshots are stored atomically in the existing SQLAlchemy database through `app/game_runtime/persistence.py` (`game_world_control_plane`). Writes use a monotonically increasing snapshot revision and optimistic concurrency checks. The model is registered during `initialize_database()`. On restart, server identities are restored with liveness `UNKNOWN`; a server becomes locally `ACTIVE` only when that process registers itself. Region placement and ownership/coordinator epochs survive restart, while scheduler systems and handlers must be configured again.

The `WorldControlPlane` remains a local placement-metadata boundary, not distributed consensus or Owner grant issuer. Its SQLAlchemy repository is not a substitute for a consensus-backed metadata store. Metadata is immutable after `seal()`; live reassignment and distributed Coordinator election are not implemented. The separate PostgreSQL Local Control Plane persists single-host Owner grants and leases and is not multi-server consensus. The current multi-Region host executes only Regions assigned to its own local server identity.

It maintains and coordinates:

- server membership and health;
- server capacity and current load reports;
- chunk-to-Region mapping;
- Region-to-server placement;
- active Region Coordinator and its epoch;
- Worker assignments and their epochs;
- controlled Region split/merge/repartition operations;
- recovery and reassignment after server failure.

The control plane must itself avoid becoming a single point of failure. Its authoritative metadata and Coordinator election require a fault-tolerant consensus/lease mechanism with fencing. A stale or partitioned Coordinator must be unable to issue valid assignments after a newer Coordinator epoch is granted. Authoritative state commits require the current Owner and its separate ownership epoch; Coordinator authority never grants commit permission.

The detailed consensus implementation and metadata storage technology are intentionally not selected in this document.

## 6. Work placement and balancing

The accepted policy is hybrid:

1. Maintain a baseline assignment of Regions and Worker responsibilities.
2. Continuously collect bounded, low-cost measurements: CPU, memory, queue depth, scheduler lag, task cost, and inter-server communication cost.
3. Distinguish sustained overload from short spikes using windows and hysteresis.
4. Evaluate candidate moves using capacity, workload, locality, communication overhead, and remaining headroom.
5. Reassign only when the expected benefit exceeds transfer and coordination cost.
6. Apply Worker/task reassignment through an explicit assignment handoff and assignment generation; transfer authoritative state ownership only through its separate ownership handoff and new ownership epoch.
7. Retain reserve capacity for recovery and temporary load concentration.

Chunk count is not a sufficient load metric. A small Region with many active bots may cost more than a large quiet Region.

### 6.1 Capacity admission and overload protection

Capacity is multidimensional and workload-aware; it is not inferred from Region count or a single utilization percentage. Each server protects a reserve for runtime overhead, critical state transitions, recovery, and short spikes. The cluster placement planner proposes candidate work and destinations, but the receiving server has a local veto based on projected load and its safe operating envelope.

Workload classes initially distinguish player-facing work, critical world work, bot work, and background/infrastructure work. Player-facing responsiveness receives the strongest service priority among work that may safely be delayed or degraded. Critical commits and invariant-preserving work retain protected capacity and must never be starved or discarded. Per-source fairness remains in force within priority classes.

The conceptual capacity states are NORMAL, CONSTRAINED, SATURATED, and CRITICAL. Thresholds, resource weights, reserve sizes, and observation windows remain deferred until representative measurements exist. Transitions require hysteresis. Under insufficient cluster capacity, the system degrades eligible work rather than overloading surviving servers.

Work placement is independent of state ownership: a bounded task or subsystem assignment may move to another Worker without moving its Region or ownership unit. Only an explicit ownership handoff changes the Owner. Worker results remain subject to input-version validation and commit-time fencing by the Owner.

### 6.2 Simulation execution fidelity

The world clock continues at the same logical pace regardless of player presence. Resource savings come from avoiding unnecessary evaluations, not slowing the world. Domain operations declare which execution fidelity levels preserve their rules: result/event-driven, coarse, or detailed simulation.

An operation such as uncontested mining may be represented by authoritative operation state, a due completion, and a client-facing MINING presentation status without simulating every tool movement. The presentation animation is not evidence of completion. Combat with a player and other interactions whose intermediate steps affect gameplay require detailed simulation. Operation-specific rules govern interruption, cancellation, progress preservation, and promotion to detailed execution.

Detailed contracts are maintained in [server-capacity-and-work-placement-design.md](server-capacity-and-work-placement-design.md) and [simulation-execution-fidelity-design.md](simulation-execution-fidelity-design.md).

## 7. Implementation hierarchy and roadmap

The implementation order is maintained in [server-runtime-implementation-roadmap.md](server-runtime-implementation-roadmap.md). It maps the accepted L1 world architecture to L2 subsystem contracts, L3 source modules, and ordered L4/L5 implementation tasks. Source module docstrings use `ROLE / FLOW / LEVELS / NEXT / TODO` so each file points back to its architectural responsibility and current next step.

## 7. Region lifecycle

A source-level audit of the current scaffold, including prioritized correctness gaps and comparison with Orleans, Akka, BigWorld, and Nakama, is maintained in [server-runtime-scaffold-audit.md](server-runtime-scaffold-audit.md). The Python modules also carry short ROLE/FLOW/TODO notes at the point of implementation.


The per-Region startup, readiness, command-admission, failure, and shutdown contract is defined in [region-runtime-lifecycle-design.md](region-runtime-lifecycle-design.md). The lifecycle is independent per Region: a Region may remain unavailable while other ready Regions continue running.

The current `ServerMultiRegionRuntime.start()` implementation still starts scheduler threads directly. The lifecycle document and `region_lifecycle.py` currently define architecture contracts only; they do not imply that recovery gates, readiness supervision, drain, or distributed fencing are implemented.

## 8. Failure and recovery

### Worker failure

- Detect loss using cluster membership/health signals with bounded suspicion and timeout policy.
- Fence the failed Worker assignment.
- Identify unfinished work and its durability class.
- Reassign resumable work to available Workers.
- Recover exact critical outcomes from durable records and deduplicate retries.
- If capacity is insufficient, preserve critical work and apply explicit limits/degraded service to non-critical work.

### Coordinator failure

- Elect or activate a replacement Coordinator through the control-plane membership protocol.
- Grant a strictly newer Coordinator epoch.
- Require all state-changing operations to carry and validate the current fencing epoch.
- Recover Region coordination state from durable metadata and reconcile in-flight assignments before resuming.
- A recovered old Coordinator remains fenced and cannot resume authority using its old epoch.

### Server/network partition

Loss of connectivity is not proof that a server has stopped executing. The system must prefer safety over availability for authoritative writes: no new owner is allowed to commit until the old owner is fenced by a mechanism that every commit path enforces.

## 9. Inter-Region communication and entity movement

Region boundaries are explicit message boundaries. Cross-Region commands/events use stable IDs, ordering metadata, deduplication, bounded delivery, and durable outbox/inbox semantics where critical.

An entity crossing a Region boundary is transferred through an ownership handoff:
- destination prepares to receive;
- source stops admitting new authoritative work for the entity;
- critical state and pending durable work are transferred or recovered;
- ownership epoch advances and destination becomes the only writer;
- routing is updated;
- stale messages are rejected or forwarded under a bounded compatibility rule.

Ghost/replica state may support observation and locality but is never authoritative for writes.

## 10. Persistence and recovery

The previously accepted hybrid recovery model remains:

- **Exact durable state:** inventory, resource depletion, buildings, task assignments/results, production completion, Terminal reports/observations, command receipts, and critical cross-boundary events.
- **Checkpointed state:** player/bot positions, movement progress, and resumable execution progress.
- **Ephemeral state:** animation, render queues, caches, and transient presentation.

PostgreSQL is the selected transactional gameplay database. Critical state transition, event journal, command receipt, and outbox record must be committed atomically where the operation crosses a durable boundary. At-least-once delivery plus idempotent consumers is preferred over assuming exactly-once transport.

The gameplay database is not the simulation authority: the Owner executes authoritative simulation decisions. In the initial single-server mode, PostgreSQL also durably serializes Local Control Plane grant issuance; in distributed mode, a consensus-backed Control Plane grants Owner authority. In both modes PostgreSQL remains the final commit gate and independently enforces the installed Owner identity and fencing epoch on every authoritative write.

### 10.1 Durable gameplay contracts (architecture scaffold)

The current stage defines only persistence and recovery boundaries in
`app/game_runtime/gameplay_persistence.py`:

- `CommandReceiptRepository`: retrieve, atomically claim, and compare-and-set
  command lifecycle receipts using the composite identity and trusted source identity.
- `TaskAssignmentRepository`: retrieve and version task assignments, including
  the bot, base, target, route, status, and result.
- `EventJournalRepository`: append and read ordered domain-event records.
- `CheckpointRepository`: load and save versioned snapshots per ownership unit.
- `GameplayPersistence`: composition boundary for the repositories.
- `RecoveryPlanner`: describes a recovery plan from a checkpoint, later events,
  and outstanding assignments. It does not execute recovery.

These are Python data contracts and Protocol interfaces only. There are no
ORM models, concrete repositories, command-handler integration, transaction
management, outbox/inbox delivery, or automatic recovery implementation. The
accepted transaction and authority boundaries are specified in section 10.2;
the database provider, concrete transaction adapter, and detailed recovery
policies remain open.

Responsibility boundaries:

- **Scheduler** owns fair command admission and execution order. It does not
  know storage formats and does not perform durable writes.
- **Region Runtime** owns Region lifecycle and coordinates when a Region may
  enter recovery or resume normal execution. It does not implement repository
  operations.
- **Persistence** defines storage contracts and record shapes. It does not
  own simulation threads, scheduling policy, or recovery timing.
- **Recovery Planner** describes the work required to restore a unit. Applying
  the plan remains a future Region Runtime responsibility.

The contracts carry schema/state versions and ownership-unit identity so that
future storage providers and remote workers can be introduced without changing
the Scheduler's command-processing contract. Section 10.2 fixes the required
atomic gameplay commit boundary and command receipt identity/lifecycle semantics.
Concrete storage implementation, event retention, checkpoint cadence, detailed
recovery admission policy, and operational retry limits remain undecided.

The browser game still owns bot execution and Headquarters task coordination.
No client-side gameplay path is connected to these server contracts.



### 10.2 Accepted architecture decision: separate Control Plane and gameplay database

**Status: PostgreSQL authoritative commit/fencing boundary is implemented in source. A durable PostgreSQL-backed Local Control Plane grant issuer is implemented in source for the initial single-server phase; migration application and runtime verification remain outstanding. Distributed consensus membership/election and multi-server ownership remain deferred.**

Knowcraft will use two separate authority/persistence boundaries:

- **Control Plane:** the initial single-server Owner grant issuer is `PostgresLocalControlPlaneClient`, backed by a durable PostgreSQL grant ledger and SECURITY DEFINER procedures. It is not distributed consensus. The separate `WorldControlPlane` remains responsible for local server/Region directory and placement metadata. When multiple servers require shared membership and ownership decisions, use a fault-tolerant consensus-backed service (Raft or equivalent linearizable mechanism). Coordinator authority and its epoch remain separate from Owner authority.
- **Gameplay database:** a transactional database stores authoritative gameplay state. Its commit boundary independently enforces the currently installed fencing epoch for each authoritative ownership unit. The database is not allowed to infer or grant ownership from Coordinator placement or Worker assignment.
- **Owner:** the current Owner is the only role allowed to request authoritative commits for its ownership unit. Every commit must validate the Owner identity and fencing epoch inside the same database transaction that writes the gameplay result. The validation must be serialized against fencing-epoch installation for the same ownership unit (for example, by locking the ownership-fence row or using an equivalent atomic conditional-write protocol). A check performed earlier in application code, or an unlocked read that can race with epoch installation, is not sufficient. The commit path must use a trusted Owner identity; a client or ordinary Worker must not be able to choose or assert the authority identity.
- **Coordinator and Workers:** the Coordinator plans and assigns work but cannot authorize gameplay commits. Workers compute and return results; the Owner validates and commits them.

The durable gameplay transaction must atomically include all records required to make a command outcome authoritative: gameplay state changes, terminal command receipt/outcome, durable domain-event records and outbox entries, plus the database-side fencing check. A standalone receipt write or an outbox write outside this transaction is insufficient. Outbox delivery is at-least-once; consumers deduplicate by stable event identity.

**Ownership-transfer safety rule:** a new Owner may be activated for authoritative gameplay writes only after its newer fencing epoch has been installed at the gameplay database commit boundary. Until that installation succeeds, the previous Owner remains the only database-authorized writer (or writes are paused); after it succeeds, every commit carrying the old epoch is rejected. Control Plane lease expiry or election alone is not sufficient to authorize the new Owner to write.

This establishes a deliberate two-stage handoff between Control Plane authority and the gameplay database. The required ordering, retries, crash recovery, partition behavior, and serialization with in-flight commits are specified in section 10.3. The local PostgreSQL grant issuer and its migration are implemented in source only; migration application and runtime validation remain outstanding.

**Technology and deployment selection:** PostgreSQL is selected as the transactional gameplay database from the initial single-server deployment. The explicit `KNOWCRAFT_CONTROL_PLANE=local` provider uses PostgreSQL SECURITY DEFINER procedures and a durable per-Region grant ledger; it is a single-host authority issuer, not distributed consensus. `KNOWCRAFT_CONTROL_PLANE=etcd` explicitly selects the existing etcd adapter. There is no automatic provider fallback. Patroni + etcd remains a candidate for future multi-node PostgreSQL HA, not an approved production topology. Raft/equivalent consensus membership and remote Coordinator authority remain deferred.

**Next contract:** apply and review migration `0022_local_control_plane`, provision the restricted fencer login, and verify local grant/fence recovery before enabling the local provider. Complete Gate B with a ready-made HA provider before enabling multi-node database failover. Validate distributed handoff against a consensus Control Plane when multi-server ownership is introduced.


### 10.2.1 Local PostgreSQL Control Plane — initial single-server mode

The initial single-server Owner grant provider is `PostgresLocalControlPlaneClient`
(`app/game_runtime/postgres_local_control_plane.py`). It implements the same
`ConsensusControlPlaneClient` lifecycle interface used by the etcd adapter, but
it is deliberately **not** presented as distributed consensus. Owner and
Coordinator identities must be colocated on the configured server.

Migration `0022_local_control_plane` adds
`gameplay_local_owner_grants`, a durable per-(world, ownership unit) issuance
ledger, plus restricted SECURITY DEFINER acquire/renew/release procedures. The
dedicated fencer login configured through
`KNOWCRAFT_GAMEPLAY_FENCER_DATABASE_URL` can execute those procedures but receives
no direct DML rights on the ledger or authoritative gameplay tables. Proofs are returned to the trusted
process once; PostgreSQL stores only SHA-256 digests.

Issuance serializes on a per-Region transaction lock and reads the installed fence
under lock. The next Owner epoch is
`max(last_issued_owner_epoch, installed_fence_epoch) + 1`. The expected previous
epoch carried by the grant is the actual installed fence epoch, not necessarily
`owner_epoch - 1`. Thus a grant that was issued but never installed consumes its
epoch permanently; a later grant skips it while comparing the fence against the
actual installed epoch. An old grant cannot be installed after a successor has
replaced the ledger record, even if the old process restarts or its response was
delayed.

Renewal preserves Owner/Coordinator identity and epoch while advancing the
Control Plane revision and lease expiry. Release is compare-and-set against the
exact grant and revision. PostgreSQL database time controls lease expiry. If the
process loses its in-memory proof, it does not reconstruct or reuse it: it waits
for the durable lease to expire and acquires a new epoch.

Fence installation remains the cutover point. The local grant ledger authorizes
only issuance; it does not write Region state. Every authoritative Region commit
continues through PostgreSQL's existing fence-checked transaction, atomically
including state, receipt, domain events and outbox. The explicit selector
`KNOWCRAFT_CONTROL_PLANE=local|etcd` is required when gameplay runtime is enabled;
an etcd outage never silently selects local mode and local mode never silently
contacts etcd. Switching from local to etcd is not an automatic fallback: the
database rejects an external grant while a local lease is live, while a local
epoch remains issued-but-uninstalled, or unless the external Owner epoch is
exactly the next epoch after the installed fence and its Coordinator epoch and
revision are above the local ledger. Provider counters must be reconciled before
a deliberate switch; never reset either counter to make a switch succeed.

**Source status:** migration and provider source are authored but not applied or
runtime-verified. The local provider must not be enabled against a database until
migration 0022 is applied and the fencer credential has the required EXECUTE
grants. Distributed consensus membership, remote Coordinator attestation
issuance, and cross-server Region routing remain separate unfinished capabilities.

## 10.3 Ownership handoff and database-side fencing protocol

**Status: protocol specified as the required architecture; no implementation or provider is implied.**

### Safety invariants

For each `(world_id, ownership_unit_id)`:

1. The gameplay database has one durable fencing record containing at least the installed `owner_id`, monotonically increasing `ownership_epoch`, and the handoff/transition identity that installed it.
2. Every authoritative commit is authorized by a trusted Owner capability bound to that world, ownership unit, Owner identity, and epoch. The caller cannot choose an arbitrary Owner identity or epoch.
3. The commit transaction serializes its fence check with all other commits and with fence installation for the same ownership unit. It holds the required row lock or equivalent serialization primitive until commit/rollback.
4. Fence installation and gameplay commits have one database-defined order. A commit using epoch E either completes before installation of E+1, or is rejected after E+1 is installed. A transaction that began earlier but reaches the fence after installation must be rejected.
5. The new Owner receives a write capability only after the Control Plane has durably recorded the handoff as ACTIVE, and only after the gameplay database has acknowledged installation of the new epoch.
6. Epochs never decrease or get reused. Once E+1 is installed, the system must never restore E, even if the target Owner fails.
7. If the Control Plane or gameplay database cannot establish the current handoff/fence state, authoritative writes fail closed. Availability may pause; overlapping writers are never an acceptable recovery strategy.

### Control Plane state machine

The Control Plane maintains a durable handoff record per ownership unit:

| State | Meaning | Who may commit |
|---|---|---|
| `ACTIVE(E, A)` | Owner A is active at epoch E; no handoff is in progress. | A with E |
| `PREPARING(E, A → B, E+1, T)` | A handoff intent T is committed by consensus; B is the candidate. The database fence has not yet been confirmed. | A with E only |
| `FENCING(E, A → B, E+1, T)` | The Control Plane is installing or reconciling the new database fence. | A with E until the database linearization point; B is not yet activated |
| `ACTIVE(E+1, B)` | The database confirms E+1 for B and the Control Plane has durably finalized T. | B with E+1 only |

`T` is a stable unique transition ID. The target epoch is allocated by the consensus-backed Control Plane and is strictly greater than the last committed epoch. Retries reuse T and the same target epoch; they do not allocate a competing epoch for the same in-flight handoff.

### Handoff protocol and linearization points

1. **Prepare (Control Plane):** through a linearizable consensus write, persist T, current owner A/E, candidate B, and target epoch E+1. The state becomes PREPARING. This does not grant B write authority and does not itself fence A.
2. **Begin fencing (Control Plane):** persist FENCING for T. The Control Plane must not issue B an active Owner capability.
3. **Install fence (gameplay database):** execute an idempotent conditional transaction against the ownership-fence row for this ownership unit. It must require the expected prior epoch E and install exactly (B, E+1, T). Repeating the same T and target is success; a conflicting transition or unexpected epoch is not silently overwritten.
4. **Database linearization point:** the successful commit of the fence-row update is the exact point after which all commits carrying A/E are rejected. The fence update must serialize against gameplay commits by locking the same fence row (or an equivalent database primitive) and retaining serialization until transaction completion.
5. **Finalize (Control Plane):** only after a durable database acknowledgement or authoritative read-back confirming (B, E+1, T), commit ACTIVE(E+1, B) through consensus.
6. **Activate (Owner capability):** only after ACTIVE is durable may the Control Plane issue or renew a capability for B/E+1. The gameplay commit boundary validates this trusted capability and the installed fence on every write.
7. **Recover state:** B loads/reconciles authoritative state from the gameplay database after the fence is installed and before serving work. A pre-fence snapshot or Worker result is not accepted as current without version validation.

The database fence installation is the ownership-write cutover point. The Control Plane ACTIVE transition is the point at which B may begin sending authorized commits. Between those points, neither A nor B can successfully write: A is fenced by the database and B has not received an active capability. This intentional pause is safe.

### Database serialization requirement

A plain application-side read of `ownership_epoch` is not fencing. The gameplay commit and fence-install paths must contend on the same durable serialization point.

For a relational implementation, a viable pattern is to lock the ownership-fence row inside each authoritative commit transaction, verify Owner identity/epoch, write gameplay state, receipt, domain events and outbox, then release the lock only at transaction completion. Fence installation takes the same lock and conditionally updates the row. The exact SQL and isolation behavior must be validated for the selected provider; equivalent serializable/conditional-write mechanisms are acceptable only if they prove the same ordering.

The database's high-availability configuration is part of this safety contract: an acknowledged fence installation must not disappear after failover. A provider/replication mode that can promote a replica missing an acknowledged epoch update is unsafe unless it fails closed until the authoritative fence is recovered. The Control Plane lease is not a substitute for this database durability requirement.

### Failure, retry, and partition rules

| Failure point | Required safe behavior |
|---|---|
| Old Owner A fails before PREPARING | Control Plane may select B and start the normal protocol. |
| A fails after PREPARING but before database fence installation | A/E remains the only database-authorized epoch. Retry the same T or cancel before installation; B must not write. |
| A continues running or is partitioned during PREPARING/FENCING | It may commit only while the database still has A/E installed. Fence installation serializes behind any in-flight commit. After installation, all A/E commits fail regardless of process, lease, or network state. |
| B fails before fence installation | The Control Plane may cancel T while the database still has A/E. A remains the only possible writer. |
| B fails after fence installation but before ACTIVE | Do not roll back to A/E. Keep writes paused; recover B or perform a new forward handoff from E+1 to a newer epoch and another candidate. |
| Database request times out with unknown outcome | Do not assume failure and do not activate B. Read the fence row by T/epoch or retry the same idempotent installation; reconcile the durable result first. |
| Database is unavailable before installation | No new Owner activation. A may continue only if the database is available to validate and commit A/E; otherwise writes pause. |
| Database becomes unavailable after installation | B cannot activate until the installed fence is durably confirmed and the Control Plane finalizes the transition. |
| Control Plane fails before PREPARING is committed | No handoff exists; the last ACTIVE state remains authoritative. |
| Control Plane fails after PREPARING/FENCING | Recover the durable Raft state and reconcile the database fence. Never infer installation from a timeout or local memory. |
| Control Plane fails after database installation but before ACTIVE | A remains fenced; B remains inactive. Recovery observes (B, E+1, T), commits ACTIVE, then issues B's capability. |
| ACTIVE response/capability delivery is lost | B retries capability acquisition idempotently. The Control Plane does not allocate another epoch merely because an acknowledgement was lost. |
| Old Owner or stale Control Plane leader recovers | Its old capability/epoch is rejected by the database. A stale leader cannot commit a newer Control Plane transition without consensus. |
| Network partition separates A from Control Plane but not from database | A can commit only until the database fence linearizes. A lease expiry alone does not fence it; the database epoch does. |
| Database failover occurs | The promoted database must retain every acknowledged fence epoch. If that cannot be established, it must reject authoritative commits until reconciliation. |

### Abort and retry semantics

- Before database fence installation, T may be cancelled by a new linearizable Control Plane decision; A/E remains installed and B never becomes active.
- After database fence installation, T cannot be rolled back. Recovery must move forward from the installed epoch. If B is unavailable, install a strictly newer epoch for a replacement candidate.
- Never decrement an epoch, reuse a transition ID for different parameters, or infer a successful install from a client timeout.
- All install and finalize operations are idempotent under T. Conflicting owner/epoch/transition tuples are hard errors requiring reconciliation.
- A recovered old process must reacquire current authority; persisted local state or an unexpired local timer is not proof of ownership.

### Scope and open implementation decisions

This protocol assumes the gameplay database stores the authoritative state needed for B to recover the ownership unit after cutover. State transfer from a pre-fence snapshot, if later required for performance, must be versioned and reconciled against the durable database before B is activated.

Still open: exact ownership-unit granularity; database schema and SQL/transaction implementation; trusted capability representation and verification boundary; Control Plane Raft implementation; database replication/failover mode; timeout/retry budgets; operational observability and administrative recovery. These choices must preserve the invariants above and must not weaken the two linearization points.

### 10.4 Mandatory Stage 2A safety gates

**Status: mandatory acceptance criteria; none is considered implemented merely because it is documented.**

For the initial single-server PostgreSQL commit boundary, Gates A, C, and D must have concrete designs, provider-specific evidence, and observable verification before authoritative commits are enabled. Gate B is a separate prerequisite for introducing multi-node PostgreSQL HA and automated promotion. All four gates must pass before the distributed HA/handoff architecture is treated as production-ready.

#### Gate A — Trusted commit boundary

The system must distinguish three separate questions:

1. **Who is the caller?** The commit path must authenticate the calling Owner process/service.
2. **What authority was granted?** The caller must present a Control Plane-issued capability scoped to one world, ownership unit, Owner identity, and ownership epoch.
3. **Is that authority still current?** The gameplay database must independently compare the capability's Owner/epoch with the installed fence inside the same transaction that writes authoritative state.

The default architecture is a **trusted commit gateway** (or an equivalently restricted database procedure boundary):

- Owner processes and Workers do not receive general write privileges on authoritative gameplay tables.
- Only the commit gateway's dedicated database principal may perform authoritative mutations. Table privileges must prevent Owner/Worker credentials from bypassing the gateway with direct SQL.
- The gateway authenticates the Owner process and validates a Control Plane-signed capability. The capability is not a caller-supplied `owner_id`/epoch pair; it is a verifiable grant with at least `world_id`, `ownership_unit_id`, `owner_id`, `ownership_epoch`, issuer/key identity, and intended audience/purpose.
- The gateway obtains the authority identity and epoch from the validated capability, not from untrusted command payload fields. It binds them to the transaction and passes them through a restricted commit interface.
- The database still checks the installed `owner_id` and `ownership_epoch` under the fence serialization rule. A valid signature does not override a newer database fence.
- Capability issuance is allowed only after the Control Plane has durably committed `ACTIVE`. Capability renewal must use a linearizable Control Plane decision; a stale local cache or Watch notification is not proof of current authority.
- Capability expiry may bound exposure and aid operations, but expiry/lease timeout is not the fencing mechanism. The database epoch remains the final stale-writer barrier.
- Key rotation, issuer trust, audience binding, replay scope, revocation/compromise response, and gateway failover identity must be specified before production use.

The commit gateway is part of the trusted computing base. Its credentials, deployment, network access, and code path must be protected accordingly. If direct database clients are retained for any reason, their privileges must be limited so they cannot mutate authoritative state or fence records outside the approved protocol. Administrative break-glass access must be separately authenticated, audited, and unavailable to normal runtime identities.

**Required evidence:** a permission matrix and a bypass analysis show that a stale Owner, Coordinator, Worker, client, or compromised ordinary runtime credential cannot write authoritative tables or alter fence rows; a capability for epoch E cannot commit after E+1 is installed.

#### Gate B — Database HA fencing and durable promotion

**Status: deferred until multi-node PostgreSQL deployment.** PostgreSQL is selected for gameplay transactions. Patroni + etcd is the preferred ready-made candidate for that future phase; its topology, replication mode, synchronous acknowledgement policy, watchdog/fencing mechanism, and failover routing are not yet approved.

No HA controller or replica is required for the initial single-server deployment. Before enabling multi-node PostgreSQL failover, the selected configuration must prove preservation of acknowledged commits and installed fencing epochs. Strict synchronous mode alone is not a complete proof: cancellation/connection-loss behavior around commit acknowledgement, simultaneous loss of primary and synchronous replica, manual promotion, and old-primary isolation must be covered explicitly.

The database HA contract must preserve the fence as a monotonic safety record across primary failure and network partition:

- At most one database primary may accept authoritative writes at a time. Promotion must fence or otherwise make the former primary incapable of accepting writes before the new primary is exposed.
- Acknowledged fence installation must survive every permitted failover. Promotion of a replica that may be missing an acknowledged fencing transaction is forbidden.
- If the HA system cannot prove that the promoted primary contains the latest acknowledged fence state, authoritative writes remain disabled until reconciliation against the authoritative durable history completes.
- The failure model must explicitly cover loss of quorum, asynchronous replication lag, split-brain, stale routing/DNS, connection pools pinned to the former primary, and operator-initiated promotion.
- Control Plane quorum and gameplay database quorum are separate dependencies. Success in one does not imply safety in the other.

**Required evidence:** provider-specific replication and promotion configuration, documented durability acknowledgement semantics, and a failover test plan demonstrating that no old primary or lagging replica can accept authoritative commits.

#### Gate C — Commit serialization and read consistency

For each ownership unit, fence installation and every authoritative commit must contend on the same durable serialization point.

The required commit order is:

1. Begin the gameplay transaction.
2. Acquire the ownership-fence serialization lock (or proven equivalent) for every affected ownership unit.
3. Verify the installed Owner identity and epoch against the trusted capability.
4. Read the authoritative state/version on which the operation depends, using a consistency/isolation mode that cannot expose a pre-fence or stale snapshot for the commit decision.
5. Validate command identity, expected aggregate/resource versions, and domain invariants.
6. Write authoritative state, terminal command receipt/outcome, durable domain events, and outbox records in the same transaction.
7. Commit and release the fence serialization lock only as part of transaction completion.

Fence installation acquires the same serialization point and conditionally advances the epoch. Therefore, a commit already holding the fence lock completes before installation; a transaction that acquires it after installation observes the new fence and rejects the old capability. Beginning a transaction or reading a snapshot before the fence is acquired grants no authority.

The selected provider's exact isolation, lock, retry, and failover semantics must be documented. Serialization/deadlock/retry errors require retrying the **entire** transaction from a fresh snapshot, with the same command identity and idempotency rules; partial handler execution must not leak external side effects.

**Required evidence:** a provider-specific proof of the ordering above, including concurrent commit-versus-fence races, transactions that began before but acquire the fence after installation, stale snapshots, serialization retries, deadlocks, and uncertain commit outcomes.

#### Gate D — Multi-unit transaction semantics

A command affecting more than one ownership unit must declare that scope before execution. It must not silently bypass per-unit fencing.

Initial policy:

- Prefer one ownership unit per authoritative transaction.
- A multi-unit atomic transaction is allowed only when all affected units participate in one database transaction with a provider-supported atomic commit. Acquire all fence locks in a globally deterministic order (for example, sorted by stable ownership-unit ID), validate every capability/fence, and commit all state, receipts, events, and outbox records together.
- If the units cannot share one atomic database transaction, do not simulate atomicity with sequential writes. Use an explicit cross-unit protocol (durable messages/outbox/inbox, idempotent steps, and a saga/compensation policy where domain semantics permit it).
- Cross-Region operations must define which unit owns the decision and how the other unit accepts/rejects the message. A Coordinator does not become a cross-unit transaction authority.
- Partial success, retry, timeout, and compensation semantics must be domain-defined. Compensation is a new authoritative operation, not rollback of an already committed unit.

**Required evidence:** a documented scope rule for every cross-unit operation, deterministic lock-order policy for shared transactions, and recovery behavior for partial completion when a distributed transaction is not available.

### 10.5 Trusted commit boundary — design baseline

**Status: design baseline recorded; independent review, provider-specific validation, and implementation remain open.**

The boundary answers three independent questions and must not collapse them into one credential:

- **Workload identity:** which authenticated process connected?
- **Granted authority:** for which world, ownership unit, Owner identity, epoch, and purpose was that workload authorized?
- **Current authority:** is that exact Owner/epoch still installed in the gameplay database at commit time?

Preferred request path:

`Owner process → authenticated Commit Gateway → restricted database commit interface → fenced transaction`

The gateway is part of the trusted computing base (TCB). Owner processes, Workers, Coordinators, clients, and ordinary application services receive no direct write permission on authoritative gameplay tables or ownership-fence records.

#### 10.5.1 Workload authentication and identity binding

1. Every Owner workload has a stable server-side workload identity issued by the deployment/trust infrastructure. The network connection to the Commit Gateway uses mutually authenticated transport (mTLS or an equivalent workload-authenticated channel).
2. The Gateway obtains the caller identity from the authenticated transport/session, never from request JSON, headers supplied without authentication, or a caller-provided `owner_id`.
3. The Control Plane registers the workload identity that is permitted to act as a particular Owner. Co-location with a Coordinator or Worker does not grant Owner authority.
4. A valid capability is bound to that exact workload identity. A capability copied from another Owner process must fail identity binding even if its signature is valid.
5. Authentication proves process identity only. The capability grants scoped authority; the database fence determines whether the grant is still current.

The deployment identity system, attestation strength, certificate issuance, and workload identity rotation remain provider/deployment choices. A process identity must not be inferred from a server IP address, hostname, client actor ID, or a self-declared service name.

#### 10.5.2 Control Plane capability

The Control Plane issues a signed capability only after a linearizable read/decision confirms that the ownership unit is durably `ACTIVE` for that Owner and epoch. The capability is delivered to the registered Owner workload and is intended only for the Commit Gateway.

Minimum claims:

- `issuer` and `key_id`: trusted Control Plane issuer and signing-key version;
- `audience`: the intended Commit Gateway service;
- `purpose`: authoritative gameplay commit;
- `subject_workload_id`: the authenticated workload identity to which the grant is bound;
- `world_id` and `ownership_unit_id`: exact authority scope;
- `owner_id` and `ownership_epoch`: granted Owner and monotonically increasing epoch;
- `issued_at` and `expires_at`: bounded validity for exposure reduction and operations;
- `capability_id`: stable identifier for audit and incident correlation.

The token format and signing algorithm are deliberately not selected yet. The Control Plane protects private signing keys; Gateways receive only the verification material they need. Key rotation must support an explicit overlap window, key IDs, retirement of old keys, and emergency revocation. Unknown issuers, unknown keys, wrong audience/purpose, invalid signatures, mismatched workload identity, malformed scope, or invalid time bounds fail closed.

A capability is reusable for multiple distinct commands during its bounded validity; it is not a single-use command token. Command replay/deduplication is enforced by the durable command identity and receipt in the gameplay transaction. Replaying the same command identity with a different semantic fingerprint is a conflict, not a new operation. The capability ID is for audit, not a substitute for command idempotency.

Expiry is not fencing. A still-unexpired capability for epoch E must be rejected by the database after epoch E+1 is installed. Conversely, clock expiry alone must never authorize a new Owner. Renewal and issuance must use a linearizable Control Plane decision; a stale cache or Watch notification is not sufficient evidence of ACTIVE authority.

#### 10.5.3 Gateway responsibilities and database privilege boundary

The Commit Gateway performs the following checks before asking the database to commit:

1. Authenticate the workload connection and obtain its workload identity from the authenticated session.
2. Verify the Control Plane capability signature, issuer/key, audience, purpose, time bounds, and exact workload-identity binding.
3. Validate that the requested operation is within the capability's world and ownership-unit scope.
4. Derive `world_id`, `ownership_unit_id`, `owner_id`, and `ownership_epoch` from the verified capability. Reject conflicting authority fields in the command payload; never let payload values override the capability.
5. Validate the commit request against a narrow, typed operation/schema interface. Do not expose arbitrary SQL, table names, or unrestricted mutation expressions to Owner processes.
6. Forward the validated mutation and derived authority claims through the restricted database interface, preserving the command identity and semantic fingerprint.

Database roles are separated:

- **Commit Gateway role:** may execute only the approved authoritative-commit interface. It has no general table DML, schema-owner, or fence-install permission.
- **Fence installation role:** used only by the ownership-handoff/fencing adapter to perform the conditional monotonic fence update. It cannot write gameplay domain state.
- **Owner, Coordinator, Worker, client, and ordinary application roles:** no direct authoritative-table writes and no fence-row writes.
- **Administrative break-glass role:** separate from runtime identities, tightly controlled, time-bounded where possible, and fully audited.

Preferred database shape is a restricted stored-procedure/commit API that owns the transaction and checks the installed fence. The initial design had the Gateway validate the Control Plane signature and pass derived Owner/epoch claims to the database. Independent review identifies that as insufficient against a compromised Gateway: the Gateway could fabricate the current Owner/epoch values and invoke an otherwise permitted procedure.

**Required hardening:** the database commit interface must receive and independently verify the opaque Control Plane-signed capability, rather than trusting raw Owner/epoch claims supplied by the Gateway. It must derive the authoritative scope and epoch from the verified capability, then compare those values with the installed fence inside the serialized transaction. The Gateway may pre-validate the capability for early rejection, but that check is not the database trust anchor.

The capability must also be bound to a workload key. Each commit request should carry a proof-of-possession signature from the Owner workload over a canonical digest of the capability ID, command identity/fingerprint, ownership scope, and exact mutation request. The database-side commit boundary (or a separately reviewed trusted verifier that is inside the commit transaction's trusted path) must validate this proof against the key bound by the signed capability. This prevents a compromised Gateway from silently changing the mutation or impersonating an Owner merely by supplying its identity. A compromised Owner with access to its own signing key remains a trusted-domain-code threat; domain invariants and operation-specific authorization must still be enforced.

The exact cryptographic verifier mechanism is provider-dependent and remains open: native database verification, a narrowly scoped trusted extension, or an equivalent commit adapter may be considered. A Gateway-only signature check followed by caller-supplied claims is not an acceptable equivalent. If the selected database cannot validate the capability and request proof at the atomic commit boundary, the residual Gateway trust must be explicitly accepted as a documented security limitation rather than described as independently enforced DB authority.

The database commit interface must accept typed operation intents, not arbitrary SQL or unrestricted mutation expressions. Stored procedures must use fixed, schema-qualified objects, avoid unsafe dynamic SQL, have a non-login owner, revoke default/public execution, and expose only the minimum required EXECUTE grants. Gateway credentials must not permit direct table DML, schema changes, fence installation, or access to privileged migration/admin paths. The Gateway must not have permission to alter the ownership-fence record. Fence installation is a separate, narrowly scoped path. The Gateway's database credential is never distributed to Owner processes or Workers.

Database-side capability verification introduces its own key lifecycle: verifier keys are distributed from the trusted Control Plane through an authenticated, versioned channel; unknown/revoked keys fail closed; rotation and emergency revocation have a bounded propagation guarantee; and verifier key caches must not silently outlive revocation policy. If expiry is checked by the database, its clock-skew policy must be explicit; expiry remains exposure control, never fencing.

#### 10.5.4 Authoritative commit sequence

For one ownership unit, the PostgreSQL commit boundary must perform one transaction. The exact implementation is still open, but the trust and ordering requirements are:

1. Begin the transaction and receive the opaque Control Plane capability, Owner proof-of-possession, command identity, and typed mutation request.
2. Independently verify the Control Plane signature and Owner proof inside the database's atomic trusted commit path. Derive world, ownership unit, Owner, epoch, and Owner public key from the verified capability; never accept Gateway-supplied raw `owner_id` or `ownership_epoch` as authority.
3. Acquire the PostgreSQL ownership-fence row lock (`SELECT ... FOR UPDATE`, or an independently reviewed equivalent). Reconcile capability key/revocation state with the commit so revocation cannot race authorization.
4. Compare the verified capability scope and epoch with the installed fence; reject if Owner or epoch differs.
5. Read authoritative aggregate/resource state and versions only after acquiring the fence lock, using a PostgreSQL isolation/read strategy that cannot make a stale pre-fence snapshot authoritative.
6. Validate expected versions, command identity/fingerprint, typed operation constraints, and domain invariants.
7. Apply authoritative state changes and persist the terminal command receipt/outcome, durable domain events, and outbox records in the same transaction.
8. Commit; only then release the fence serialization point and allow the Gateway to acknowledge success.

The fence installer must acquire the same PostgreSQL serialization point and conditionally advance the epoch. Thus, a commit holding the lock completes before fence installation; a transaction that acquires it after installation observes the new epoch and rejects the old capability. The Gateway must not acknowledge durable success before PostgreSQL confirms commit. On an uncertain commit response, reconcile by the same command identity; do not invent a new identity or blindly execute a second mutation.

The exact lock/isolation interaction, including transaction snapshots and key-revocation serialization, remains Gate C/Gate A implementation evidence—not an assumed PostgreSQL guarantee.

The fence installer uses the same serialization point. Thus, a commit holding the lock completes before fence installation; a transaction that acquires it after installation observes the new epoch and rejects the old capability. The Gateway must not acknowledge durable success before the database confirms commit. On an uncertain commit response, it queries/reconciles by the same command identity; it must not invent a new identity or blindly execute a second mutation.

The database interface should accept typed mutation intents, not arbitrary SQL. Domain decision correctness remains the responsibility of the trusted Owner/domain layer and its validation rules; the commit boundary specifically protects identity, scope, current ownership, and atomic durability. A compromised current Owner may still attempt an invalid domain decision within its own active scope, so domain invariant validation and operation-specific authorization remain necessary.

#### 10.5.5 Threat model and failure behavior

| Threat or failure | Required behavior |
|---|---|
| Client/Worker/Coordinator spoofs `owner_id` or epoch in payload | Ignore/reject; authority comes only from authenticated workload identity plus signed capability. |
| Stale Owner presents a correctly signed old capability | Database fence rejects it after the newer epoch is installed. |
| Capability is copied to another workload | Gateway rejects the workload-identity mismatch. |
| Capability is replayed by its legitimate Owner | Same command identity/fingerprint returns the durable prior outcome; conflicting fingerprint is rejected. A distinct valid command remains subject to normal domain rules and quotas. |
| Gateway reads stale Control Plane cache | Cache cannot issue authority. Capability issuance requires linearizable ACTIVE; DB fencing remains final protection. |
| Owner credential is stolen | Revoke/quarantine workload identity, stop issuance, and perform a forward ownership handoff to a higher epoch where needed; old epoch is rejected by DB after installation. |
| Control Plane signing key is compromised | Stop issuance, revoke the key, rotate trust material, audit issued capabilities, and advance affected ownership epochs before resuming where exposure cannot be bounded. |
| Commit Gateway is compromised | With Gateway-only capability verification, the Gateway can fabricate current Owner/epoch claims and invoke permitted commit procedures; this is a P0 bypass. The required hardened path makes the database verify the signed capability and Owner proof-of-possession over the exact mutation. A Gateway compromise can then deny service or replay an unchanged signed request, but cannot forge a new Owner grant or alter the signed mutation. Isolate the Gateway and rotate credentials regardless. |
| Direct SQL or alternate service attempts table writes | Database grants deny them; only the restricted commit interface is available to the Gateway. |
| Gateway/database response is lost after commit | Resolve by durable command identity and receipt; never assume failure and replay with a new ID. |
| Fence installation or DB primary state is uncertain | Fail closed; do not grant or restore write authority based only on lease expiry or a local cache. |

The Gateway is a TCB component and therefore requires least privilege, private network exposure, authenticated service-to-service transport, controlled deployment, secret isolation, key/credential rotation, audit trails, bounded request sizes and rates, and explicit fail-closed behavior. Multiple Gateway instances may serve traffic only if they share the same verification and database enforcement rules; scaling the Gateway does not create additional Owner authority.

#### 10.5.6 Independent audit findings and required corrections

The first independent review found a P0 trust-boundary gap in the original Gateway-to-database contract:

- The Gateway validated the Control Plane signature but sent the resulting `owner_id` and `ownership_epoch` as ordinary claims to the database.
- The database compared those claims with its installed fence, but did not independently establish that the claims came from a valid Control Plane capability.
- Therefore, a compromised Gateway could submit the currently installed Owner/epoch and call its permitted commit interface. Fencing would reject stale epochs but would not authenticate the caller's grant against a malicious Gateway.

This is not a contradiction of the statement that the Gateway is in the TCB; it is a precise statement of the consequence: under the original design, a compromised Gateway could exercise broad write authority through the commit API. The original wording must not imply that DB-side fencing independently protects against a malicious Gateway.

**P0 correction:** the database-side atomic commit boundary must verify the signed capability itself (or use an independently trusted verifier in the same atomic trust path), derive scope/Owner/epoch from that verified token, and compare the verified epoch with the installed fence. Raw claims from the Gateway are not an authority source.

**P0 hardening:** bind the capability to a workload public key and require a per-request proof-of-possession signature over the exact canonical mutation and command identity. The database commit boundary verifies this proof against the key in the signed capability. This prevents a compromised Gateway from forging a new Owner request or modifying a signed mutation. It does not protect against compromise of the Owner process and its signing key, nor does it replace domain-invariant validation.

**P1 database interface hardening:** Gateway DB credentials receive only EXECUTE on a narrow typed commit interface; no direct DML, schema, fence-installation, migration, or administrative permissions. Procedures must avoid unsafe dynamic SQL, use fixed schema-qualified objects, and have carefully restricted ownership and grants. A procedure that trusts Gateway-supplied Owner/epoch parameters does not satisfy this requirement.

**Residual risks:** Gateway outage remains an availability risk, not a reason to bypass it. A compromised Gateway can still deny service, observe requests it handles, or replay an unchanged signed request; durable command identity/fingerprint deduplication must make replay safe. A compromised active Owner can sign invalid domain requests unless domain rules are independently enforced. A compromised Control Plane signing key can mint capabilities and requires key revocation plus forward ownership-epoch recovery.

The capability verifier, proof-of-possession verification, key distribution/revocation, and transaction integration must be demonstrated specifically for PostgreSQL before Gate A passes. PostgreSQL is selected; the cryptographic algorithm and concrete verifier implementation remain open.

#### 10.5.7 Review evidence still required

Before Gate A can pass, independent review must produce:

- a workload identity and capability issuance/verification sequence, including identity registration and rotation;
- a role/permission matrix proving that Owner, Coordinator, Worker, client, and ordinary service credentials cannot mutate authoritative tables or fence records;
- a bypass analysis covering alternate DB endpoints, connection pools, migration credentials, administrative paths, and direct SQL;
- a key lifecycle and incident procedure for key compromise, workload credential theft, and Gateway compromise;
- a replay/idempotency argument tied to the durable command receipt transaction;
- a provider-specific demonstration that the restricted commit interface owns the fence lock and atomic write boundary;
- proof that the database-side trust path verifies the Control Plane capability and workload proof-of-possession, and does not accept Gateway-supplied identity/epoch claims as authority;
- a procedure privilege review covering dynamic SQL, object ownership, schema qualification, default grants, migration credentials, and direct-table bypass.

This section is a design baseline, not evidence that authentication, capabilities, the Gateway, database procedures, fencing, or production security have been implemented.

## 11. Runtime hierarchy

Logical overview:

```text
World Control Plane (fault-tolerant metadata and membership)
├── Server Registry / Capacity Monitor
├── Region Directory (chunk ↔ Region ↔ placement)
├── Ownership / Epoch Manager
├── Coordinator Election
└── Placement and Repartition Planner

Physical Server
├── Server Runtime Host
│   ├── Region Runtime A
│   │   ├── Region Coordinator
│   │   ├── Region Scheduler
│   │   ├── Authority Owners
│   │   └── Local Workers
│   ├── Region Runtime B / Worker assignments
│   └── Gateways / Diagnostics
└── Inter-server messaging
```

This is a logical hierarchy. It does not require every box to run as a separate process or machine.

## 12. Reference mechanisms to study and adapt

These projects provide proven mechanisms, not drop-in implementations of the full Knowcraft architecture:

- **BigWorld:** spatial Cell ownership, Real/Ghost entities, entity offload and migration. Reference: https://howarduong.github.io/github.io/doc/html/server_overview/ch04.html and https://howarduong.github.io/github.io/doc/html/server_programming_guide/ch19.html
- **Microsoft Orleans:** cluster membership, placement, activation migration, load balancing, and failure replacement. Reference: https://dotnet.github.io/orleans/docs/grains/grain-placement/ and https://dotnet.github.io/orleans/docs/implementation/load_balancing.html
- **Orleans persistence:** record-oriented persistent state separated from activation lifetime, with pluggable providers and optimistic-concurrency/ETag semantics. This is the closest reference for our Repository contracts; we should not copy its grain lifecycle model wholesale. Reference: https://dotnet.github.io/orleans/docs/grains/grain-persistence/
- **Akka Cluster Sharding:** logical identity routing, single active entity placement, handoff, shard rebalancing, and split-brain considerations. Reference: https://doc.akka.io/libraries/akka-core/current/typed/cluster-sharding-concepts.html
- **Akka Persistence:** event journal + replay and snapshot recovery, alongside a separate durable-state approach. Useful for understanding recovery mechanics, but full event sourcing is not a current Knowcraft requirement. Reference: https://doc.akka.io/libraries/akka-core/current/typed/persistence.html and https://doc.akka.io/libraries/akka-core/current/typed/persistence-snapshot.html
- **Agones:** game-server process lifecycle and fleet orchestration. Reference: https://agones.dev/site/docs/overview/
- **Nomad:** workload placement and process rescheduling. Reference: https://developer.hashicorp.com/nomad/docs

No one of these systems solves Knowcraft's combined requirements for spatial simulation, cooperative execution within a Region, durable gameplay state, and fairness. Reuse should be evaluated per mechanism.

## 13. Implementation stages

1. **Architecture and contract baseline:** define identifiers, ownership units, epochs, control-plane metadata, messages, and lifecycle transitions. The baseline is recorded in this document.
2. **Single-server multi-Region foundation:** implemented as a local host in `app/game_runtime/region_runtime.py`. It creates an independent scheduler/thread per Region and exposes per-Region diagnostics.
3. **Local World Control Plane and directory:** implemented as a process-local metadata registry in `app/game_runtime/control_plane.py`. It registers server identities and connected, non-overlapping Region chunk sets; stores Region placement and initial ownership/coordinator epochs; seals metadata at runtime startup; resolves chunk-to-Region routing; and validates a supplied ownership epoch before local command admission. Placement is static after startup. This stage does not provide distributed fencing or failover.
4. **Durable local directory metadata:** implemented in `app/game_runtime/persistence.py`. The existing SQLAlchemy database stores server identities, chunk/Region mapping, owner and Coordinator placement, both epochs, and a revisioned atomic snapshot. `initialize_database()` creates the table. The runtime restores Region placements and local scheduler shells after restart; process-local systems/handlers are reconfigured by the host. This does not yet persist command receipts, task assignments/results, or recovery journals, and it is not multi-server coordination.
5. **Durable gameplay architecture scaffold:** data contracts, repository Protocols, and recovery-planning interfaces are defined. No concrete storage provider, scheduler integration, delivery mechanism, or automatic recovery is implemented.
6. **Region lifecycle scaffold:** lifecycle states, allowed transitions, readiness gates, and component responsibilities are documented and exposed as contracts. No lifecycle orchestration or scheduler admission gate is implemented.
6. **Multi-server control plane:** server membership, heartbeats/health, capacity reports, Coordinator election, and distributed fencing.
7. **Region placement and migration:** transfer Region/Chunk ownership safely between servers.
8. **Inter-Region messaging:** bounded, deduplicated, durable messaging for critical cross-boundary operations.
9. **Cooperative Region execution:** remote Workers, versioned inputs/results, authority validation, and mixed spatial/subsystem scheduling.
10. **Adaptive balancing and repartitioning:** hybrid placement, hysteresis, split/merge, and load-aware chunk movement.
11. **Operational hardening:** network partitions, crash recovery, rolling upgrades, observability, and capacity testing.

Implementation must not skip the ownership and fencing contracts in order to reach multi-server execution sooner.

## 14. Relationship to the original Server Runtime documents

The original `server-runtime-design.md` describes the first single-process authoritative runtime scaffold. Its scheduler, system registry, resource capabilities, bounded per-source command queues, and preliminary DRR remain useful building blocks for a Region Runtime.

Its initial deployment scope (one world scheduler, no distributed simulation) is superseded by this document as the target architecture. The original implementation remains the first local execution substrate, not the final deployment topology.

## 15. Explicitly not selected yet

- Programming language/runtime for remote workers.
- Consensus implementation and membership protocol.
- Which consensus-backed Control Plane implementation and metadata store to use (separate decision from the selected PostgreSQL gameplay database).
- Exact authority ownership-unit granularity.
- Exact Region Coordinator election policy and quorum size.
- Network transport and message serialization.
- Worker execution sandbox/isolation model.
- Cost model and balancing thresholds.
- Exact rules for splitting/merging Regions and repartitioning chunks.
- Whether and where a third-party orchestration product is adopted.

These are implementation decisions to resolve from the contracts and operational constraints, not reasons to postpone the architecture baseline. The local multi-Region host, durable local directory, and Region lifecycle contracts are execution/metadata/architecture scaffolds only. Gameplay persistence currently consists of data contracts and repository/recovery Protocols; no concrete gameplay storage or scheduler integration exists. The system still does not provide distributed fencing, remote Workers, automatic Coordinator election, server health management, or safe live repartitioning.

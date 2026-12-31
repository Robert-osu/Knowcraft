# Region Runtime Lifecycle

Status: **Architecture contract with partial host-level readiness implementation**  
Scope: lifecycle of one authoritative Region inside the persistent shared world.  
This document defines states, ordering, readiness, and responsibility boundaries. The host currently implements a provisional first-successful-tick readiness/admission gate and ownership renewal/revocation; this is not the complete lifecycle controller. Recovery orchestration, generation-aware transitions, and graceful draining/checkpointing remain incomplete.

## 1. Core invariant

A constructed Scheduler is not a running Region. A Region may accept authoritative commands only after ownership has been validated, recovery has completed, required systems have initialized, and the Region has explicitly entered `RUNNING`.

Each Region has an independent lifecycle. A slow or failed Region must not prevent unrelated Regions from progressing through startup or continuing simulation.

The lifecycle generation identifies one in-process attempt to host a Region. Ownership and Coordinator epochs identify the authority generation. They are separate values and must not be conflated.

## 2. Lifecycle states

| State | Meaning | Accept commands? |
|---|---|---:|
| `CREATED` | Region definition and local runtime shell exist; configuration is being assembled | No |
| `VALIDATING_OWNERSHIP` | Verify placement, owner, Coordinator, and current authority epochs | No |
| `RECOVERING` | Restore exact critical state, reconcile unfinished durable work, load checkpointed state | No |
| `INITIALIZING` | Register/initialize runtime systems and resources against the restored state; validate invariants | No |
| `READY` | All readiness gates passed; waiting for explicit activation | No |
| `RUNNING` | Scheduler is advancing the Region under the current authority epochs | Yes |
| `DRAINING` | Stop new command admission and resolve queued/in-flight work according to a future policy | No |
| `CHECKPOINTING` | Capture eligible resumable state for graceful stop | No |
| `STOPPED` | Region runtime has stopped cleanly | No |
| `FAILED` | Startup or runtime failed; this generation cannot resume authority | No |
| `FENCED` | Authority is no longer valid; all authoritative execution must stop | No |

`FAILED` and `FENCED` are distinct. A local initialization or scheduler error is a failure. Loss or supersession of the ownership/coordinator epoch is a fencing event. Neither state permits continued authoritative execution.

## 3. Startup sequence

```mermaid
stateDiagram-v2
    [*] --> CREATED
    CREATED --> VALIDATING_OWNERSHIP
    VALIDATING_OWNERSHIP --> RECOVERING
    RECOVERING --> INITIALIZING
    INITIALIZING --> READY
    READY --> RUNNING
    RUNNING --> DRAINING
    DRAINING --> CHECKPOINTING
    CHECKPOINTING --> STOPPED
    DRAINING --> STOPPED
    VALIDATING_OWNERSHIP --> FENCED
    RECOVERING --> FENCED
    INITIALIZING --> FENCED
    READY --> FENCED
    RUNNING --> FENCED
    CREATED --> FAILED
    VALIDATING_OWNERSHIP --> FAILED
    RECOVERING --> FAILED
    INITIALIZING --> FAILED
    READY --> FAILED
    RUNNING --> FAILED
    DRAINING --> FAILED
    CHECKPOINTING --> FAILED
    FAILED --> STOPPED
    FENCED --> STOPPED
```

The intended ordering is:

1. **Create/configure.** Load the Region definition and placement. Construct its Scheduler shell. Register systems, handlers, resources, and dependencies. Construction must not start the simulation thread.
2. **Validate ownership.** Confirm that this runtime is the designated owner and Coordinator for the expected epochs. In a distributed deployment, this must be backed by enforceable fencing, not only a local metadata check.
3. **Recover.** Obtain a recovery plan and restore the required state. Critical durable outcomes take precedence over checkpoint rollback. A checkpoint is a starting point for resumable state, not authority to undo committed critical outcomes.
4. **Initialize.** Initialize systems and resources after the recovered state is available. Validate domain invariants and required dependencies.
5. **Ready.** Publish readiness only after all mandatory gates pass. Optional subsystems may be degraded only if their absence is explicitly allowed by policy.
6. **Run.** Start/enable the Scheduler and open command admission for this Region.

A Region's recovery may take longer than another Region's. The host must not wait for every Region to recover before allowing already-ready Regions to run.

## 4. Readiness gates

A Region may enter `READY` only when all of the following are true:

- Region placement exists and is internally consistent.
- The local runtime has the current owner and Coordinator epochs.
- The owner is not fenced and the authority lease/term, once selected, is valid.
- Required durable state has been recovered and reconciled.
- The checkpoint is compatible with the current schema and ownership unit.
- Required systems, resources, and handlers have been registered.
- System initialization completed successfully.
- Required domain invariants passed validation.
- No fatal startup error remains.

The exact recovery storage calls and validation rules belong to the future Persistence and domain-system contracts. This lifecycle document does not prescribe a transaction or replay algorithm.

The current scaffold uses the first successful Scheduler tick as a provisional local readiness signal only. It is not the final readiness contract: the Lifecycle Controller must verify all gates above before opening admission. A successful tick alone does not establish recovery or authority.

## 5. Command admission

Command admission is a lifecycle gate, not a property of whether a Scheduler object exists.

- Before `RUNNING`, commands must not enter authoritative execution.
- The eventual ingress contract should return an explicit not-ready/fenced/rejected result rather than silently accumulating an unbounded backlog.
- On transition to `DRAINING` or `FENCED`, new commands are rejected immediately.
- A Scheduler suspension request closes command ingress synchronously. A tick already in progress may finish, but no subsequent command may be queued.
- Commands still queued when suspension is requested are rejected and removed; they are not replayed automatically after resume. Explicit command identity/expiry and retry semantics remain Stage 2 work.
- Resume reopens ingress only when the Scheduler applies the non-suspended mode at a tick boundary.
- A Region that starts suspended remains non-ready until resume and a successful initialization tick.
- Every state-changing commit must validate the current authority generation. A lifecycle state in local memory is not a substitute for distributed fencing.

## 6. Failure and isolation

- A Region startup failure marks that Region `FAILED`; it must not automatically fail unrelated Regions on the same server.
- A Scheduler/system failure moves the affected Region out of `RUNNING` and closes command admission.
- Ownership or Coordinator epoch loss moves the Region to `FENCED`; no old generation may resume after reconnect.
- A retry creates a new lifecycle generation and repeats ownership validation and recovery. It does not continue from an arbitrary intermediate in-memory state.
- The policy for repeated failures, retry backoff, and server-level circuit breaking remains open.

## 7. Graceful shutdown versus crash

Graceful shutdown is an ordered protocol:

1. Stop accepting new external commands for the Region.
2. Apply the future queue/in-flight command policy.
3. Stop simulation advancement at a defined boundary.
4. Persist eligible checkpoints and shutdown metadata.
5. Stop Region-owned workers and release runtime resources.
6. Mark the Region `STOPPED`.

A process crash may skip every shutdown callback. Correctness must therefore rely on durable critical outcomes, recoverable checkpoints, ownership epochs, and idempotent recovery—not on `DRAINING` or `CHECKPOINTING` having run.

Checkpoint failure during graceful shutdown must not roll back already committed critical state. Whether it blocks shutdown or causes a degraded stop is an operational policy still to be selected.

## 8. Responsibility boundaries

| Component | Owns | Does not own |
|---|---|---|
| Server Multi-Region Runtime | Hosts Region lifecycle coordinators; starts/stops local Region generations; isolates failures | Game rules, durable record formats |
| Region Lifecycle Controller | State transitions, readiness gates, generation/epoch checks, lifecycle diagnostics | Simulation tick execution, persistence implementation |
| Region Runtime | Region-local composition and lifecycle boundary | Cluster consensus implementation |
| Scheduler | Fair command admission while running, tick execution, system order | Region recovery, database schema, ownership election |
| Persistence | Repository contracts and durable state access | Deciding when a Region becomes active |
| Recovery Planner | Describes required recovery work | Applying recovery or opening command admission |
| Control Plane | Placement and ownership/coordinator metadata | Proving distributed fencing unless backed by a future consensus/lease mechanism |

The lifecycle controller coordinates these components but does not absorb their responsibilities.

## 9. Reference implementations and design choices

### Microsoft Orleans

Orleans uses ordered lifecycle stages: dependencies start before dependants, and shutdown proceeds in reverse order. Grain activation restores persistent state before activation callbacks and request processing. This supports two Knowcraft decisions: explicit readiness barriers and no request processing before state recovery.

What we do not copy: Orleans' virtual-actor activation/deactivation model. A Knowcraft Region is a continuously simulated spatial ownership unit, not an idle grain that can be transparently deactivated.

References:
- https://dotnet.github.io/orleans/docs/host/silo-lifecycle/
- https://dotnet.github.io/orleans/docs/grains/grain-lifecycle/

### Akka Cluster Sharding / Persistence

Akka Sharding uses an explicit handoff: the old shard stops entities, acknowledges completion, and only then is a new location assigned; buffered messages are forwarded afterward. Durable entity state is recovered separately rather than assumed to move with the shard.

This supports a future explicit Region handoff protocol and reinforces that placement metadata alone is not state migration. Knowcraft does not yet implement handoff.

References:
- https://doc.akka.io/libraries/akka-core/current/typed/cluster-sharding-concepts.html
- https://doc.akka.io/libraries/akka-core/current/typed/persistence.html

### BigWorld

BigWorld separates spatial authority (CellApp real entities) from ghost copies and uses Base entities as a recovery source for CellApp failure. Its documented restore path recreates authoritative cell entities from backups and invokes restore validation. It also documents the limits of periodic backups: changes after the latest backup may be lost and partially completed work may need reconciliation.

This aligns with Knowcraft's distinction between exact critical state and approximate checkpointed progress. We do not copy BigWorld's Base/Cell entity split as a required object model.

References:
- https://howarduong.github.io/github.io/doc/html/server_programming_guide/ch16.html
- https://howarduong.github.io/github.io/doc/html/server_programming_guide/ch17.html

### Nakama authoritative matches

Nakama exposes explicit init, join, loop, leave, and terminate callbacks, and authoritative matches continue even when no players are connected. This is a useful lifecycle reference for continuous simulation independent of client presence. Its match is not equivalent to Knowcraft's persistent world Region, so its termination semantics are not copied.

Reference:
- https://heroiclabs.com/docs/nakama/concepts/multiplayer/authoritative/

## 10. Current implementation status

`ServerMultiRegionRuntime` owns Region threads, waits for the first successful Scheduler initialization tick before opening local readiness/admission, closes admission before stop, renews installed ownership capabilities, and revokes the exact PostgreSQL fence during release. These are real host-level lifecycle safeguards, but they do not implement the full state machine in this document. `RegionLifecycleController` remains a transition vocabulary/Protocol rather than an enforcing coordinator. Recovery-before-readiness, generation-aware failure supervision, drain/checkpoint orchestration, and lifecycle integration with FastAPI remain open.

The contract scaffold is in `app/game_runtime/region_lifecycle.py`:

- `RegionLifecycleState` — lifecycle vocabulary.
- `REGION_LIFECYCLE_TRANSITIONS` — allowed transition specification.
- `RegionLifecycleSnapshot` — observable state and authority generation.
- `RegionLifecycleController` — future coordination boundary.

No runtime behavior is connected to these contracts yet. `ServerMultiRegionRuntime.start()` still starts the existing Region scheduler threads directly. There is no readiness gate, recovery barrier, per-Region startup supervision, drain protocol, or distributed fencing. Those are future implementation steps, not current guarantees.

## 11. Open decisions

- Whether lifecycle state is process-local diagnostics or persisted operational metadata.
- Lease/consensus protocol and how each commit path enforces fencing.
- Whether system initialization is synchronous or supports asynchronous participants.
- Which domain invariants are mandatory readiness gates.
- Queue policy for commands received during startup and drain. The local Scheduler suspension policy is defined in Stage 1; graceful drain and durable retry semantics remain open.
- Drain timeout and treatment of in-flight critical commands.
- Checkpoint failure policy during graceful shutdown.
- Retry/backoff policy and maximum failed generations.
- Whether a future owner can recover a Region while the previous host is suspected but not yet fenced.

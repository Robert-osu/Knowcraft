# Knowcraft Server Capacity and Work Placement

Status: **Architecture contract — accepted direction; thresholds and algorithms deferred**  
Scope: capacity protection and placement of simulation work across physical servers.

## 1. Purpose

A physical server must accept only work it can execute within a stable operating envelope. Failure recovery and load balancing must not turn surviving servers into the next failures.

Capacity is not measured by Region count. A server may own some state, coordinate Regions, execute Worker assignments for other Regions, serve player traffic, and perform infrastructure work. These are distinct responsibilities and compete for finite resources.

This document defines the capacity and placement contract. It does not select numeric thresholds, a final cost model, or a particular balancing algorithm.

## 2. Core invariants

1. **Capacity is multidimensional.** CPU, memory, scheduler lag, queue age/depth, storage and network pressure, and workload-specific execution cost must be considered. A single CPU percentage is insufficient.
2. **Admission is conservative.** A server must not accept an assignment merely because it is currently alive or has spare CPU at one instant. It must have predicted headroom across the relevant resource dimensions.
3. **Local veto.** The receiving server makes the final local admission decision for new work. A global placement authority may propose or direct candidates, but cannot force a server beyond its safe envelope.
4. **Global coordination remains useful.** The Control Plane / placement planner observes cluster-wide capacity and proposes where work should go. It does not replace local capacity admission.
5. **Reserve is protected.** Each server retains capacity for operating overhead, critical state transitions, recovery, and short-lived load spikes. This reserve is not ordinary placement capacity.
6. **Work is not synonymous with Region ownership.** Assignments may be individual bounded tasks, subsystem workloads, spatial partitions, or Region ownership units. Moving computation does not automatically move state ownership.
7. **Authority is unchanged.** A Worker returns a result based on versioned inputs. The authoritative Owner validates the result and current epoch before committing it.
8. **Overload degrades deliberately.** If safe capacity is unavailable, the system delays, rejects, sheds, or suspends eligible work explicitly. It does not build unbounded queues or silently overload survivors.
9. **Fairness survives prioritization.** Higher-priority classes receive stronger service guarantees, but a single player or internal producer cannot monopolize shared capacity.
10. **Recovery is gradual.** Returning servers and newly available capacity are admitted progressively; the system avoids moving large amounts of work at once.

## 3. Workload classes and priority

The initial workload classes are:

| Class | Examples | Policy |
|---|---|---|
| Player-facing work | Authenticated player commands, movement and interaction processing, timely player-state responses | Highest responsiveness priority; fair per-player/source service |
| Critical world work | Committing completed critical outcomes, preserving authoritative invariants, required recovery/reconciliation | Protected minimum capacity and completion guarantees; never discarded to improve responsiveness |
| Bot work | Bot planning, route calculation, task execution, non-player simulation | Receives bounded capacity; may be delayed or simplified when safe |
| Background/infrastructure work | Diagnostics, maintenance, noncritical analysis, optional housekeeping | Lowest priority; deferrable or shed under pressure |

This is not a simple preemptive priority queue. Player-facing responsiveness is the first optimization target among work that may safely be delayed or degraded. Critical commits and invariant-preserving work are never starved, skipped, or made less correct to serve player traffic. Every class has an explicit minimum service or protection policy where required.

Player priority does not bypass per-source fairness, command validation, bounded queues, or authoritative ownership checks.

## 4. Capacity model

Capacity is represented as a vector of resource budgets and constraints, not one scalar percentage. The model may include:

- CPU time / scheduler execution budget;
- memory and allocation pressure;
- queue depth and oldest-item age;
- tick duration and scheduler lag;
- storage I/O and durable-commit latency;
- network bandwidth, message backlog, and cross-server communication cost;
- active sessions, bot work, and Worker assignment cost.

Each accepted work type must expose an estimate or bounded cost profile. Estimates are calibrated against observed execution and must include a safety margin. Unknown or unbounded work is not eligible for unrestricted admission.

The server compares projected load (current committed load plus proposed assignment and reserve) against its safe operating envelope. A proposed assignment is accepted only if all relevant constraints remain within that envelope.

## 5. Capacity states and hysteresis

The initial conceptual states are:

- **NORMAL:** accepts eligible work and may receive new assignments.
- **CONSTRAINED:** protects headroom; new assignments are restricted and lower-priority work may be throttled.
- **SATURATED:** accepts no additional discretionary work; it requests or performs safe offload and sheds/defer eligible work.
- **CRITICAL:** protects essential runtime and critical state progress; optional work is stopped or rejected and the affected service may be degraded.

Numeric thresholds, observation windows, and transition timing are intentionally deferred until representative workload measurements exist. Entry and exit use hysteresis and sustained observations so short spikes do not cause placement oscillation. A server must enter protective behavior before its hard failure boundary.

## 6. Two-level placement decision

1. The cluster placement planner uses reported capacity, locality, communication cost, workload type, and cluster reserve to select candidate work and candidate destinations.
2. The receiving server independently validates the proposed assignment against its current local measurements, projected cost, and protected reserve.
3. The assignment becomes active only after the receiver accepts it and the assignment's authority/lease/version requirements are satisfied.
4. If the receiver rejects it, the planner tries another candidate or leaves the work delayed/degraded. It must not repeatedly pressure the same receiver.
5. Offload is performed at safe task boundaries. In-flight work is transferred, checkpointed, cancelled, or recomputed according to its operation contract.
6. Region ownership transfer is a separate protocol. It is required only when state ownership itself must move; ordinary Worker/task reassignment does not require it.

A server may locally decide to stop accepting new Worker assignments before a global planner has selected a replacement. Safety takes precedence over immediate placement.

## 7. Failure and overload behavior

When a server fails, surviving servers continue their existing safe workloads. They accept displaced work only up to their own remaining capacity and protected reserve. If total capacity is insufficient, the world degrades selectively rather than cascading into further server failures.

Under overload, the order of response is:

1. Preserve authoritative correctness, critical commits, and recovery invariants.
2. Protect player-facing responsiveness while preserving fairness.
3. Reduce, defer, or simplify eligible bot and background work.
4. Offload bounded work where a receiver has accepted capacity.
5. Reject or suspend additional discretionary work if no safe destination exists.

No policy may silently lose an accepted critical operation. Queue admission, execution completion, cancellation, and retry remain distinct outcomes.

## 8. Relationship to existing architecture

- Region Scheduler remains the per-Region authority for local command admission and tick/system execution.
- Region Coordinator plans and assigns Region work but is not required to execute all of it.
- Workers execute bounded assignments without inheriting commit authority.
- Owner remains the only authority for its ownership unit and checks the current fencing epoch at commit.
- Control Plane provides cluster membership, placement, and ownership metadata; it does not turn local capacity reports into permission to violate the receiver's safety envelope.
- Existing per-source DRR fairness remains necessary. Workload-class priority is an additional scheduling dimension, not a replacement for source fairness.

## 9. Deferred decisions

- Numeric capacity thresholds, reserve percentages, and observation windows.
- Exact resource-cost estimator and calibration method for each workload class.
- Exact scheduling algorithm combining class budgets and per-source DRR.
- Whether capacity reports are sampled, event-driven, or both.
- Worker assignment lease duration, renewal, and revocation details.
- Exact safe-point and transfer protocol for each operation type.
- Whether a dedicated capacity service is required or the responsibility remains distributed between server agents and the placement planner.

These decisions must be made from workload profiles and failure tests before production tuning. No numeric values are implied by this document.

# Knowcraft Server Runtime — Tick and System Interaction Model

Status: **Stage 2 decision baseline**
Scope: one continuous persistent world with independent Region schedulers and explicit ownership-unit authority boundaries. No global simulation tick or single server process is required.

This document defines the proposed execution contract for one simulation tick and the allowed interaction between systems. It is an architectural contract for the next implementation stage, not a claim that the current scaffold already enforces it.

## 1. Decisions

1. The scheduler is the only owner of tick progression and authoritative mutation context.
2. Every tick has a fixed sequence of phases. No domain callback runs at an arbitrary time or re-enters another phase.
3. The scheduler takes a bounded ingress snapshot at the start of the command phase. Commands arriving after that cutoff are eligible no earlier than the next tick.
4. Events created during tick N are delivered in tick N+1, never recursively or later in the same tick.
5. A system may read authoritative state through defined read-only interfaces. It may mutate state only while the scheduler invokes that system or its command handler in the authoritative execution context.
6. Systems do not directly call another system's mutation methods. They communicate facts through events and request work through commands or scheduler-owned work records.
7. Systems execute in a declared dependency order, with a stable tie-break order. Registration timing must not silently change gameplay order.
8. Critical state transitions are not reported as successful or replicated as committed until their required durable transaction succeeds. Checkpointed movement/presentation progress may follow the separate checkpoint policy.
9. Rendering and client activity are outside the server simulation tick. Replication consumes read-only committed projections; it cannot mutate world state.

## Authority boundary

Each Region advances independently. A System owns its declared domain resources inside the Scheduler, but does not thereby acquire Owner authority. Authoritative commits require the current Owner and ownership epoch at the commit boundary; Coordinator authority and its epoch govern assignments separately. Local in-memory commits do not replace durable fencing or the durable barrier for critical outcomes.

## 2. Tick phases

### Phase 0 — Begin tick and establish cutoff

- Advance the monotonic tick identifier and establish the simulation time/delta for this tick.
- Apply scheduler-owned control changes that were queued for a tick boundary.
- Capture the bounded set of commands eligible for this tick.
- Record queue depth, admission/rejection counts, and tick start time.

Commands submitted after the cutoff remain queued for a later tick. The dispatcher applies the configured per-source fairness and total work budgets; one source cannot monopolize the tick.

### Phase 1 — Deliver prior-tick events

- Deliver events committed/produced in earlier ticks, in their defined order.
- Invoke subscribers synchronously inside the scheduler context, but isolate each handler according to the event failure policy.
- A subscriber may update its own scheduler-owned internal state or enqueue a command/work item for a later command phase.
- Events emitted by these handlers go to the next-tick event buffer, not the buffer currently being drained.

Events are facts, not instructions. A subscriber must not interpret an event as permission to bypass command validation.

### Phase 2 — Execute admitted commands

- Select commands from bounded per-source FIFO queues using the fair dispatcher.
- Validate command preconditions against the current authoritative state, not stale client assumptions.
- Execute the command handler inside the scheduler's mutation boundary.
- Produce a command outcome and any resulting domain facts.
- Commands submitted by handlers are not recursively executed in this phase; they become eligible in a later tick.

The queue cutoff and work budget make the phase bounded. A handler must be short and non-blocking. Long-running work is represented as durable task state advanced by systems over subsequent ticks, not as a blocking command handler.

### Phase 3 — Update due domain systems

Run due systems in explicit dependency order. A system may:

#### Logical time and execution fidelity

Each Region's logical simulation time advances independently of player presence and independently of how frequently a system is evaluated. This does not introduce a global simulation tick. A system may avoid repeated no-op work or schedule a future due transition, but it must account for elapsed logical time and process all required transitions under a bounded catch-up policy. Lowering scheduler wake frequency (including a future LOW_ACTIVITY policy) must not silently slow production, deadlines, decay, or other time-based rules. SUSPENDED remains a separate lifecycle/admission mode, not an automatic idle optimization.

Long-running domain operations declare which execution modes preserve their semantics: result/event-driven, coarse, or detailed. The scheduler/runtime may select only a mode allowed by that operation's profile. Intermediate steps may be omitted only when they have no gameplay-relevant effects. Operations that interact with players or whose intermediate timing affects outcomes require detailed simulation.

Authoritative operation state and client presentation are separate. A state such as `MINING` may be replicated to start an animation, but animation progress or completion is never authoritative. The actual operation completion is validated and committed through the Owner's normal authority boundary.

A system may:
- read state through its declared read interfaces;
- update only the state it owns, within this scheduler invocation;
- advance bounded work for ongoing tasks;
- emit facts into the next-tick event buffer;
- enqueue commands/work for later ticks.

A system may not:
- call another system's mutation method directly;
- publish an event that claims a transition before that transition has occurred;
- perform unbounded work or blocking network/database I/O;
- create an alternate timer/thread that mutates authoritative state;
- assume that a command submitted during this tick will execute immediately.

The registry must validate dependencies and reject cycles. Systems with no dependency relation use an explicit stable order, not incidental dictionary or registration order. Configured lower-frequency systems run only on their scheduled ticks; the world clock itself continues every tick.

### Phase 4 — Durable transition barrier

- Collect critical state transitions produced by the command and system phases.
- Persist the authoritative changes together with required critical journal entries, command receipts, and outbox records in the transaction boundary defined by the persistence design.
- A command requiring exact durability is not marked succeeded and its committed result is not exposed to clients until this barrier succeeds.
- If the durable commit fails, the runtime must not continue as if the transition were committed. It must apply an explicit failure policy (initial safe default: stop or gate affected authoritative progression and surface a health fault), rather than silently diverging memory from durable state.

Checkpointed movement/progress and ephemeral state follow their own durability classes; they must never overwrite or reverse a committed critical result.

This phase defines the required guarantee, not yet the database transaction implementation or batching strategy.

### Phase 5 — Publish committed facts and replication projection

- Move events whose state transitions passed the required commit barrier into the next-tick delivery buffer.
- Build read-only replication projections from committed authoritative state.
- Hand projections/outbox work to the replication/delivery layer.
- Network delivery may happen outside the scheduler after the immutable projection has been captured; delivery callbacks must submit commands rather than mutate world state.

No client is told that a critical transition succeeded before its durable commit.

### Phase 6 — End tick

- Finalize tick diagnostics: duration, lag, commands served by source, budget exhaustion, system durations/errors, event counts, persistence result.
- Close the tick context and proceed to the next scheduled tick.
- If the tick exceeds its budget, record lag and apply the separately defined pacing/catch-up policy; do not silently skip simulation time or run unbounded catch-up work.

## 3. System interaction contract

| Interaction | Allowed mechanism | Not allowed |
|---|---|---|
| Client/player asks for an action | Authenticated command through Gateway and bounded ingress | Direct domain method or state mutation |
| Комплекс / Штаб / bot requests an action | Trusted internal command with server-assigned source identity | Direct mutation or spoofable client source identity |
| System reports a completed fact | Typed event emitted after the transition | Event used as a command or speculative announcement |
| System needs another system to perform work | Command or scheduler-owned work record | Direct call to the other system's mutation method |
| System needs information | Narrow read-only query/interface to authoritative state or published observation | Direct access to another system's mutable internals |
| External I/O completes | Completion message/command submitted to ingress | Callback mutating world state from I/O thread |
| Client needs world state | Immutable snapshot/delta projection | Client-side state treated as authoritative |

Read-only queries are permitted because not every lookup should become an event. Queries must be synchronous, bounded, and read-only; they do not reserve resources, change task state, or promise that a later command will still be valid. The command handler revalidates all preconditions when it executes.

## 4. Event and command timing example

For a bot task report received through the physical Terminal:

1. The bot arrives at the Terminal interaction point and submits its report through the Terminal's allowed interaction flow.
2. The report command is admitted and executed in a command phase.
3. The Terminal/Headquarters domain transition records the report and emits a report-received event.
4. The event is delivered in the next tick.
5. Headquarters reacts using the report it actually received; if follow-up work is required, it submits a command/work item.
6. That work is eligible for execution in a later command phase and is validated against current state.

This preserves the rule that Headquarters learns only from reports delivered by connected bots/buildings and does not gain direct world vision or a remote bot channel.

## 5. Ordering and visibility guarantees

- **Within one source:** FIFO command order is preserved.
- **Across sources:** no global arrival FIFO is promised; the fair dispatcher determines service order.
- **Events:** delivery order is scheduler-defined. The initial in-process model uses the event sequence assigned when events are emitted; durable/global ordering metadata is a persistence-stage concern.
- **Systems:** dependency order plus stable tie-break order defines execution order.
- **Visibility:** later phases in the same tick may read earlier committed-in-memory mutations, subject to the durable transition barrier for critical outcomes. Clients see only committed projections.
- **No same-tick cascade:** events and commands created during a phase are not recursively consumed in that same phase or tick.

The current scheduler implementation now enforces thread-affine tick execution, configuration sealing, scheduler-context event publication, and a bounded in-memory event queue. Registered resources can also be accessed through system-scoped capabilities: declared readers receive detached copies, and only the declared owner can commit updates during its own callback. This does not prevent callbacks from mutating unrelated objects captured in closures or obtained through legacy globals; those objects remain outside the resource boundary.

This model does not by itself promise deterministic replay. That would additionally require deterministic time inputs, stable command ordering, deterministic system behavior, and control over nondeterministic external inputs.

## 6. Failure and overload boundaries

- Queue capacity and per-tick work budgets are bounded.
- A rejected command receives an explicit overload/admission result; it is not silently dropped or retried forever.
- A command validation rejection is distinct from an execution failure.
- A system failure is attributed to the system and tick. The initial safe policy for a failed authoritative system phase is to stop progression rather than continue with potentially inconsistent state; finer isolation/recovery policy can be added when domain transactions are implemented.
- Event subscriber failure must not cause recursive dispatch. Retry/dead-letter/skip semantics remain to be finalized with durable event delivery.
- Persistence failure blocks acknowledgement/replication of affected critical transitions.

## 7. Reference basis and adaptation

- Nakama authoritative match loop: periodic server-side loop runs even without input; buffered client messages are handed to the loop as a batch, where validation and state updates occur. This supports a continuously scheduled authority and tick-boundary ingress, but Knowcraft adds per-source fairness and stricter persistence guarantees. https://heroiclabs.com/docs/nakama/concepts/multiplayer/authoritative/
- Game Programming Patterns — Game Loop: the loop controls input processing, state update, and presentation cadence. https://gameprogrammingpatterns.com/game-loop.html
- Game Programming Patterns — Event Queue: queued delivery separates event production from the moment consumers react. https://gameprogrammingpatterns.com/event-queue.html
- MDN — Anatomy of a video game: describes the recurring accept/interpret/calculate/present loop and distinguishes input-driven from continuously time-driven games. https://developer.mozilla.org/en-US/docs/Games/Anatomy

These sources support the underlying mechanisms, not the complete Knowcraft phase sequence. The exact sequence above is a Knowcraft architecture decision derived from its single-writer, continuous-world, fairness, Terminal, and recovery requirements.

## 8. Remaining decisions for implementation

1. Exact dependency declarations and stable ordering API for systems.
2. Which critical transitions share a transaction per command versus a tick batch.
3. Persistence failure recovery/rollback mechanics and when the world pauses.
4. Event subscriber failure policy, retries, and dead-letter retention.
5. Fixed timestep, tick rate, catch-up policy, and per-system cadence.
6. Whether scheduler-owned task records are a distinct abstraction from commands.
7. Whether a command that produces only checkpointed movement state needs a durable receipt or only an in-memory acknowledgement.

No runtime integration or tests are implied by this document.

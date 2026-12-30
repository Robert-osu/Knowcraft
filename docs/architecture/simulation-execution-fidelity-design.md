# Knowcraft Simulation Execution Fidelity

Status: **Architecture contract — accepted direction; domain profiles deferred**  
Scope: choosing how an authoritative world operation is executed while preserving its gameplay semantics.

## 1. Purpose

The persistent world must continue to advance at the same logical pace when players are absent. Each Region keeps its own authoritative simulation clock; this does not introduce a global simulation tick. Continuous logical time does not require every entity or process to be recomputed continuously.

The runtime may use event-driven completion, coarse simulation, or detailed tick-by-tick simulation when the operation's rules permit it. The choice must preserve authoritative outcomes and must not be inferred solely from whether a client currently renders an entity.

## 2. Separate simulation, state, and presentation

- **Simulation** determines what happens according to game rules.
- **Authoritative state** records the accepted facts, progress, and outcomes.
- **Presentation** communicates a projection of that state to clients, including animation and visual status.

A presentation status such as `MINING` may start a client animation. The animation is not proof that a resource was depleted, and client timing or animation completion never commits the result.

For an abstract mining operation, the server may record the operation, its target, start/progress information, expected completion, and interruption policy; publish the `MINING` presentation state; and process the due completion at the appropriate simulation boundary. It need not simulate every tool movement if those movements have no gameplay effect.

## 3. Execution fidelity levels

Every long-running operation declares which modes preserve its semantics:

1. **Result/event-driven execution.** The runtime records the operation and schedules its next meaningful transition or completion. Suitable only when intermediate steps have no gameplay-relevant effects.
2. **Coarse execution.** The runtime advances meaningful milestones or bounded intervals while omitting irrelevant detail.
3. **Detailed simulation.** The runtime advances the operation through the authoritative simulation cadence because intermediate interactions affect gameplay.

These are execution strategies, not different rule sets. Choosing a cheaper strategy must not change resource totals, costs, timing rules, task outcomes, combat resolution, or other authoritative results compared with the defined game rules.

## 4. Operation execution profile

A domain operation must declare, as applicable:

- allowed fidelity levels and the conditions under which each is valid;
- authoritative start conditions and required input/state versions;
- logical duration, milestones, and completion conditions;
- whether it can be interrupted, cancelled, paused, resumed, or partially completed;
- what progress survives cancellation, crash, or reassignment;
- which intermediate events have gameplay effects;
- what external changes require promotion to a more detailed mode;
- how completion is validated and committed by the Owner;
- which presentation states/events may be published to clients.

A generic runtime policy may select among the operation's declared modes. It may not invent a cheaper mode that the domain operation has not declared safe.

## 5. Promotion to detailed simulation

The presence or absence of a nearby player is one input, not the sole rule. Promotion may be required when an operation becomes contested, observable in a way that exposes meaningful intermediate outcomes, interacts with another entity, can affect player safety or fairness, receives an interrupting command, or enters a domain-specific condition that requires detailed resolution.

Promotion must:
- use an authoritative snapshot and current operation progress;
- preserve already committed outcomes and elapsed logical time;
- validate input versions and preconditions;
- prevent duplicate completion or simultaneous execution in two modes;
- take effect at a defined scheduler/ownership boundary.

The runtime must not fabricate a retroactive sequence of intermediate actions unless the domain rules explicitly require it. If the operation cannot be promoted without changing its outcome, its profile must require detailed simulation from the beginning.

## 6. Logical time and idle-world optimization

Each Region's logical simulation time continues independently of player presence and independently of how often a subsystem is evaluated. This preserves the existing independent-Region scheduler model and does not require a world-wide tick.

Reducing tick frequency, skipping unchanged work, or scheduling a future completion must not slow logical time or silently skip due events. A system that wakes after an interval must account for elapsed logical time and process all required transitions according to its catch-up policy, with bounded work.

An idle Region may avoid repeated no-op evaluation. It may not stop time-sensitive production, resource regeneration, deadlines, decay, or other world rules merely because no player is connected. LOW_ACTIVITY may reduce scheduler wake frequency only when affected systems correctly account for elapsed logical time and due work; SUSPENDED is a separate admission/lifecycle mode and must not be used as an automatic no-player optimization.

## 7. Ownership and worker execution

A Worker may calculate a result from a versioned input snapshot or advance isolated, non-authoritative work. The Worker returns a result with the identity/version of the inputs and assignment. The authoritative Owner validates that result against current state, operation identity, and ownership epoch before committing it.

A Worker cannot make a result authoritative by publishing a presentation update. Presentation projections are emitted only from accepted authoritative state transitions, except explicitly non-authoritative transient effects.

If an operation moves between Workers or servers, its operation profile determines whether it can resume from a checkpoint, be recomputed, or must be completed by its current executor. Assignment changes do not silently reset logical time or duplicate side effects.

## 8. Examples

| Operation | Likely execution | Reason |
|---|---|---|
| Uncontested resource mining | Result/event-driven, if intermediate tool motions have no gameplay effects | Only operation state, duration, and accepted completion affect the world |
| Bot travelling through an empty safe area | Coarse or detailed, according to collision, hazard, and interaction rules | Movement may still affect position, collision, and encounters |
| Bot combat with a player | Detailed simulation | Intermediate actions and timing affect player-facing outcomes and fairness |
| Production timer | Result/event-driven with a due completion transition | Repeated polling is unnecessary if no intermediate state matters |
| Contested interaction or interruptible action | Promote according to its operation profile | External interaction can make intermediate state gameplay-relevant |

These are examples, not blanket classifications. The domain profile decides whether a shortcut is valid.

## 9. Failure, cancellation, and recovery

An operation's authoritative progress and completed outcome follow the existing durability classes:
- critical completed outcomes recover exactly;
- resumable progress is checkpointed according to its declared rollback tolerance;
- presentation and animation are ephemeral and rebuilt from authoritative state.

Cancellation and interruption are domain transitions, not deletion of an in-memory callback. A cancellation command must be validated by the Owner and must define the treatment of already committed milestones. A due completion and an interrupt racing at a boundary must have a deterministic, owner-serialized outcome.

## 10. Deferred decisions

- The exact fidelity vocabulary and API shape exposed to domain systems.
- Per-operation profiles for mining, movement, production, combat, and other mechanics.
- Promotion triggers and observation/contestation rules for each domain.
- Catch-up limits and bounded scheduling of large batches of due events.
- The representation of Region logical time and any optional cross-Region time reference. Each Region advances its own logical time; no global simulation tick is required. A shared time reference must not introduce a global execution barrier.
- How operation profiles interact with Worker leases, checkpoints, and durable receipts.

The architecture establishes the required guarantees; implementation details belong to the domain-system and scheduling stages.

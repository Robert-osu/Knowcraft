# Knowcraft Server Runtime — Command and Event Contracts

Status: **Stage 2 — minimum interaction contract**  
Scope: one persistent shared world, one authoritative scheduler.  
This document defines the minimum logical contracts between runtime components. It does not implement transport, persistence, or final fairness tuning.

## 1. Design goals

- Keep command intent separate from facts that have already happened.
- Ensure every world-changing operation enters the scheduler.
- Derive identity and fairness source on the server, never from untrusted payload fields.
- Keep per-source command order while preventing one source from monopolizing service.
- Make event flow explicit and non-reentrant.
- Preserve enough identifiers to add durable idempotency, tracing, and event delivery later.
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
- `command_id`: stable unique idempotency key within the actor/source scope. A client may provide an opaque request id, but the server validates its format and binds it to the authenticated actor. Internal producers generate IDs server-side.
- `command_type`: stable domain operation name, not a free-form natural-language instruction.
- `payload`: operation-specific data only. It contains requested parameters, never trusted identity or authority claims.
- `actor_id`: server-resolved identity on whose behalf the action is requested. For a bot/internal operation, this may identify the bot or system actor according to authorization rules.
- `source_id`: server-resolved scheduling principal used for queue isolation/fairness. It is not necessarily identical to actor_id: multiple sessions may act for one actor, and internal producers may have separate quotas.
- `correlation_id`: optional trace grouping across command, events, and resulting notifications.
- `received_at`: server-generated observation time. It must not be used as the simulation clock or trusted client ordering.
- `client_sequence`: reserved optional field. Strict sequencing semantics are not decided in Stage 2.

Client wire input is not itself a trusted CommandEnvelope. Network Gateway authenticates the session, resolves actor/source identity, validates the operation and constructs the internal envelope. Client-supplied actor_id/source_id fields are ignored or rejected.

## 4. Command admission and execution lifecycle

Logical states:

1. **Received** — gateway or trusted internal producer has received an intent.
2. **Rejected at ingress** — malformed, unauthorized, wrong-world, or over capacity. It will not execute.
3. **Queued** — accepted into a bounded source queue. This confirms admission only, not execution.
4. **Executing** — selected by the scheduler and domain handler invoked.
5. **Succeeded** — domain transition completed successfully.
6. **Rejected at execution** — command was well-formed but current world rules disallowed it.
7. **Failed** — handler/runtime error prevented normal completion; this is not the same as a domain rejection.

The caller must not interpret **Queued** as success. The final outcome is associated with the original command_id. Durable retention and retry behavior are Stage 3 (persistence) decisions.

The scheduler executes commands serially in its authoritative context. Handlers must not spawn detached work that later mutates world state. Long-running activities are represented as durable task/system state advanced over multiple ticks, not as a handler that blocks the scheduler.

## 5. Source queues and ordering

- Each trusted scheduling source has its own bounded FIFO queue.
- FIFO order is guaranteed within a source queue at admission order.
- There is no global FIFO guarantee between different sources.
- Dispatcher chooses among non-empty sources under a bounded per-tick work budget.
- Fairness is between scheduling principals, not necessarily between actor IDs.
- One source must not be able to create arbitrary source IDs to evade quotas; source identity is assigned by trusted server code.
- Rejected-on-capacity commands receive an explicit overload result. They are not silently kept in an unbounded buffer.
- The precise DRR quantum, cost model, service guarantees, and priority classes remain deferred. The current implementation is a preliminary adaptation, not yet certified as a production DRR scheduler.

## 6. Minimum event envelope

Logical shape:

```text
DomainEvent
  event_id
  world_id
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
- `event_type`: stable domain fact name, e.g. `ResourceDepleted`, `TaskCompleted`, `BotReportReceived`.
- `schema_version`: version of the event payload contract, independent of the transport protocol version.
- `payload`: immutable facts needed by consumers. It should carry identifiers and relevant values, not a mutable reference to live world objects.
- `producer_id`: domain system or subsystem that produced the fact.
- `tick`: simulation tick in which the fact was committed.
- `ordinal`: order of this event within the tick, assigned by the scheduler.
- `causation_id`: command_id or event_id that directly caused this event, when applicable.
- `correlation_id`: trace grouping inherited from the initiating command when applicable.

A global durable world_sequence is intentionally not required in the minimum in-process contract. Its need and allocation semantics are decided with the persistence model.

## 7. Event dispatch rules

- Domain events are produced as part of scheduler-controlled state transitions.
- External network callbacks do not publish domain facts directly. They submit commands; the scheduler emits events after validating and applying the transition.
- Event delivery is FIFO in the order events are enqueued by the scheduler.
- Events emitted while a dispatch phase is running are deferred to a later dispatch phase; no recursive/re-entrant event dispatch.
- Subscriber registration belongs to runtime setup/control plane, not arbitrary concurrent mutation during a tick.
- Subscribers execute in scheduler-controlled context. Subscriber failure policy (continue, retry, quarantine, stop) remains open and must be specified before critical consumers are migrated.
- An event consumer that wants a new domain action schedules a command for a later command phase; it does not invoke another command handler directly.
- In-process delivery guarantees are not yet crash-durable. Durable Outbox/Inbox and deduplication are Stage 3.

## 8. System interaction contract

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

## 9. Minimal interaction examples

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

## 10. Current implementation mapping and gaps

Existing `app/game_runtime/contracts.py`:
- has `world_id`, `command_id`, `actor_id`, `command_type`, `payload`, `protocol_version`;
- lacks trusted `source_id`, `correlation_id`, server receive metadata, and explicit ingress-vs-execution result contracts;
- currently places `actor_id` directly in the envelope constructor, so the future Gateway must be the only trusted constructor for client-originated commands.

Existing `app/game_runtime/scheduler.py`:
- has source-specific FIFO queues and a preliminary DRR-like dispatcher;
- has command handlers and bounded in-memory result history;
- currently defines `SimulationEvent(topic, payload)` only, without event identity, schema version, causation, or ordering metadata;
- restricts `publish()` to the active scheduler execution context and bounds the in-memory event queue; external producers must submit commands;
- applies external activity-mode requests at the next scheduler tick boundary;
- binds execution to the first scheduler thread and rejects concurrent/re-entrant ticks;
- seals system, command-handler, and subscriber registration when execution starts;
- subscriber exceptions can escape the tick; no explicit failure isolation policy exists;
- event subscriber and command-handler registration are now configuration-only and become immutable when execution starts; this is a lifecycle boundary, not a full ownership system;
- scheduler execution is thread-affine after its first run/step; event publication requires the active scheduler context; event queue overflow raises an explicit error;
- command result `processed` means handler returned normally, not durable commit or client-visible confirmation;
- command handlers are synchronous and must remain short/non-blocking.

These are findings from static source inspection, not runtime test results.

## 11. Stage 2 decisions still open

Only the following need further study before finalizing implementation details:

1. Whether command IDs are client-generated opaque IDs or server-generated IDs for each transport request, and the exact uniqueness scope.
2. Whether client command ordering requires a per-session sequence number or can rely on transport order plus command IDs.
3. Which internal producers receive independent fairness sources and what their authorization principal is.
4. Event subscriber failure policy and whether some event classes require retry/dead-letter handling.
5. Whether system-to-system coordination should use events only or allow a narrow typed read-only query interface.
6. Tick phase boundaries: admission cutoff, event dispatch timing, command execution, system updates, replication snapshot.
7. Which commands are immediate state transitions and which create long-running durable tasks.

## 12. Reference basis

- Nakama authoritative multiplayer documentation: https://heroiclabs.com/docs/nakama/concepts/multiplayer/authoritative/
- Nakama MatchHandler source (queue ownership, serialized callbacks, bounded queues, input queue overflow): https://github.com/heroiclabs/nakama/blob/master/server/match_handler.go
- Game Programming Patterns — Event Queue: https://gameprogrammingpatterns.com/event-queue.html
- Game Programming Patterns — Command: https://gameprogrammingpatterns.com/command.html
- Game Programming Patterns — Observer: https://gameprogrammingpatterns.com/observer.html

These references establish patterns and concrete implementation behavior. Knowcraft's contracts are an adaptation for one persistent world and must not be described as having Nakama's exact guarantees.

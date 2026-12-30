# Knowcraft World Runtime Foundation

## Target boundary

- **Server runtime is authoritative** for world state, actors, bots, tasks, resources, base coordination and terminal communication.
- **Client runtime is presentation and command input**: rendering, animation, camera, UI and transport of user commands.
- **Shared contracts** define protocol envelopes and validation only. They do not grant the client authority to calculate or commit game outcomes.
- A runtime instance belongs to one world. Client visibility/activity must never determine whether the server simulates that world.

## Authoritative mutation rule

Only the server simulation scheduler may commit changes to authoritative world state. A single simulation thread executes the registered systems in a defined order. Systems may mutate world state only during their scheduled update (or an explicitly scheduled command-processing phase); the scheduler owns the ordering, not the domain rules.

- Network handlers, UI, client runtime, and external timers must not mutate world state. They submit intent-bearing commands to server ingress; the simulation validates and applies them on its own thread.
- Players, Комплекс, Штаб and bots use the same authoritative execution boundary. A command is a request, not permission to change state. Штаб receives bot reports through the physical Терминал; this rule does not grant direct remote access to bots or world state.
- Event handlers may request work or process it inside the scheduler's defined phase; publishing an event does not itself commit a world change. Events and commands are distinct.
- Client snapshots and events are read-only projections. Client animation and interpolation must never be used as authoritative simulation state.
- External threads must not call world mutation APIs directly. A thread-safe ingress queue and an explicit command-processing phase are required before network integration; neither is implemented by this scaffold.
- No legacy update path may run alongside the scheduler for the same authoritative system. Migrate one system at a time and disable its previous writer.

This is an architectural invariant, not a claim that the existing game already enforces it. The current scaffold has no authoritative world-state store or command ingress; enforce the boundary when those are introduced.

## Activity modes

Client: `ACTIVE`, `BACKGROUND`, `SUSPENDED`. Client background mode suppresses rendering; it does not control server activity.

Server: `ACTIVE`, `LOW_ACTIVITY`, `SUSPENDED`. Server mode is a world policy, never inferred from browser visibility or player disconnection.

## Current scaffold status

The runtime provides protocol constants, client activity/render management and a server simulation scheduler. It is not connected to existing gameplay and has no registered game systems. The host must explicitly start the server scheduler; construction does not start a worker.

## Server scheduler

- One world, one scheduler. The host owns a single simulation thread and calls `run(stop_event)` or drives `step()` itself, never both concurrently.
- Register systems with `register(id, update, hz=..., order=...)`. Lower order runs first; equal orders retain registration order. Each system receives elapsed time since its own previous update. Missed intervals are skipped rather than replayed in an unbounded loop.
- `publish(topic, payload)` queues an event. `subscribe(topic, handler)` registers a handler. At the beginning of each tick, the queued batch is delivered in FIFO order; events produced during delivery or system updates wait for the next tick. Handlers run before systems, on the simulation thread.
- `submit_command(envelope)` is the thread-safe external ingress. It validates the envelope and world ID, then places it in a bounded queue. A full queue returns `False`; callers must apply backpressure or report overload rather than silently retrying forever. Commands are processed on the simulation thread before systems update, up to `max_commands_per_tick`. Registered handlers are the only intended command-to-world mutation boundary. Handler failures are recorded as failed command results and do not stop the tick. Results are diagnostic and retained only in a bounded in-memory window.
- `ACTIVE` and `LOW_ACTIVITY` set the host loop rate; `SUSPENDED` stops simulation updates. Server mode changes are explicit, not driven by client visibility. Systems retain their configured frequencies, limited by the host tick rate.
- Event-handler and system exceptions still propagate to the host; event delivery does not yet have an isolation/retry policy. Command-handler exceptions are isolated per command and recorded. The host owns shutdown and error handling; no automatic restart or retry is implemented.

## Command ingress boundary

- Only the scheduler thread may commit authoritative world-state changes.
- External callers submit intent-bearing `CommandEnvelope` values with `submit_command`; they must not call domain mutation handlers directly.
- Command handlers are registered by command type and execute in the scheduler's command phase. They receive the envelope and current tick context.
- The ingress queue is bounded and thread-safe. Queue saturation is explicit (`False`), so the caller must apply backpressure or return an overload response.
- Unknown command types are rejected; handler exceptions produce a failed command result without aborting the remaining tick.
- This is an internal foundation only. Authentication/authorization, actor identity binding from a trusted connection, command-ID deduplication/idempotency, durable results, and a network gateway are not implemented. Until authentication exists, only trusted server-side code may submit commands; never trust a client-supplied `actor_id` as proof of identity.

## Migration rules

1. Do not register an existing system until its old update path is removed or disabled for that system.
2. Never run the same bot/task/resource update from both the legacy world loop and the new scheduler.
3. Clients submit intent-bearing commands with unique command IDs; the server authenticates the actor, authorizes the action, validates world state, and commits results.
4. Snapshots/events sent to clients are read-only projections of server-owned state.
5. Client rendering frequency and visibility never change authoritative simulation time.

## Explicitly deferred

Authentication/authorization, persistence, WebSocket transport, snapshot/event replication, idempotency storage, server worker lifecycle, authoritative bot migration, and removal of legacy client-side game logic. These require separate design and implementation stages.

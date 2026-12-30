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
- `submit_command(envelope, source_id=...)` is the thread-safe external ingress. `source_id` must be assigned by trusted server code, not copied from an untrusted client field. The envelope's `actor_id` is descriptive data and is not authentication.
- Commands are separated into per-source FIFO queues. Each player and each trusted internal producer (for example, Комплекс, Штаб or a bot service) receives its own source queue. Do not collapse all internal producers into one shared source if they must receive independent service.
- The command scheduler uses Deficit Round Robin (DRR), based on Shreedhar and Varghese (1995): each active source receives a quantum; the estimated cost of each command is deducted from that source's deficit; unused deficit carries over while its queue remains active. Sources are visited in round-robin order. A source whose next command costs more than its current deficit waits for a later visit, rather than blocking other sources.
- Command cost is a positive integer supplied by a server-registered cost estimator for each command type. It must represent a bounded, normalized estimate of work, not a client-provided value or an arbitrary payload field. The scheduler rejects invalid estimates and commands whose estimated cost exceeds `max_command_cost`.
- The scheduler applies per-source and global queue limits, a per-tick command-count limit, a per-tick estimated-cost limit, and a soft wall-clock processing budget. A command handler is indivisible: the wall-clock budget is checked between commands, so a single slow handler can still overrun it. Handlers must remain bounded and avoid blocking I/O.
- Equal quantum means equal service in normalized estimated-work units, not equal command counts and not guaranteed equal wall-clock CPU time. Weighted shares are not enabled yet; weights should be introduced only with an explicit policy for players and internal services.
- The DRR adaptation is not a claim that Linux CAKE schedules application CPU time. The original algorithm schedules packet lengths; Knowcraft substitutes trusted command-work estimates for packet lengths. This adaptation must be calibrated against measured handler costs before production use.
- Queue saturation returns `False`; callers must apply backpressure or return an overload response rather than silently retrying forever.
- Unknown command types are rejected; handler exceptions produce a failed command result without aborting the remaining command batch. Results are diagnostic and retained only in a bounded in-memory window.
- `ACTIVE` and `LOW_ACTIVITY` set the host loop rate; `SUSPENDED` stops simulation updates. Server mode changes are explicit, not driven by client visibility. Systems retain their configured frequencies, limited by the host tick rate.
- Event-handler and system exceptions still propagate to the host; event delivery does not yet have an isolation/retry policy. The host owns shutdown and error handling; no automatic restart or retry is implemented.

## Command ingress boundary

- Only the scheduler thread may commit authoritative world-state changes.
- External callers submit intent-bearing `CommandEnvelope` values with a trusted server-assigned source ID; they must not call domain mutation handlers directly.
- Command handlers are registered by command type and execute in the scheduler's command phase. They receive the envelope and current tick context.
- The ingress queues are thread-safe. Queue saturation is explicit (`False`), so the caller must apply backpressure or return an overload response.
- Unknown command types are rejected; handler exceptions produce a failed command result without aborting the remaining tick.
- Authentication/authorization, trusted connection-to-actor binding, command-ID deduplication/idempotency, durable results, and a network gateway are not implemented. Until authentication exists, only trusted server-side code may submit commands; never trust a client-supplied `actor_id` as proof of identity.

## Migration rules

1. Do not register an existing system until its old update path is removed or disabled for that system.
2. Never run the same bot/task/resource update from both the legacy world loop and the new scheduler.
3. Clients submit intent-bearing commands with unique command IDs; the server authenticates the actor, authorizes the action, validates world state, and commits results.
4. Snapshots/events sent to clients are read-only projections of server-owned state.
5. Client rendering frequency and visibility never change authoritative simulation time.

## Explicitly deferred

Authentication/authorization, persistence, WebSocket transport, snapshot/event replication, idempotency storage, server worker lifecycle, authoritative bot migration, and removal of legacy client-side game logic. These require separate design stages.

## Reference implementations

- Nakama authoritative matches: the server buffers client messages and supplies the messages received between ticks to a single match loop. The match loop is periodically invoked even without input. See https://heroiclabs.com/docs/nakama/concepts/multiplayer/authoritative/ and https://github.com/heroiclabs/nakama/blob/master/server/match_handler.go.
- Deficit Round Robin: M. Shreedhar and G. Varghese, "Efficient Fair Queuing using Deficit Round Robin" (SIGCOMM 1995). The original algorithm keeps a deficit counter per active flow, adds a quantum on each round, deducts packet length, and carries unused deficit forward. See https://conferences.sigcomm.org/sigcomm/1995/papers/shreedhar.pdf.
- Linux CAKE is a production implementation of weighted DRR and flow isolation, but it schedules network traffic, not arbitrary application CPU time. See https://linux.googlesource.com/linux/kernel/git/torvalds/linux/%2B/267594792a71018788af69e836c52e34bb8054af/net/sched/sch_cake.c.

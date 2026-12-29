# Knowcraft World Runtime Foundation

## Target boundary

- **Server runtime is authoritative** for world state, actors, bots, tasks, resources, base coordination and terminal communication.
- **Client runtime is presentation and command input**: rendering, animation, camera, UI and transport of user commands.
- **Shared contracts** define protocol envelopes and validation only. They do not grant the client authority to calculate or commit game outcomes.
- A runtime instance belongs to one world. Client visibility/activity must never determine whether the server simulates that world.

## Activity modes

Client: `ACTIVE`, `BACKGROUND`, `SUSPENDED`. Client background mode suppresses rendering; it does not control server activity.

Server: `ACTIVE`, `LOW_ACTIVITY`, `SUSPENDED`. Server mode is a world policy, never inferred from browser visibility or player disconnection.

## Current scaffold status

The initial scaffold provides protocol constants, a client activity manager, a render scheduler, a client world runtime, a network command envelope, and Python server runtime/scheduler containers. It is deliberately not connected to existing gameplay and has no registered game systems. The server scheduler exposes an explicit `step()` method; it does not start a background worker automatically.

## Migration rules

1. Do not register an existing system until its old update path is removed or disabled for that system.
2. Never run the same bot/task/resource update from both the legacy world loop and the new scheduler.
3. Clients submit intent-bearing commands with unique command IDs; the server authenticates the actor, authorizes the action, validates world state, and commits results.
4. Snapshots/events sent to clients are read-only projections of server-owned state.
5. Client rendering frequency and visibility never change authoritative simulation time.

## Explicitly deferred

Authentication/authorization, persistence, WebSocket transport, snapshot/event replication, idempotency storage, server worker lifecycle, authoritative bot migration, and removal of legacy client-side game logic. These require separate design and implementation stages.

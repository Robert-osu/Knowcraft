# Multiplayer vertical slice — implementation audit

**Branch:** `feature/railway-postgres-pgsodium`  
**Source review:** 2027-01-02  
**Status:** **PARTIAL — source path exists; test deployment and two-client verification remain open.**  
**Scope:** one Linux application server, one PostgreSQL database, one published 64×64 World, and two simultaneous player accounts.

## Implemented in source

- Identity registration creates one stable `player_id` per account; the account session is stored as a hash in `identity.sessions`.
- The WebSocket Gateway at `/api/game/ws` verifies the same-origin HttpOnly `knowcraft_session` cookie using the restricted Identity DB role. It derives `user_id` and `player_id` from the database, enforces an explicit Origin allowlist, and rechecks session revocation/expiry every 15 seconds.
- Gateway bootstrap creates or resolves the authenticated player's Region-owned actor and waits for its durable spawn commit.
- The published World snapshot and committed Region actor snapshots are streamed to the client. The browser projects other players from those snapshots and reduces ordered movement/spawn/transfer events.
- WASD submits only a command UUID and one cardinal direction. The server derives actor/source/Region/ownership metadata, validates walkability and occupancy, and commits movement through the Region Scheduler and PostgreSQL authority boundary.
- Same-server Region boundary movement has an atomic dual-Region transfer path. Remote Region-owner routing is not implemented.
- The initial Headquarters configuration exposes two deterministic spawn slots, sufficient for the requested two-player MVP.

## Test environment state

Target: Railway project `Knowcraft-Gate-A-Test`, environment `test`, PostgreSQL service `Postgres-Gate-A`.

- Alembic revision `0022_local_control_plane` is applied.
- Migrations `0015–0022` were applied in sequence from revision `0014`.
- The `knowcraft_world_publisher` and `knowcraft_identity_app` component roles exist as restricted `NOLOGIN` roles.
- Local Control Plane acquire/renew/release, stale-grant rejection, DB fence installation, and monotonic epoch behavior passed a bounded runtime smoke check. The smoke transaction was rolled back.
- The 20 public application tables were empty at the post-migration verification point. No published World or player accounts existed then.
- Railway has PostgreSQL and a Migration Runner in this environment, but no application/Gateway service yet.
- The separate `gallant-alignment / production` app service still tracks `main`; it was not modified.

## Remaining blockers before two-player verification

1. Provision a dedicated login for `knowcraft_identity_app` and configure `KNOWCRAFT_IDENTITY_DATABASE_URL`. The component role alone cannot authenticate a database connection.
2. Provision a dedicated publisher login for `knowcraft_world_publisher`, generate the initial 64×64 World with the existing World Creation pipeline, validate it, and publish it once. Do not use the migration-owner or superuser credential as the application publisher.
3. Configure the gameplay runtime and fencer URLs using their separate restricted logins, select `KNOWCRAFT_CONTROL_PLANE=local`, set the stable World ID/version, and configure `KNOWCRAFT_WS_ALLOWED_ORIGINS`.
4. Add and deploy a Knowcraft application service in the isolated `test` environment. Do not deploy this slice to production yet.
5. Connect two distinct accounts from two browser sessions. Verify both actors are committed, both appear in each other's Region projection, and movement by either player appears for the other through committed events.

## Deliberate MVP limits

- Exactly two initial Headquarters spawn slots are authored for this slice.
- Only player movement is enabled as a gameplay command. Mining, chat, Terminal actions, bots, and other gameplay commands are not yet server-authoritative multiplayer operations.
- Both Regions involved in a transfer must be hosted by the same application server. Cross-server Region-owner RPC is deferred.
- This audit is source inspection plus the separately recorded migration/Control Plane smoke evidence. Application tests, CI, and a two-browser runtime session have not been run.

## Next implementation gate

Provision the restricted Identity and World Publisher logins, publish the initial World, deploy the application to the isolated test environment, then perform the two-client acceptance check. Keep production unchanged until that check passes.

# Multiplayer vertical slice — implementation audit

**Branch:** `feature/railway-postgres-pgsodium`  
**Source review:** 2027-01-02  
**Status:** **PARTIAL — one-server test deployment is online; two-client acceptance remains open.**  
**Scope:** one Linux application server, one PostgreSQL database, one published 64×64 World, and two simultaneous player accounts.

## Implemented in source

- The anonymous `/game` shell loads only the identity gate and its CSS. Game stylesheets and the world runtime script graph are deferred until `knowcraft:identity-ready`; the loader and world host remain hidden before authentication. This prevents world renderers, texture loading, bots, profiler, and map assets from initializing on the login screen.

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
- The initial `knowcraft-world` v3 World is published: 16 Regions (16×16 tiles), 16 terrain artifacts, and 32 resource/object layer artifacts. Runtime read-back and published module construction passed.
- The `Knowcraft-Multiplayer` application service is online on one IAD replica at `https://knowcraft-multiplayer-test.up.railway.app`.
- Runtime startup created 16 Region states, 16 installed ownership fences, 16 local Control Plane grants, and 16 ownership transitions. No accounts or player actors exist yet.
- The Identity DB login guard passed: `knowcraft_identity_gateway_login` is switched to `knowcraft_identity_app`; an invalid session cookie is rejected.
- The separate `gallant-alignment / production` app service still tracks `main`; it was not modified.

## Remaining blockers before two-player verification

1. Register two distinct nickname/password accounts at the test application, using separate browser profiles or one normal and one private window.
2. Connect both sessions to the same `knowcraft-world` Region. Verify both actors are committed and appear in each other's projection.
3. Move each player and verify the other client receives the committed movement/event. This is the outstanding acceptance gate; no browser automation or test suite has been run.
4. Keep production unchanged until the two-client acceptance check and the Gateway/Runtime process-isolation decision are complete.

## Deliberate MVP limits

- Exactly two initial Headquarters spawn slots are authored for this slice.
- Only player movement is enabled as a gameplay command. Mining, chat, Terminal actions, bots, and other gameplay commands are not yet server-authoritative multiplayer operations.
- Both Regions involved in a transfer must be hosted by the same application server. Cross-server Region-owner RPC is deferred.
- This audit is source inspection plus the separately recorded migration/Control Plane smoke evidence. Application tests, CI, and a two-browser runtime session have not been run.

## Next implementation gate

Provision the restricted Identity and World Publisher logins, publish the initial World, deploy the application to the isolated test environment, then perform the two-client acceptance check. Keep production unchanged until that check passes.

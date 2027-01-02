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
- The Gateway sends a compact catalog of all Region IDs/coordinates and a separate compact catalog of static building placements. Only the initial 3×3 Region window receives terrain/resource and actor snapshots. The client keeps terrain/resources only for loaded Regions. After this player's committed Region-transfer event, the Gateway recenters the window, sends newly active Region snapshots, unloads distant Regions, and polls ordered events only for the active cursor set.
- WASD submits only a command UUID and one cardinal direction. The server derives actor/source/Region/ownership metadata, validates walkability and occupancy, and commits movement through the Region Scheduler and PostgreSQL authority boundary.
- Same-server Region boundary movement has an atomic dual-Region transfer path. Remote Region-owner routing is not implemented.
- The initial Headquarters configuration exposes two deterministic spawn slots, sufficient for the requested two-player MVP.

## Gateway startup diagnostics

- The early `identity-ready` notification can fire before the deferred game module graph registers `WorldNetworkClient`. The notification handler now waits for the module to exist; the main authenticated startup path still fails explicitly if registration is missing after module loading.
- Player actor bootstrap failures keep a generic WebSocket close reason for the client, while the Gateway now logs the server-side exception and traceback. This is needed to distinguish an unavailable/non-local actor Region, PostgreSQL directory mismatch, ownership/fencing rejection, or spawn command failure without exposing internals to the browser.
- The Firefox anti-fingerprinting `screen.availWidth/availHeight` warning is browser-generated and unrelated to Gateway or actor bootstrap.

## Bounded Region replication — implemented, not yet runtime-verified

- The initial client window is a square with a one-Region radius (up to 9 of 16 Regions in the current 4×4 world).
- The catalog contains only stable Region identity and grid coordinates; it does not contain terrain or resource payloads.
- The Gateway derives the center from the authenticated player's committed actor Region. It does not accept client-supplied Region IDs or coordinates as subscription authority.
- A committed `player.actor.transferred_out` event for this player triggers a directory lookup and window recenter. Newly entering Regions are sent with their current actor projection; Regions leaving the window are unloaded.
- Event cursors exist only for active Regions. PostgreSQL remains authoritative for every Region; the client window is only a bounded projection.
- The client inserts streamed terrain/resources into its TileMap and removes those cells on unload. The global Region catalog is retained for world bounds and identity checks.
- Static building definitions/placements are sent separately as a compact global object catalog, so a returning player can spawn far from Headquarters without losing its definition. Mutable object-placement deltas and player-built structures are not implemented yet.
- No application tests, CI, or browser acceptance checks were run for this change. Static source review only.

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

1. Verify the initial login/game bootstrap transfers only the active Region window, not all terrain/resource layers.
2. Walk across multiple Region boundaries and verify new Region load, distant Region unload, actor continuity, and ordered event delivery.
3. Verify two simultaneous clients see each other only while their Regions are in the active replication window, and that PostgreSQL remains authoritative after reconnect.
4. Implement streamed static object/building projections before introducing player-placeable buildings or world edits.
5. Keep production unchanged until the browser acceptance checks pass.

## Region failure diagnostics and secret handling

- Region scheduler, ownership-renewal, ownership-release, and startup-cleanup failures now emit a server log with the Region ID, failure phase, exception class, SQLSTATE when available, and traceback frames.
- Scheduler loop failures additionally emit a bounded phase (`claim_execution_thread`, `running_guard`, `tick`, `wait`, or `system_shutdown`), a stable allowlisted failure code where recognized, and non-secret lifecycle state (owner-thread match, running/stepping flags, and mode). Unknown failures expose only their exception class; exception text, SQL statements, bound parameters, and authority proofs remain excluded. Scheduler exception stack frames are also logged without locals or exception text, to identify the internal caller when a tick is re-entered.
- SQLAlchemy wrapper messages, SQL statements, bound parameters, exception representations, and Owner/Coordinator proofs are deliberately excluded from logs and the public Region diagnostics projection. This avoids leaking fencing credentials while retaining the failing code path and database error class.
- The Region diagnostics `error` field contains only exception class and SQLSTATE metadata. The browser still receives a generic actor-bootstrap failure; detailed server diagnostics remain in Railway logs.
- This is diagnostic instrumentation only. No test suite, CI, or browser acceptance run was performed.


## Browser module-loading dependency audit (2027-01-02)

The authenticated startup path in `app/static/game-entry.js` was checked against `new-world.js` and the module-to-module API references.

- The ordered eager list now contains 82 scripts: 78 active `tile-world/core` modules plus `runtime/shared/runtime-contracts.js`, `runtime/client/activity-manager.js`, `runtime/client/client-world-runtime.js`, and `runtime/client/network-client.js`.
- Three post-snapshot scripts remain: `new-world.js`, `evolution-choice.js`, and `evolution-stage-choice.js`. Assistant modules have a separate initialization path.
- The Gateway network client is active and consumes the shared runtime contract.
- `ClientWorldRuntime` and `WorldActivityManager` are instantiated by `new-world.js`; `ClientWorldRuntime` owns the published-World bootstrap lifecycle and injected `WorldLoop` driver. `RenderScheduler` remains excluded because the existing `WorldLoop` is the sole frame scheduler.

Static dependency closure includes these important edges:

- `WorldBootstrap` → `TextureLoader`, `TileRegistry`, `TileDefinition`, `TileVariationGenerator`, `TileMap`, `TileNavigation`, `TileRenderer`; `TileRenderer` → `Lighting`, `BitmapCache`, `RockSurfaceRenderer`, `ShadowRenderer`, `DrawableRenderer`, `TileScenePreparer`.
- `WorldSceneRenderer` → `RenderCommandQueue`, `DepthResolver`.
- `WorldViewportLifecycle` → `WorldSkillsDialog`, `GameEvents`, `WorldAchievementsDialog`, `WorldGameActionButtons`, `WorldAssistantWidget`.
- `WorldLoop` → `KnowcraftRuntimeActivityMonitor`, `KnowcraftWorldProfiler`.
- `WorldAgentBridge` → `AgentRuntime`, `GameEvents`, `PathCodec`, `AgentPlayerContext` → `AgentWorldMap`.
- `BotManager` → `BotProcessor`, `BotBrain`; `BaseCoordinationCenter` → `TerminalEndpoint`, `PathCodec`.
- Headquarters dispatch and worker modules depend on `AgentPathfinder`, `BotBehaviorLibrary`, `HeadquartersKnowledgeMap`, `WorldSkills`, `WorldMiningController`, and `WorldTerritoryScan`.
- `GameEvents` → `GameEventContracts`.

Nine unreachable/dormant scripts remain outside eager loading, without deleting their source files: `achievement-client.js`; `terminal-map-composer.js`, `terminal-map-data.js`, `terminal-map-renderer.js`, `terminal-map-view.js`, `terminal-map-assets.js`, `terminal-map-controller.js`; `terminal-management.js`; and `render-scheduler.js`.

**Architecture status:** the loading cleanup removes modules with no active caller. The first client Runtime lifecycle integration is active, but the game has not completed migration to the new Runtime. `new-world.js` still builds most active world subsystems from the legacy `KnowcraftTileWorld` module graph. `WorldBootstrap` also dynamically imports `world-entities.js` and `building-system.js` during world initialization; those are outside the ordered manifest count.

This is static source analysis only. No application tests, CI, browser checks, or runtime load measurements were run.


## Client Runtime lifecycle integration (2027-01-02)

The client Runtime is now instantiated by `new-world.js` for the authenticated client session (the Runtime's `sessionId` is deliberately not the authoritative `world_id`):

- `game-entry.js` eagerly loads the shared Runtime contracts, `WorldActivityManager`, and `ClientWorldRuntime` before the Gateway network client.
- `ClientWorldRuntime` owns the ordered initialization lifecycle for the published-World bootstrap. The bootstrap still performs the existing snapshot validation and legacy presentation construction; its authority and data contracts are unchanged.
- The existing demand-driven `WorldLoop` is injected as the Runtime execution driver. Activity mode transitions control its start/stop boundary. This avoids running the Runtime's standalone `RenderScheduler` in parallel with the existing simulation loop.
- Initialization failure rolls back successfully initialized lifecycle stages in reverse order. Explicit Runtime destruction suspends and destroys the driver and then destroys registered lifecycle stages in reverse order.

**Migration status:** this is the first active lifecycle integration, not a complete client architecture migration. Rendering, input, camera, HUD, bot presentation, and most subsystem construction remain composed by `new-world.js` and legacy `KnowcraftTileWorld` modules. The Gateway client remains separately owned by the authenticated entry path. Pagehide teardown, subsystem disposers, render caches, and viewport surface cleanup are wired through ClientWorldRuntime; WorldBootstrap now has a dedicated destroy operation for its owned client-side domain/render resources; higher-level composition objects in `new-world.js` remain separately owned. No tests, CI, browser checks, or runtime measurements were run.


The modal-resume path also resets the injected driver's frame clock and wakes it through `ClientWorldRuntime`; `new-world.js` no longer starts or stops the `WorldLoop` directly after Runtime construction.


## Runtime resource disposal ownership (2027-01-02)

The Runtime now exposes `registerDisposer(id, dispose)` for resources whose construction remains in the legacy composition module. It accepts synchronous or asynchronous cleanup, runs callbacks once in reverse registration order, and runs them on explicit Runtime destruction or bootstrap initialization rollback. Runtime shutdown first suspends the existing frame driver, then disposes registered resources and lifecycle stages, and finally destroys the driver/activity manager.

Registered resources include: base bot system (which now destroys all registered BotManagers), World Agent bridge, World Input listeners, player-action coordinator GameEvents subscription, modal-state subscription, viewport lifecycle listeners/observers and child widgets/dialogs, zoom viewport render surface, performance sampling interval, active scan/mining work, and every direct `window.addEventListener` subscription in `new-world.js`. All 11 direct window listeners now use named handlers (or existing named callbacks) and have matching Runtime disposers. Their disposer registrations are deliberately last, so reverse-order shutdown removes event entry points before tearing down the resources they call. The published-world bootstrap lifecycle itself still has no dedicated destroy operation. Rendering teardown is now Runtime-owned: the ground chunk cache cancels prefetch and removes its visibility listener; TileRenderer releases prepared-scene bitmap caches through BitmapCache; WorldRenderSurfaceManager releases all viewport obstacle/ground buffers and owned UI canvases, then resets the primary canvas backing store while leaving the page-shell canvas element in place. Secondary viewport teardown uses the same manager path. No tests, CI, or browser checks were run.


## Runtime-owned render resource lifecycle (2027-01-02)

The authenticated composition registers two additional Runtime disposers. `render-cache-resources` destroys the ground chunk cache and the current TileRenderer after the WorldLoop has been suspended. GroundChunkCache teardown cancels any pending requestIdleCallback/setTimeout prefetch, clears cached chunk canvases, and removes the document visibility listener. TileRenderer teardown releases every active prepared-scene bitmap entry through BitmapCache.destroy().

`render-surface-manager` destroys all registered render surfaces. This releases per-surface obstacle canvases and composed ground buffers, removes owned UI overlay canvases, restores parent positioning introduced for overlays, and clears the primary canvas backing store without removing the page-shell canvas element. Zoom viewport destruction delegates to the same manager unregister operation, preventing separate cleanup paths from diverging. Cache-busting query versions in `game-entry.js` were advanced for the changed rendering modules.

WorldBootstrap now destroys its TileMap, TileRenderer, building system and its canvas caches, texture loader and pending image loads, entity registry, and Region event subscriptions. Runtime invokes this lifecycle destroy after stopping the frame driver and registered resources. Static source inspection only; no tests, CI, browser checks, or runtime measurements were run.

## WorldBootstrap teardown lifecycle (2027-01-02)

`WorldBootstrap.create()` now retains the resources it constructs and exposes idempotent `destroy()`. Teardown removes Region-loaded/unloaded listeners, destroys TileRenderer and BuildingSystem (including shadow masks, cached shadow bitmaps, sprite-frame metrics, and pending image requests), destroys the texture loader and cancels pending texture requests, clears the TileMap and TileRegistry, destroys the entity registry, and resets the presentation references only when they still point to this bootstrap's instance. The page-shell canvas and outer render surfaces remain owned by WorldRenderSurfaceManager/ClientWorldRuntime.

`new-world.js` registers the bootstrap as a Runtime lifecycle with a destroy callback. ClientWorldRuntime now adds the currently initializing lifecycle to the rollback stack before awaiting `initialize()`, so a rejection midway through snapshot/assets/world construction triggers cleanup of partially created resources rather than skipping the failing stage. The building-system loader now reuses one promise per in-flight image and can reject pending work during teardown.

This closes the WorldBootstrap-owned resource gap. The Gateway connection and remaining `new-world.js` composition services retain their existing independent ownership. Static inspection only; no tests, CI, browser checks, or runtime measurements were run.

WorldBootstrap cancellation is connected to Runtime destruction: Runtime calls the active lifecycle's optional `cancel()` before waiting for its initialization promise. Bootstrap aborts its `AbortController`, and the Gateway snapshot wait plus pending player-sprite wait observe that signal. Texture and building image loaders also cancel their in-flight requests. Thus page/session teardown does not wait indefinitely for a snapshot or asset that has not arrived. The lifecycle's normal `destroy()` then runs after initialization settles; all cleanup methods are idempotent.

## Scheduler tick and ownership-renewal serialization (2027-01-02)

The test deployment exposed a scheduler failure during Region ownership renewal: renew_postgres_authority() holds the scheduler execution lock while renewing the Control Plane grant and installing the PostgreSQL fence, but the host loop previously called step() in fail-fast mode. A tick arriving during that intentional critical section raised 'simulation tick is already running' and incorrectly failed the Region.

ServerSimulationScheduler.run() now waits for the shared execution lock before starting its next tick. The tick timestamp is captured only after lock acquisition, so authority-renewal latency is not misreported as simulation time. Direct/manual step() calls retain their fail-fast default to preserve re-entry detection. This is a source-level correction; tests and browser verification remain unrun.


## Starting-base clearance generation (2027-01-02)

The initial Headquarters + Terminal geometry now has a shared World Creation
contract. The five-tile clearance around their combined footprint is generated as
walkable earth and excludes crystal anchors across the four affected Regions.
Terrain generator v2 and initial World/profile/pipeline v4 produce the new
immutable artifact set. This changes generation source only: already published
World versions are append-only and are not rewritten. The active test deployment
must be pointed at a newly generated/published version before the cleared area is
visible in the game. No tests, CI, publication, database write, or browser check
was run for this source change.

The published-world validator remains backward-compatible with terrain generator v1 artifacts; the clearance semantic check is applied only to v2. Existing published worlds therefore remain readable while the new version is prepared.


### Test publication procedure

`python -m app.world_creation.publish_initial_world` is the one-shot test publisher. It reads the existing immutable World seed for the configured `KNOWCRAFT_WORLD_ID`, connects as `knowcraft_world_publisher` using `PGHOST`, `PGPORT`, `PGDATABASE`, and `PUBLISHER_LOGIN_PASSWORD`, generates World v4, validates all Region and layer artifacts plus the starting-base clearance invariant, publishes in one PostgreSQL transaction, and reads the published version back to verify its manifest and artifact counts. Run it only in the isolated test environment. It never runs migrations, changes or deletes prior versions, or writes gameplay state. After successful publication, set the multiplayer service's `KNOWCRAFT_PUBLISHED_WORLD_VERSION=4` and redeploy that test service. Remove the temporary publisher service after its one-shot run.

The one-shot publisher first provisions the dedicated `knowcraft_world_publisher` login using the test DBA credential, after checking that the connected DBA has `CREATEROLE` or superuser authority. It then disposes the DBA connection and performs publication using only the dedicated publisher role. The publisher password is stored as a test-only Railway variable; no DBA identity is used for World writes.

Publisher credential provisioning passes the password through a transaction-local PostgreSQL setting and executes a fixed DO block; the password is not interpolated into SQL text. Database exceptions during credential provisioning are sanitized before logging so bound credentials are not emitted in Railway logs.


### Player movement presentation

Committed player movement targets count as pending world-loop work, including when no input key is held. The loop uses the dynamic frame cadence until the interpolation queue drains. The current server protocol still accepts one cardinal tile step per command; continuous free movement and diagonal server commands are not implemented. This is a presentation fix, not a change to server authority. Runtime behavior has not been verified in a browser.

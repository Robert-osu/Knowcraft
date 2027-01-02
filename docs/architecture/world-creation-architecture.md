# World Creation Architecture — historical design note

This file is retained only as a pointer for older references. Its former cross-Region
boundary-context, halo, shared-edge planning, and reconciliation proposals are superseded.

The active contract is [World Creation Architecture](world-creation.md). The current
decision is that each Region is generated and validated independently from only its
immutable World inputs and its own coordinate bounds. Generation emits no neighbor halo,
does not read adjacent Region artifacts, and does not require shared-edge plans.

Interactions that cross Region ownership boundaries (player/bot movement, commands,
and target resolution) belong to Region Runtime. Do not reintroduce generation-time
coupling without a concrete gameplay requirement and an explicit architecture decision.


### Starting-base rock/resource clearance (source implemented; new World publication required)

The initial Headquarters/Terminal group now shares one geometry contract in
`app/world_creation/starting_base_layout.py`. Its combined logical footprint is
surrounded by a five-tile rectangular clearance zone (inclusive world coordinates
x=2..20, y=5..20 for the current base placement). The terrain generator emits
`earth` and suppresses crystal anchors throughout that zone. Because the rule is
based on world coordinates, it applies consistently in all four Regions crossed
by the zone; no neighboring Region reads or client-side terrain mutation are used.
The crystal resource layer naturally inherits the cleared area from the terrain
artifact. The World validator also rejects any artifact that places a rock or crystal anchor
inside the protected clearance bounds. The terrain generator is versioned from 1 to 2; the initial profile,
World definition, and generation pipeline advance to version 4. Existing published
World versions remain immutable and continue to show their previous terrain until
a new version is generated and published. No publication, database write, test,
CI, or browser verification is performed by this source change.

The validator accepts immutable terrain generator v1 artifacts for read compatibility and applies the starting-base clearance invariant only to v2 artifacts. The v1 generator is not used for new generation.


### Test publication procedure

`python -m app.world_creation.publish_initial_world` is the one-shot test publisher. It reads the existing immutable World seed for the configured `KNOWCRAFT_WORLD_ID`, connects as `knowcraft_world_publisher` using `PGHOST`, `PGPORT`, `PGDATABASE`, and `PUBLISHER_LOGIN_PASSWORD`, generates World v4, validates all Region and layer artifacts plus the starting-base clearance invariant, publishes in one PostgreSQL transaction, and reads the published version back to verify its manifest and artifact counts. Run it only in the isolated test environment. It never runs migrations, changes or deletes prior versions, or writes gameplay state. After successful publication, set the multiplayer service's `KNOWCRAFT_PUBLISHED_WORLD_VERSION=4` and redeploy that test service. Remove the temporary publisher service after its one-shot run.

The one-shot publisher first provisions the dedicated `knowcraft_world_publisher` login using the test DBA credential, after checking that the connected DBA has `CREATEROLE` or superuser authority. It then disposes the DBA connection and performs publication using only the dedicated publisher role. The publisher password is stored as a test-only Railway variable; no DBA identity is used for World writes.

Publisher credential provisioning passes the password through a transaction-local PostgreSQL setting and executes a fixed DO block; the password is not interpolated into SQL text. Database exceptions during credential provisioning are sanitized before logging so bound credentials are not emitted in Railway logs.

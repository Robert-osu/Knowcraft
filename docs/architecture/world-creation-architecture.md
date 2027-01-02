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

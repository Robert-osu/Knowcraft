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

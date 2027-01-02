# Server Runtime Roadmap — Identity addition

This addendum records the new prerequisite for the previously open authenticated external Gateway boundary.

- **L1 guarantee:** every player command must be bound to a server-authenticated account and server-issued player identity; a client cannot claim actor identity.
- **L2 owner:** Identity and authenticated ingress, separate from Region Runtime and World Creation.
- **L3 modules:** `app/identity/database.py`, `security.py`, and `router.py`; PostgreSQL migration `0017_identity_accounts.py`.
- **L4 invariants:** one unique nickname per account; one stable player identity per account; password hashes only; opaque revocable sessions; optional verified email for recovery; no identity DB access to gameplay-authoritative tables.
- **L5 source status:** API and schema source added. Migration application, role provisioning, SMTP configuration, authenticated Gateway-to-CommandEnvelope integration, and player entity/world-spawn lifecycle remain open. Do not mark the external Gateway boundary complete from account registration alone.


## Gateway integration progress

The Identity introspection endpoint for Ory Oathkeeper is implemented at
`/api/identity/session/check`. A short-lived Oathkeeper RS256 ID-token verifier and
bounded authenticated WebSocket handshake are implemented in
`app/network_gateway/` and mounted by `app/main.py`.

The WebSocket currently authenticates the connection, exposes the resolved account
and player IDs to that connection, supports ping/pong, enforces an exact Origin
allowlist and a bounded connection lifetime, and rejects gameplay commands. This is
deliberate: migration 0017 creates `player_id`, but the authoritative
`player_id → gameplay actor_id` and `player_id → Region` lifecycle is not yet
implemented. Command ingress must not guess either mapping or trust client identity
fields.

Oathkeeper deployment, public-key mounting, JWT verifier configuration, gameplay
actor materialization, Region routing, command admission, and replication remain
pending. No tests, CI, migrations, or service startup were performed for this change.

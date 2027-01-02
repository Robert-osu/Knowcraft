# Server Runtime Roadmap — Identity addition

This addendum records the new prerequisite for the previously open authenticated external Gateway boundary.

- **L1 guarantee:** every player command must be bound to a server-authenticated account and server-issued player identity; a client cannot claim actor identity.
- **L2 owner:** Identity and authenticated ingress, separate from Region Runtime and World Creation.
- **L3 modules:** `app/identity/database.py`, `security.py`, and `router.py`; PostgreSQL migration `0017_identity_accounts.py`.
- **L4 invariants:** one unique nickname per account; one stable player identity per account; password hashes only; opaque revocable sessions; optional verified email for recovery; no identity DB access to gameplay-authoritative tables.
- **L5 source status:** API and schema source added. Migration application, role provisioning, SMTP configuration, authenticated Gateway-to-CommandEnvelope integration, and player entity/world-spawn lifecycle remain open. Do not mark the external Gateway boundary complete from account registration alone.

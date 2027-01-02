# Ory Oathkeeper for Knowcraft

This directory contains configuration templates, not a running deployment.

## Required configuration

1. Install a pinned Ory Oathkeeper release and mount:
   - `oathkeeper.yml` as its main configuration;
   - `access-rules.yml` at `/etc/oathkeeper/access-rules.yml`;
   - a private RSA JWK set at `/etc/oathkeeper/secrets/jwks.json`.
2. Keep the private JWK set out of Git and out of the Gateway container.
3. Export only the matching public JWK set to the Gateway at
   `KNOWCRAFT_GATEWAY_JWKS_PATH` (default
   `/etc/knowcraft/gateway/public-jwks.json`).
4. Configure the same issuer string in Oathkeeper `mutators.id_token.config.issuer_url`
   and `KNOWCRAFT_GATEWAY_TOKEN_ISSUER`.
5. Set `KNOWCRAFT_WS_ALLOWED_ORIGINS` to a comma-separated exact list of allowed
   browser origins, including scheme and port where applicable.
6. Set `KNOWCRAFT_WS_MAX_LIFETIME_SECONDS` between 30 and 900; default is 300.
7. Replace the public-origin placeholder in `oathkeeper.yml` and adapt both upstream
   URLs and the access-rule host/port to the actual private deployment network.

## Local topology represented by the templates

- Knowcraft application: `127.0.0.1:8000`
- Oathkeeper proxy: `0.0.0.0:4455`
- Oathkeeper API: `127.0.0.1:4456` (must not be exposed publicly)
- Browser WebSocket: `ws://localhost:4455/api/game/ws` for local development only

For production, terminate TLS at the public edge and keep the application upstream
and Oathkeeper API private. The application WebSocket route must not be reachable
from the public network around Oathkeeper.

## Current behavior

The application exposes `/api/identity/session/check` for Oathkeeper session
introspection and `/api/game/ws` for the authenticated handshake. The WebSocket
currently supports `ping`/`pong` and reports the authenticated account/player
identity. Gameplay commands are intentionally rejected until the player-to-gameplay
actor mapping and Region routing contract are implemented. This is not yet a playable
multiplayer release.

No services are started by these files. No migrations or tests are run automatically.

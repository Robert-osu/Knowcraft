"""Authenticated WebSocket ingress for the multiplayer Gateway foundation.

This stage establishes the Oathkeeper-to-Gateway identity boundary and bounded
connection lifecycle. Gameplay command routing remains disabled until player-to-actor
materialization and Region selection are implemented.
"""
from __future__ import annotations

import asyncio
import json
import os
import time

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from .identity import GatewayAuthenticationError, verify_gateway_token


router = APIRouter(tags=["network-gateway"])
MAX_MESSAGE_CHARS = 64 * 1024
DEFAULT_CONNECTION_LIFETIME_SECONDS = 300


def _allowed_origins() -> frozenset[str]:
    raw = os.getenv("KNOWCRAFT_WS_ALLOWED_ORIGINS", "")
    return frozenset(value.strip() for value in raw.split(",") if value.strip())


def _connection_lifetime() -> int:
    raw = os.getenv(
        "KNOWCRAFT_WS_MAX_LIFETIME_SECONDS",
        str(DEFAULT_CONNECTION_LIFETIME_SECONDS),
    )
    try:
        value = int(raw)
    except ValueError as exc:
        raise RuntimeError("KNOWCRAFT_WS_MAX_LIFETIME_SECONDS must be an integer") from exc
    if not 30 <= value <= 900:
        raise RuntimeError("WebSocket maximum lifetime must be between 30 and 900 seconds")
    return value


def _bearer_token(websocket: WebSocket) -> str:
    authorization = websocket.headers.get("authorization", "")
    scheme, separator, token = authorization.partition(" ")
    if not separator or scheme.lower() != "bearer" or not token.strip():
        raise GatewayAuthenticationError("Oathkeeper identity token is missing")
    return token.strip()


@router.websocket("/api/game/ws")
async def game_websocket(websocket: WebSocket) -> None:
    """Accept only Oathkeeper-signed identities and enforce a bounded connection."""
    origins = _allowed_origins()
    origin = websocket.headers.get("origin", "")
    if not origins or origin not in origins:
        await websocket.close(code=4403, reason="Origin is not allowed")
        return

    try:
        identity = verify_gateway_token(_bearer_token(websocket))
        lifetime = _connection_lifetime()
    except (GatewayAuthenticationError, RuntimeError):
        await websocket.close(code=4401, reason="Authentication failed")
        return

    await websocket.accept()
    connected_at = time.monotonic()
    await websocket.send_json({
        "type": "gateway.connected",
        "protocolVersion": 1,
        "userId": identity.user_id,
        "playerId": identity.player_id,
        "connectionLifetimeSeconds": lifetime,
    })

    try:
        while True:
            remaining = lifetime - (time.monotonic() - connected_at)
            if remaining <= 0:
                await websocket.close(code=1001, reason="Reconnect to refresh session")
                return
            try:
                raw = await asyncio.wait_for(websocket.receive_text(), timeout=remaining)
            except asyncio.TimeoutError:
                await websocket.close(code=1001, reason="Reconnect to refresh session")
                return
            if len(raw) > MAX_MESSAGE_CHARS:
                await websocket.close(code=1009, reason="Message is too large")
                return
            try:
                message = json.loads(raw)
            except json.JSONDecodeError:
                await websocket.close(code=1003, reason="Expected JSON messages")
                return
            if not isinstance(message, dict):
                await websocket.close(code=1003, reason="Expected a JSON object")
                return
            if message.get("type") == "ping":
                await websocket.send_json({"type": "pong", "requestId": message.get("requestId")})
                continue

            # Never accept commands until the authoritative player→actor and
            # player→Region mapping is installed. In particular, do not use any
            # actor_id/source_id supplied by the client as a fallback.
            await websocket.send_json({
                "type": "gateway.error",
                "code": "gameplay_ingress_not_ready",
                "message": "Gameplay command ingress is not enabled yet.",
            })
            await websocket.close(code=1013, reason="Gameplay ingress is not ready")
            return
    except WebSocketDisconnect:
        return

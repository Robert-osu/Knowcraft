"""Authenticated WebSocket ingress for active-Region replication and movement.

The Gateway validates the same-origin HttpOnly Identity session cookie, derives player
and actor identity server-side, streams a bounded Region window around the committed
player location, and routes direction-only movement through the trusted Region host.
Session revocation is rechecked while the connection remains open.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import time

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from starlette.concurrency import run_in_threadpool

from .identity import GatewayAuthenticationError, verify_gateway_session


router = APIRouter(tags=["network-gateway"])
logger = logging.getLogger(__name__)
MAX_MESSAGE_CHARS = 64 * 1024
DEFAULT_CONNECTION_LIFETIME_SECONDS = 300
SESSION_COOKIE_NAME = "knowcraft_session"
SESSION_RECHECK_INTERVAL_SECONDS = 15.0


def _allowed_origins() -> frozenset[str]:
    raw = os.getenv("KNOWCRAFT_WS_ALLOWED_ORIGINS", "")
    return frozenset(value.strip() for value in raw.split(",") if value.strip())


def _region_window(world_snapshot: dict, center_region_id: str, *, radius: int = 1) -> tuple[dict, ...]:
    """Return the bounded square of published Regions around an authoritative actor Region."""
    regions = world_snapshot.get("regions")
    if not isinstance(regions, list):
        raise RuntimeError("Published World Region list is invalid")
    center = next(
        (item for item in regions
         if isinstance(item, dict) and item.get("region_id") == center_region_id),
        None,
    )
    if center is None:
        raise RuntimeError("Player actor Region is absent from the published World")
    center_x, center_y = center.get("region_x"), center.get("region_y")
    if (
        isinstance(center_x, bool) or not isinstance(center_x, int)
        or isinstance(center_y, bool) or not isinstance(center_y, int)
    ):
        raise RuntimeError("Published Region coordinates are invalid")
    selected = tuple(
        sorted(
            (
                item for item in regions
                if isinstance(item, dict)
                and isinstance(item.get("region_x"), int)
                and not isinstance(item.get("region_x"), bool)
                and isinstance(item.get("region_y"), int)
                and not isinstance(item.get("region_y"), bool)
                and abs(item["region_x"] - center_x) <= radius
                and abs(item["region_y"] - center_y) <= radius
            ),
            key=lambda item: (item["region_y"], item["region_x"]),
        )
    )
    if not any(item.get("region_id") == center_region_id for item in selected):
        raise RuntimeError("Active Region window does not contain its center")
    return selected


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


@router.websocket("/api/game/ws")
async def game_websocket(websocket: WebSocket) -> None:
    """Accept only an active Identity session cookie and enforce bounded access."""
    origins = _allowed_origins()
    origin = websocket.headers.get("origin", "")
    if not origins or origin not in origins:
        await websocket.close(code=4403, reason="Origin is not allowed")
        return

    session_cookie = websocket.cookies.get(SESSION_COOKIE_NAME, "")
    try:
        identity = await run_in_threadpool(verify_gateway_session, session_cookie)
        lifetime = _connection_lifetime()
    except GatewayAuthenticationError:
        await websocket.close(code=4401, reason="Authentication failed")
        return
    except Exception:
        # Identity DB/configuration failures must fail closed without disguising
        # an infrastructure outage as an invalid player credential.
        await websocket.close(code=1013, reason="Identity service is unavailable")
        return

    runtime = getattr(websocket.app.state, "game_runtime", None)
    spawn_region_id = getattr(runtime, "player_spawn_region_id", None)
    if runtime is None or not spawn_region_id:
        await websocket.close(code=1013, reason="Authoritative game world is not ready")
        return

    await websocket.accept()
    try:
        spawn = await run_in_threadpool(
            runtime.ensure_player_actor,
            spawn_region_id,
            player_id=identity.player_id,
        )
        actor = spawn.get("actor") if isinstance(spawn, dict) else None
        deadline = time.monotonic() + 5.0
        while actor is None and time.monotonic() < deadline:
            actor = await run_in_threadpool(
                runtime.get_player_actor,
                spawn_region_id,
                player_id=identity.player_id,
            )
            if actor is None:
                command_id = spawn.get("command_id") if isinstance(spawn, dict) else None
                if command_id:
                    status = await run_in_threadpool(
                        runtime.get_command_status,
                        spawn_region_id,
                        source_id=f"player:{identity.player_id}",
                        command_id=command_id,
                    )
                    if status is not None and status.status.value in ("failed", "rejected"):
                        await websocket.send_json({
                            "type": "gateway.error",
                            "code": "player_spawn_failed",
                            "message": "The authoritative Region rejected the player spawn.",
                        })
                        await websocket.close(code=1008, reason="Player spawn failed")
                        return
                await asyncio.sleep(0.1)
        if actor is None:
            await websocket.send_json({
                "type": "gateway.error",
                "code": "player_spawn_not_committed",
                "message": "The authoritative Region has not committed the player spawn yet.",
            })
            await websocket.close(code=1013, reason="Player spawn is pending; reconnect")
            return
    except Exception:
        # Keep the client-facing close reason generic, but preserve the actual
        # failure and traceback in server logs for ownership/DB/bootstrap diagnosis.
        logger.exception(
            "Gateway could not initialize the authenticated player's actor "
            "in spawn Region %s",
            spawn_region_id,
        )
        await websocket.close(code=1013, reason="Player actor could not be initialized")
        return

    connected_at = time.monotonic()
    await websocket.send_json({
        "type": "gateway.connected",
        "protocolVersion": 1,
        "userId": identity.user_id,
        "playerId": identity.player_id,
        "connectionLifetimeSeconds": lifetime,
    })
    await websocket.send_json({
        "type": "player.actor.ready",
        "actor": actor,
    })

    published_snapshot = getattr(runtime, "published_world_snapshot", None)
    if published_snapshot is None:
        await websocket.send_json({
            "type": "gateway.error",
            "code": "published_world_snapshot_unavailable",
            "message": "The server has no verified published World snapshot.",
        })
        await websocket.close(code=1013, reason="World snapshot is unavailable")
        return
    world_snapshot = published_snapshot
    if not isinstance(world_snapshot, dict):
        await websocket.close(code=1013, reason="Published World snapshot is invalid")
        return
    active_center_region_id = actor["region_id"]
    active_regions = _region_window(world_snapshot, active_center_region_id)
    region_catalog = [
        {
            "region_id": region["region_id"],
            "region_x": region["region_x"],
            "region_y": region["region_y"],
        }
        for region in world_snapshot["regions"]
    ]
    # Building placements are a small static catalog, not terrain/resource
    # replication. Keep them available even when a returning player spawns far
    # from Headquarters and its Region is outside the active terrain window.
    object_catalog = [
        element
        for region in world_snapshot["regions"]
        for layer in region.get("layers", [])
        if layer.get("layer_kind") == "object"
        for element in layer.get("payload", {}).get("elements", [])
    ]
    await websocket.send_json({
        "type": "world.snapshot.begin",
        "world": world_snapshot["world"],
        "regionCount": len(active_regions),
        "totalRegionCount": len(world_snapshot["regions"]),
        "regionCatalog": region_catalog,
        "objectCatalog": object_catalog,
    })
    for region in active_regions:
        await websocket.send_json({
            "type": "world.region.snapshot",
            "region": region,
        })
    await websocket.send_json({
        "type": "world.snapshot.end",
        "worldId": world_snapshot["world"]["world_id"],
        "regionCount": len(active_regions),
    })

    runtime_cursors: dict[str, tuple[int, int]] = {}
    try:
        await websocket.send_json({
            "type": "world.runtime.snapshot.begin",
            "worldId": world_snapshot["world"]["world_id"],
            "regionCount": len(active_regions),
        })
        for published_region in active_regions:
            region_id = published_region["region_id"]
            projection = await run_in_threadpool(
                runtime.get_region_runtime_snapshot, region_id,
            )
            runtime_cursors[region_id] = (
                projection["state_version"], projection["event_index"],
            )
            await websocket.send_json({
                "type": "world.region.runtime.snapshot",
                "region": projection,
            })
        await websocket.send_json({
            "type": "world.runtime.snapshot.end",
            "worldId": world_snapshot["world"]["world_id"],
            "regionCount": len(runtime_cursors),
        })
    except Exception:
        await websocket.close(code=1013, reason="Mutable Region snapshot is unavailable")
        return

    next_event_poll = time.monotonic()
    next_session_check = time.monotonic() + SESSION_RECHECK_INTERVAL_SECONDS
    last_movement_admitted = 0.0
    try:
        while True:
            remaining = lifetime - (time.monotonic() - connected_at)
            if remaining <= 0:
                await websocket.close(code=1001, reason="Reconnect to refresh session")
                return
            try:
                raw = await asyncio.wait_for(
                    websocket.receive_text(), timeout=min(remaining, 0.5),
                )
            except asyncio.TimeoutError:
                raw = None

            now = time.monotonic()
            if now >= next_session_check:
                try:
                    active_identity = await run_in_threadpool(
                        verify_gateway_session, session_cookie,
                    )
                except GatewayAuthenticationError:
                    await websocket.send_json({
                        "type": "gateway.error",
                        "code": "identity_session_revoked",
                        "message": "The account session is no longer active.",
                    })
                    await websocket.close(code=4401, reason="Identity session is no longer active")
                    return
                except Exception:
                    await websocket.close(code=1013, reason="Identity service is unavailable")
                    return
                if (
                    active_identity.session_id != identity.session_id
                    or active_identity.player_id != identity.player_id
                    or active_identity.user_id != identity.user_id
                ):
                    await websocket.close(code=4401, reason="Identity session changed")
                    return
                next_session_check = now + SESSION_RECHECK_INTERVAL_SECONDS

            if now >= next_event_poll:
                try:
                    events = await run_in_threadpool(
                        runtime.get_world_events_after,
                        dict(runtime_cursors),
                        limit=512,
                    )
                    player_transfer_committed = False
                    for event in events:
                        await websocket.send_json({
                            "type": "world.region.event", "event": event,
                        })
                        runtime_cursors[event["region_id"]] = (
                            event["state_version"], event["event_index"],
                        )
                        payload = event.get("payload")
                        if (
                            event.get("event_type") == "player.actor.transferred_out"
                            and isinstance(payload, dict)
                            and payload.get("player_id") == identity.player_id
                        ):
                            player_transfer_committed = True

                    # Resolve the durable actor directory only after this player's
                    # committed transfer event; ordinary polling does not query Identity
                    # or the actor directory on every half-second tick.
                    if player_transfer_committed:
                        actor_location = await run_in_threadpool(
                            runtime.get_player_actor_location,
                            player_id=identity.player_id,
                        )
                        current_region_id = (
                            actor_location.get("region_id")
                            if isinstance(actor_location, dict) else None
                        )
                    else:
                        current_region_id = active_center_region_id
                    if current_region_id and current_region_id != active_center_region_id:
                        next_regions = _region_window(world_snapshot, current_region_id)
                        next_by_id = {item["region_id"]: item for item in next_regions}
                        current_ids = set(runtime_cursors)
                        next_ids = set(next_by_id)
                        for removed_region_id in sorted(current_ids - next_ids):
                            await websocket.send_json({
                                "type": "world.region.unload",
                                "regionId": removed_region_id,
                            })
                            runtime_cursors.pop(removed_region_id, None)
                        for added_region_id in sorted(next_ids - current_ids):
                            published_region = next_by_id[added_region_id]
                            projection = await run_in_threadpool(
                                runtime.get_region_runtime_snapshot,
                                added_region_id,
                            )
                            runtime_cursors[added_region_id] = (
                                projection["state_version"], projection["event_index"],
                            )
                            await websocket.send_json({
                                "type": "world.region.load",
                                "region": published_region,
                                "runtime": projection,
                            })
                        active_regions = next_regions
                        active_center_region_id = current_region_id
                except Exception:
                    await websocket.close(code=1013, reason="Region event stream is unavailable")
                    return
                next_event_poll = time.monotonic() + 0.5


            if raw is None:
                continue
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

            if message.get("type") == "world.command":
                payload = message.get("payload")
                command_id = message.get("commandId")
                if (
                    isinstance(message.get("protocolVersion"), bool)
                    or not isinstance(message.get("protocolVersion"), int)
                    or message.get("protocolVersion") != 1
                    or message.get("worldId") != runtime.world_id
                    or not isinstance(payload, dict)
                    or payload.get("type") != "player.move"
                    or set(payload) != {"type", "direction"}
                    or payload.get("direction") not in ("north", "south", "east", "west")
                    or not isinstance(command_id, str)
                ):
                    await websocket.send_json({
                        "type": "world.command.rejected",
                        "commandId": command_id if isinstance(command_id, str) else None,
                        "code": "invalid_player_move",
                    })
                    continue

                now = time.monotonic()
                if now - last_movement_admitted < 0.075:
                    await websocket.send_json({
                        "type": "world.command.rejected",
                        "commandId": command_id,
                        "code": "movement_rate_limited",
                    })
                    continue
                try:
                    admitted = await run_in_threadpool(
                        runtime.submit_player_move,
                        player_id=identity.player_id,
                        command_id=command_id,
                        direction=payload["direction"],
                    )
                except Exception:
                    admitted = False
                if admitted:
                    last_movement_admitted = now
                    await websocket.send_json({
                        "type": "world.command.queued",
                        "commandId": command_id,
                    })
                else:
                    await websocket.send_json({
                        "type": "world.command.rejected",
                        "commandId": command_id,
                        "code": "player_move_not_admitted",
                    })
                continue

            # No other gameplay command is enabled. Client actor/source IDs are
            # never accepted as authority.
            await websocket.send_json({
                "type": "gateway.error",
                "code": "gameplay_commands_not_ready",
                "message": "This gameplay command is not enabled.",
            })
            continue
    except WebSocketDisconnect:
        return

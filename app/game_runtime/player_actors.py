"""Region-owned player actor state, Headquarters spawn, and cardinal movement.

ROLE: persist one actor collection per Region and validate player movement.
FLOW: trusted ingress resolves identity -> local Scheduler handles in-Region movement
      or the host freezes both local Region Schedulers for one dual-fence DB transfer.
LEVELS: L1 player lifecycle; L2 Region actor ownership; L3 PlayerActorModule.
STATUS: PARTIAL — module v3 installs game.actors in every Region; Headquarters spawn
      uses all verified passable footprint cells; local Region-boundary movement has
      source implementation through the atomic DB transfer.
NEXT: authenticated remote Region-owner routing and live repair after a failed local publication; process restart reloads committed Region snapshots.
LIMITS: remote-owner transfers remain unavailable; the SQL migrations are source-only.
      Clients submit direction only, never actor identity or destination coordinates.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from .contracts import DomainEvent
from .region_modules import RegionModuleDefinition
from .scheduler import EFFECT_POLICY_OUTBOX_ONLY


@dataclass(frozen=True, slots=True)
class PlayerSpawnSlot:
    world_id: str
    region_id: str
    region_x: int
    region_y: int
    x: int
    y: int
    building_id: str
    group_id: str
    spawn_index: int


class PlayerActorModule:
    module_id = "gameplay.player_actors"
    version = "3"
    requires: tuple[str, ...] = ()
    provides: tuple[str, ...] = ()

    def __init__(
        self, region_id: str, spawn_slots: tuple[PlayerSpawnSlot, ...],
        walkable_cells: frozenset[tuple[int, int]],
    ) -> None:
        self.region_id = region_id
        # Preserve the published resolver's order: preferred slot first, then
        # deterministic fallback slots.
        self.spawn_slots = tuple(spawn_slots)
        self.walkable_cells = frozenset(walkable_cells)
        if any(
            not isinstance(cell, tuple) or len(cell) != 2
            or any(isinstance(value, bool) or not isinstance(value, int) for value in cell)
            for cell in self.walkable_cells
        ):
            raise ValueError("walkable_cells must contain integer world-tile coordinates")
        if any(slot.region_id != region_id for slot in self.spawn_slots):
            raise ValueError("player actor module received a spawn slot for another Region")
        if any(slot.building_id != "headquarters" or slot.group_id != "starting_base"
               for slot in self.spawn_slots):
            raise ValueError("initial player spawn slots must belong to starting Headquarters")

    def register(self, context: Any) -> None:
        # Every Region owns an actor collection so a committed transfer can
        # insert the actor in its destination without creating runtime schema.
        self._events = context.events
        owner = self.module_id
        context.register_resource("game.actors", [], owner_system_id=owner)
        # Spawn remains Headquarters-only; movement/transfer state is Region-local.
        if self.spawn_slots:
            context.register_command_handler(
                "player.spawn",
                self._spawn,
                owner_system_id=owner,
                write_resources=("game.actors",),
                cost=lambda _command: 1,
                effect_policy=EFFECT_POLICY_OUTBOX_ONLY,
            )
        context.register_command_handler(
            "player.move",
            self._move,
            owner_system_id=owner,
            write_resources=("game.actors",),
            cost=lambda _command: 1,
            effect_policy=EFFECT_POLICY_OUTBOX_ONLY,
        )

    def _move(self, command: Any, command_context: Any) -> Mapping[str, Any]:
        """Move an authenticated actor by exactly one cardinal tile."""
        player_id = command.payload.get("player_id")
        direction = command.payload.get("direction")
        try:
            canonical_player_id = str(UUID(str(player_id)))
            canonical_actor_id = str(UUID(command.actor_id))
        except (ValueError, TypeError, AttributeError) as exc:
            raise ValueError("player.move requires server-issued UUID identities") from exc
        if canonical_player_id != player_id or canonical_actor_id != command.actor_id:
            raise ValueError("player.move identities must use canonical UUID strings")
        offsets = {
            "north": (0, -1), "south": (0, 1),
            "west": (-1, 0), "east": (1, 0),
        }
        if direction not in offsets:
            raise ValueError("player.move direction must be cardinal")
        access = command_context.resources["game.actors"]
        actors = access.read()
        if not isinstance(actors, list):
            raise RuntimeError("persisted game.actors resource is malformed")
        actor_index = next((
            index for index, item in enumerate(actors)
            if isinstance(item, dict) and item.get("actor_id") == canonical_actor_id
        ), None)
        if actor_index is None:
            raise RuntimeError("PLAYER_ACTOR_NOT_FOUND")
        current = actors[actor_index]
        if current.get("player_id") != canonical_player_id or current.get("region_id") != self.region_id:
            raise RuntimeError("PLAYER_ACTOR_OWNERSHIP_MISMATCH")
        position = current.get("position")
        if not isinstance(position, dict):
            raise RuntimeError("persisted player actor position is malformed")
        x, y = position.get("x"), position.get("y")
        if any(isinstance(value, bool) or not isinstance(value, int) for value in (x, y)):
            raise RuntimeError("persisted player actor position is malformed")
        dx, dy = offsets[direction]
        destination = (x + dx, y + dy)
        if destination not in self.walkable_cells:
            return {"moved": False, "reason": "blocked"}
        if any(
            index != actor_index and isinstance(item, dict)
            and item.get("region_id") == self.region_id
            and item.get("position") == {"x": destination[0], "y": destination[1]}
            for index, item in enumerate(actors)
        ):
            return {"moved": False, "reason": "occupied"}
        moved_actor = {
            **current,
            "position": {"x": destination[0], "y": destination[1]},
        }
        replacement = list(actors)
        replacement[actor_index] = moved_actor
        access.update(lambda _current: replacement)
        self._events.publish(DomainEvent(
            event_type="player.actor.moved",
            aggregate_id=canonical_actor_id,
            payload={
                "actor_id": canonical_actor_id,
                "player_id": canonical_player_id,
                "region_id": self.region_id,
                "position": moved_actor["position"],
                "direction": direction,
            },
        ))
        return {"moved": True, "actor": moved_actor}

    def _spawn(self, command: Any, command_context: Any) -> Mapping[str, Any]:
        player_id = command.payload.get("player_id")
        try:
            canonical_player_id = str(UUID(str(player_id)))
            canonical_actor_id = str(UUID(command.actor_id))
        except (ValueError, TypeError, AttributeError) as exc:
            raise ValueError("player.spawn requires server-issued UUID identities") from exc
        if canonical_player_id != player_id or canonical_actor_id != command.actor_id:
            raise ValueError("player.spawn identities must use canonical UUID strings")
        if not self.spawn_slots:
            raise RuntimeError("this Region does not contain the published Headquarters")

        access = command_context.resources["game.actors"]
        actors = access.read()
        if not isinstance(actors, list):
            raise RuntimeError("persisted game.actors resource is malformed")
        existing = next(
            (item for item in actors if isinstance(item, dict)
             and item.get("player_id") == canonical_player_id),
            None,
        )
        if existing is not None:
            if existing.get("actor_id") != canonical_actor_id:
                raise RuntimeError("player already owns a different actor in this Region")
            return {"actor": existing, "created": False}

        occupied: set[tuple[int, int]] = set()
        for actor in actors:
            if not isinstance(actor, dict):
                raise RuntimeError("persisted game.actors contains a malformed actor")
            position = actor.get("position")
            if not isinstance(position, dict):
                raise RuntimeError("persisted player actor has no position")
            x, y = position.get("x"), position.get("y")
            if (isinstance(x, bool) or not isinstance(x, int)
                    or isinstance(y, bool) or not isinstance(y, int)):
                raise RuntimeError("persisted player actor position is malformed")
            occupied.add((x, y))

        slot = next(
            (candidate for candidate in self.spawn_slots
             if (candidate.x, candidate.y) not in occupied),
            None,
        )
        if slot is None:
            raise RuntimeError("HEADQUARTERS_SPAWN_CAPACITY_REACHED")

        actor = {
            "actor_id": canonical_actor_id,
            "player_id": canonical_player_id,
            "kind": "player",
            "region_id": self.region_id,
            "position": {"x": slot.x, "y": slot.y},
            "spawn": {
                "building_id": slot.building_id,
                "group_id": slot.group_id,
                "spawn_index": slot.spawn_index,
            },
        }

        def append_actor(current: Any) -> list[dict[str, Any]]:
            if not isinstance(current, list):
                raise RuntimeError("persisted game.actors resource is malformed")
            if any(not isinstance(item, dict) for item in current):
                raise RuntimeError("persisted game.actors contains a malformed actor")
            if any(item.get("player_id") == canonical_player_id for item in current):
                raise RuntimeError("player actor changed while its spawn command was executing")
            if any(
                item.get("position") == actor["position"]
                for item in current
            ):
                raise RuntimeError("Headquarters spawn slot became occupied")
            return [*current, actor]

        access.update(append_actor)
        context_event = DomainEvent(
            event_type="player.actor.spawned",
            aggregate_id=canonical_actor_id,
            payload={
                "actor_id": canonical_actor_id,
                "player_id": canonical_player_id,
                "region_id": self.region_id,
                "position": actor["position"],
                "spawn": actor["spawn"],
            },
        )
        # The scheduler stages this event in the same authoritative transaction
        # as the actor resource and command receipt.
        self._events.publish(context_event)
        return {"actor": actor, "created": True}


def player_actor_module_definition(
    spawn_slots: tuple[PlayerSpawnSlot, ...],
    walkable_cells_by_region: Mapping[str, frozenset[tuple[int, int]]],
) -> RegionModuleDefinition:
    """Build a fresh actor module for every Region in the published World."""
    if not isinstance(spawn_slots, tuple) or any(
        not isinstance(slot, PlayerSpawnSlot) for slot in spawn_slots
    ):
        raise TypeError("spawn_slots must be a tuple of PlayerSpawnSlot values")
    if not isinstance(walkable_cells_by_region, Mapping):
        raise TypeError("walkable_cells_by_region must be a Region mapping")

    def factory(region_id: str) -> PlayerActorModule:
        return PlayerActorModule(
            region_id,
            tuple(slot for slot in spawn_slots if slot.region_id == region_id),
            walkable_cells_by_region.get(region_id, frozenset()),
        )

    return RegionModuleDefinition(
        module_id=PlayerActorModule.module_id,
        version=PlayerActorModule.version,
        requires=PlayerActorModule.requires,
        provides=PlayerActorModule.provides,
        factory=factory,
    )

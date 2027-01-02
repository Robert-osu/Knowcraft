"""Region-owned player actor state and Headquarters spawn command.

ROLE: create the first durable player actor inside its authoritative Region.
FLOW: authenticated server ingress assigns player_id/actor_id -> player.spawn enters
      the Region Scheduler -> choose a free verified Headquarters slot -> stage actor
      state and player.actor.spawned event -> PostgreSQL commits state/receipt/outbox.
LEVELS: L1 player lifecycle; L2 Region actor ownership; L3 PlayerActorModule.
STATUS: PARTIAL — durable Region resource, idempotent actor insertion, and bounded
        Headquarters spawn slots are implemented as a Region module.
NEXT: add world-wide actor lookup/index and movement/Region-transfer lifecycle before
      allowing actors to leave their initial Region.
LIMITS: clients must never submit player.spawn directly or choose actor_id/coordinates.
      The trusted host must construct this command from the authenticated player_id.
      The two configured Headquarters slots are a finite initial spawn capacity.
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
    version = "1"
    requires: tuple[str, ...] = ()
    provides: tuple[str, ...] = ()

    def __init__(self, region_id: str, spawn_slots: tuple[PlayerSpawnSlot, ...]) -> None:
        self.region_id = region_id
        # Preserve the published resolver's order: preferred slot first, then
        # deterministic fallback slots.
        self.spawn_slots = tuple(spawn_slots)
        if any(slot.region_id != region_id for slot in self.spawn_slots):
            raise ValueError("player actor module received a spawn slot for another Region")
        if any(slot.building_id != "headquarters" or slot.group_id != "starting_base"
               for slot in self.spawn_slots):
            raise ValueError("initial player spawn slots must belong to starting Headquarters")

    def register(self, context: Any) -> None:
        # Only the Region containing the published Headquarters owns player actors.
        if not self.spawn_slots:
            return
        self._events = context.events
        owner = self.module_id
        context.register_resource("game.actors", [], owner_system_id=owner)
        context.register_command_handler(
            "player.spawn",
            self._spawn,
            owner_system_id=owner,
            write_resources=("game.actors",),
            cost=lambda _command: 1,
            effect_policy=EFFECT_POLICY_OUTBOX_ONLY,
        )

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
) -> RegionModuleDefinition:
    """Build a fresh actor module for every Region in the published World."""
    if not isinstance(spawn_slots, tuple) or any(
        not isinstance(slot, PlayerSpawnSlot) for slot in spawn_slots
    ):
        raise TypeError("spawn_slots must be a tuple of PlayerSpawnSlot values")

    def factory(region_id: str) -> PlayerActorModule:
        return PlayerActorModule(
            region_id,
            tuple(slot for slot in spawn_slots if slot.region_id == region_id),
        )

    return RegionModuleDefinition(
        module_id=PlayerActorModule.module_id,
        version=PlayerActorModule.version,
        requires=PlayerActorModule.requires,
        provides=PlayerActorModule.provides,
        factory=factory,
    )

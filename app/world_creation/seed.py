"""Versioned deterministic seed derivation and stage-local random streams.

ROLE: derive reproducible module-local randomness from immutable World/Region inputs.
FLOW: world seed + Region coordinate + module identity/version -> SHA-256 seed ->
counter-based random stream.
LEVELS: L1 = deterministic generation; L2 = seed isolation; L3 = derive_seed and
DeterministicRandom.
STATUS: IMPLEMENTED IN SOURCE — sha256-v1 derivation and a stateless counter primitive exist.
NEXT: freeze cross-language seed vectors when the first generator adapter is ported.
LIMITS: output compatibility is guaranteed only for this declared algorithm version;
this module does not use or control process-global random state.
"""

from __future__ import annotations

import hashlib
import json


def derive_seed(
    world_seed: int,
    *,
    region_x: int,
    region_y: int,
    module_id: str,
    module_version: str,
    derivation_version: str = "sha256-v1",
) -> int:
    """Derive an unsigned 64-bit seed without process-global RNG state."""
    if isinstance(world_seed, bool) or not isinstance(world_seed, int) or not 0 <= world_seed < 2**64:
        raise ValueError("world_seed must be an unsigned 64-bit integer")
    for name, value in (
        ("region_x", region_x), ("region_y", region_y),
    ):
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValueError(f"{name} must be an integer")
    for name, value in (
        ("module_id", module_id), ("module_version", module_version),
        ("derivation_version", derivation_version),
    ):
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"{name} is required")
    if derivation_version != "sha256-v1":
        raise ValueError(f"unsupported seed derivation version: {derivation_version}")
    payload = json.dumps(
        [derivation_version, world_seed, region_x, region_y, module_id, module_version],
        ensure_ascii=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return int.from_bytes(hashlib.sha256(payload).digest()[:8], "big", signed=False)


class DeterministicRandom:
    """Counter-based stream: output depends only on seed and draw index."""

    __slots__ = ("_seed", "_counter")

    def __init__(self, seed: int) -> None:
        if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed < 2**64:
            raise ValueError("seed must be an unsigned 64-bit integer")
        self._seed = seed
        self._counter = 0

    def next_u64(self) -> int:
        payload = self._seed.to_bytes(8, "big") + self._counter.to_bytes(8, "big")
        self._counter += 1
        return int.from_bytes(hashlib.sha256(payload).digest()[:8], "big", signed=False)

    def randbelow(self, upper_bound: int) -> int:
        if isinstance(upper_bound, bool) or not isinstance(upper_bound, int) or upper_bound < 1:
            raise ValueError("upper_bound must be a positive integer")
        limit = (1 << 64) - ((1 << 64) % upper_bound)
        while True:
            value = self.next_u64()
            if value < limit:
                return value % upper_bound

    def random_fraction(self) -> float:
        """Return a reproducible value in [0, 1) with 53 bits of precision."""
        return (self.next_u64() >> 11) / float(1 << 53)

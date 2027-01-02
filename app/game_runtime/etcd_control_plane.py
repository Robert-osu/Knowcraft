"""etcd v3 adapter for the Raft-backed Region ownership Control Plane.

ROLE: provide linearizable distributed ownership grants, leases, and monotonic epochs.
FLOW: use etcd transactions to acquire/renew/release Region grants -> attach lease to
grant keys -> retain persistent epoch counters across lease expiry -> return grants
to the Region ownership protocol.
LEVELS: L1 = distributed Coordinator/Owner authority architecture; L2 = consensus
Control Plane adapter; L3 = EtcdV3ControlPlaneClient and its protocol errors.
STATUS: IMPLEMENTED — etcd v3 transaction and lease adapter is present.
NEXT: complete authenticated Coordinator capability exchange and production key/
cluster configuration before enabling remote ownership.
LIMITS: this is an adapter, not a Raft implementation; deploy a real etcd cluster.
A valid etcd grant alone does not authorize gameplay writes: PostgreSQL independently
enforces the installed fence and lease expiry at commit time.
"""
from __future__ import annotations

import base64
import hashlib
import json
import secrets
import ssl
import time
import uuid
from datetime import datetime, timezone
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

from .ownership_protocol import RegionOwnershipGrant
from .postgres_authoritative_commit import (
    ControlPlaneCommitCapability,
    OwnerCommitCapability,
)


class EtcdControlPlaneError(RuntimeError):
    """The consensus Control Plane could not safely complete an operation."""


class RegionAlreadyOwned(EtcdControlPlaneError):
    """A live grant already occupies this Region ownership slot."""


def _b64(value: bytes) -> str:
    return base64.b64encode(value).decode("ascii")


def _unb64(value: str) -> bytes:
    return base64.b64decode(value.encode("ascii"), validate=True)


def _proof_hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


class EtcdV3ControlPlaneClient:
    """Consensus-backed Region grants using etcd v3's linearizable KV and leases.

    Configure an etcd v3 gateway endpoint, this process's server_id, a lease
    TTL, and a request timeout shorter than one third of that TTL. Until an
    authenticated Coordinator capability exchange exists, this client only
    supports a Coordinator colocated with its Owner. Use per-server credentials,
    TLS, and etcd authentication in production. The cluster must have quorum;
    this client never falls back to local or PostgreSQL coordination.
    """

    def __init__(
        self,
        endpoint: str,
        *,
        server_id: str,
        key_prefix: str = "/knowcraft/control-plane/v1",
        lease_ttl_seconds: int = 15,
        request_timeout_seconds: float = 2.0,
        lease_safety_margin_seconds: float = 3.0,
        bearer_token: str | None = None,
        ca_file: str | None = None,
    ) -> None:
        if not isinstance(endpoint, str) or not endpoint.startswith(("http://", "https://")):
            raise ValueError("endpoint must be an http(s) etcd gateway URL")
        if not isinstance(server_id, str) or not server_id.strip():
            raise ValueError("server_id is required and binds this client to its Owner identity")
        if not isinstance(key_prefix, str) or not key_prefix.startswith("/"):
            raise ValueError("key_prefix must be an absolute etcd key prefix")
        if (
            isinstance(lease_ttl_seconds, bool)
            or not isinstance(lease_ttl_seconds, int)
            or lease_ttl_seconds < 6
        ):
            raise ValueError("lease_ttl_seconds must be an integer >= 6")
        if (
            not isinstance(request_timeout_seconds, (int, float))
            or isinstance(request_timeout_seconds, bool)
            or request_timeout_seconds <= 0
            or request_timeout_seconds >= lease_ttl_seconds / 3
        ):
            raise ValueError("request timeout must be positive and shorter than one third of the lease")
        if (
            not isinstance(lease_safety_margin_seconds, (int, float))
            or isinstance(lease_safety_margin_seconds, bool)
            or lease_safety_margin_seconds <= request_timeout_seconds
            or lease_safety_margin_seconds >= lease_ttl_seconds / 2
        ):
            raise ValueError("lease safety margin must exceed request timeout and remain below half the lease")
        self.endpoint = endpoint.rstrip("/")
        self.server_id = server_id
        self.key_prefix = key_prefix.rstrip("/")
        self.lease_ttl_seconds = lease_ttl_seconds
        self.request_timeout_seconds = float(request_timeout_seconds)
        self.lease_safety_margin_seconds = float(lease_safety_margin_seconds)
        self.bearer_token = bearer_token
        self._ssl_context = ssl.create_default_context(cafile=ca_file) if endpoint.startswith("https://") else None

    def _key(self, world_id: str, ownership_unit_id: str, suffix: str) -> bytes:
        world = quote(world_id, safe="")
        unit = quote(ownership_unit_id, safe="")
        return f"{self.key_prefix}/worlds/{world}/regions/{unit}/{suffix}".encode("utf-8")

    def _request(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if self.bearer_token:
            headers["Authorization"] = f"Bearer {self.bearer_token}"
        request = Request(f"{self.endpoint}{path}", data=body, headers=headers, method="POST")
        try:
            with urlopen(
                request,
                timeout=self.request_timeout_seconds,
                context=self._ssl_context,
            ) as response:
                raw = response.read()
        except (HTTPError, URLError, TimeoutError, OSError) as exc:
            detail = ""
            if isinstance(exc, HTTPError):
                try:
                    detail = exc.read().decode("utf-8", errors="replace")[:500]
                except Exception:
                    detail = ""
            raise EtcdControlPlaneError(
                f"etcd request {path} failed: {type(exc).__name__}: {detail or exc}"
            ) from exc
        try:
            value = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            # The lease keepalive endpoint may be streamed by some gateways.
            decoder = json.JSONDecoder()
            try:
                value, _ = decoder.raw_decode(raw.decode("utf-8").lstrip())
            except Exception:
                raise EtcdControlPlaneError(f"etcd returned invalid JSON for {path}") from exc
        if not isinstance(value, dict):
            raise EtcdControlPlaneError(f"etcd returned a non-object response for {path}")
        return value

    def _range(self, key: bytes) -> dict[str, Any] | None:
        result = self._request("/v3/kv/range", {"key": _b64(key)})
        kvs = result.get("kvs") or []
        if not isinstance(kvs, list):
            raise EtcdControlPlaneError("etcd range response has invalid kvs")
        if not kvs:
            return None
        if len(kvs) != 1 or not isinstance(kvs[0], dict):
            raise EtcdControlPlaneError("etcd returned an unexpected number of exact-key records")
        return kvs[0]

    @staticmethod
    def _decode_record(kv: dict[str, Any]) -> dict[str, Any]:
        try:
            value = json.loads(_unb64(kv["value"]).decode("utf-8"))
        except (KeyError, ValueError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise EtcdControlPlaneError("etcd ownership record is corrupt") from exc
        if not isinstance(value, dict):
            raise EtcdControlPlaneError("etcd ownership record must be a JSON object")
        return value

    def _grant_matches(
        self,
        grant: RegionOwnershipGrant,
        record: dict[str, Any],
        kv: dict[str, Any] | None = None,
    ) -> bool:
        if kv is not None and str(kv.get("mod_revision")) != str(grant.control_plane_revision):
            return False
        return bool(
            record.get("grant_id") == grant.grant_id
            and record.get("ownership_transition_id") == grant.ownership_transition_id
            and record.get("owner_server_id") == grant.owner_server_id
            and record.get("owner_epoch") == grant.owner.ownership_epoch
            and record.get("coordinator_id") == grant.coordinator.coordinator_id
            and record.get("coordinator_epoch") == grant.coordinator.coordinator_epoch
            and record.get("owner_proof_hash") == _proof_hash(grant.owner.proof)
            and record.get("coordinator_proof_hash") == _proof_hash(grant.coordinator.proof)
            and str(record.get("lease_id")) == grant.lease_id
        )

    def _lease_expiry(self, request_started: float, ttl: int) -> datetime:
        # Conservative local deadline: subtract network/clock-skew safety margin.
        remaining = ttl - self.lease_safety_margin_seconds
        if remaining <= 0:
            raise EtcdControlPlaneError("etcd lease TTL is shorter than the configured safety margin")
        return datetime.fromtimestamp(request_started + remaining, tz=timezone.utc)

    def _lease_grant(self) -> tuple[str, int, float]:
        started = time.time()
        response = self._request("/v3/lease/grant", {"TTL": str(self.lease_ttl_seconds)})
        try:
            lease_id = str(response["ID"])
            ttl = int(response["TTL"])
        except (KeyError, TypeError, ValueError) as exc:
            raise EtcdControlPlaneError("etcd lease grant response is incomplete") from exc
        if not lease_id or ttl <= 0:
            raise EtcdControlPlaneError("etcd did not grant a live lease")
        return lease_id, ttl, started

    def _lease_revoke(self, lease_id: str) -> None:
        self._request("/v3/lease/revoke", {"ID": lease_id})

    def acquire_region(
        self, world_id: str, ownership_unit_id: str, *, owner_server_id: str,
        coordinator_server_id: str | None = None,
    ) -> RegionOwnershipGrant:
        coordinator_id = owner_server_id if coordinator_server_id is None else coordinator_server_id
        if owner_server_id != self.server_id:
            raise EtcdControlPlaneError("caller cannot acquire a grant for a different Owner server identity")
        if coordinator_id != self.server_id:
            raise EtcdControlPlaneError(
                "remote Coordinator is disabled until an authenticated Coordinator "
                "capability exchange is implemented"
            )
        for name, value in (
            ("world_id", world_id),
            ("ownership_unit_id", ownership_unit_id),
            ("owner_server_id", owner_server_id),
            ("coordinator_server_id", coordinator_id),
        ):
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"{name} is required")
        grant_key = self._key(world_id, ownership_unit_id, "grant")
        epoch_key = self._key(world_id, ownership_unit_id, "epochs")
        lease_id, ttl, lease_started = self._lease_grant()
        grant_id = str(uuid.uuid4())
        ownership_transition_id = str(uuid.uuid4())
        owner_proof = secrets.token_urlsafe(48)
        coordinator_proof = secrets.token_urlsafe(48)
        # The first implementation colocates the Coordinator identity with the
        # Region Owner, while retaining independent capability and epoch fields.
        try:
            for _ in range(16):
                current = self._range(grant_key)
                if current is not None:
                    current_record = self._decode_record(current)
                    raise RegionAlreadyOwned(
                        f"Region {world_id}/{ownership_unit_id} is already granted "
                        f"to {current_record.get('owner_server_id', 'an unknown server')}"
                    )
                epoch_kv = self._range(epoch_key)
                if epoch_kv is None:
                    previous_owner_epoch = 0
                    previous_coordinator_epoch = 0
                    epoch_compare = {
                        "key": _b64(epoch_key), "target": "CREATE",
                        "create_revision": "0", "result": "EQUAL",
                    }
                else:
                    epoch_record = self._decode_record(epoch_kv)
                    try:
                        previous_owner_epoch = int(epoch_record["ownership_epoch"])
                        previous_coordinator_epoch = int(epoch_record["coordinator_epoch"])
                        epoch_revision = int(epoch_kv["mod_revision"])
                    except (KeyError, TypeError, ValueError) as exc:
                        raise EtcdControlPlaneError("etcd epoch record is corrupt") from exc
                    epoch_compare = {
                        "key": _b64(epoch_key), "target": "MOD",
                        "mod_revision": str(epoch_revision), "result": "EQUAL",
                    }
                owner_epoch = previous_owner_epoch + 1
                coordinator_epoch = previous_coordinator_epoch + 1
                record = {
                    "grant_id": grant_id,
                    "ownership_transition_id": ownership_transition_id,
                    "owner_server_id": owner_server_id,
                    "owner_epoch": owner_epoch,
                    "coordinator_id": coordinator_id,
                    "coordinator_epoch": coordinator_epoch,
                    "owner_proof_hash": _proof_hash(owner_proof),
                    "coordinator_proof_hash": _proof_hash(coordinator_proof),
                    "lease_id": lease_id,
                }
                txn = self._request("/v3/kv/txn", {
                    "compare": [
                        epoch_compare,
                        {
                            "key": _b64(grant_key), "target": "CREATE",
                            "create_revision": "0", "result": "EQUAL",
                        },
                    ],
                    "success": [
                        {"request_put": {
                            "key": _b64(epoch_key),
                            "value": _b64(json.dumps({
                                "ownership_epoch": owner_epoch,
                                "coordinator_epoch": coordinator_epoch,
                            }, separators=(",", ":")).encode("utf-8")),
                        }},
                        {"request_put": {
                            "key": _b64(grant_key),
                            "value": _b64(json.dumps(record, separators=(",", ":")).encode("utf-8")),
                            "lease": lease_id,
                        }},
                    ],
                    "failure": [],
                })
                if txn.get("succeeded") is True:
                    try:
                        revision = int(txn["header"]["revision"])
                    except (KeyError, TypeError, ValueError) as exc:
                        raise EtcdControlPlaneError("etcd transaction omitted its commit revision") from exc
                    expiry = self._lease_expiry(lease_started, ttl)
                    return RegionOwnershipGrant(
                        world_id=world_id,
                        ownership_unit_id=ownership_unit_id,
                        owner_server_id=owner_server_id,
                        grant_id=grant_id,
                        lease_id=lease_id,
                        control_plane_revision=revision,
                        owner=OwnerCommitCapability(
                            owner_id=owner_server_id,
                            ownership_epoch=owner_epoch,
                            proof=owner_proof,
                        ),
                        coordinator=ControlPlaneCommitCapability(
                            coordinator_id=coordinator_id,
                            coordinator_epoch=coordinator_epoch,
                            proof=coordinator_proof,
                            grant_id=grant_id,
                            control_plane_revision=revision,
                            lease_expires_at=expiry,
                        ),
                        lease_expires_at=expiry,
                        ownership_transition_id=ownership_transition_id,
                        expected_previous_ownership_epoch=owner_epoch - 1,
                    )
            raise EtcdControlPlaneError("could not acquire Region after repeated epoch CAS conflicts")
        except Exception:
            try:
                self._lease_revoke(lease_id)
            except Exception:
                pass
            raise

    def renew_region(self, grant: RegionOwnershipGrant) -> RegionOwnershipGrant:
        grant_key = self._key(grant.world_id, grant.ownership_unit_id, "grant")
        current = self._range(grant_key)
        if current is None:
            raise EtcdControlPlaneError("Region grant no longer exists in etcd")
        record = self._decode_record(current)
        if not self._grant_matches(grant, record, current):
            raise EtcdControlPlaneError("Region grant was superseded in etcd")

        new_lease_id, ttl, lease_started = self._lease_grant()
        old_lease_id = grant.lease_id
        renewed_record = dict(record)
        renewed_record["lease_id"] = new_lease_id
        try:
            # Replace the lease on the same grant with one compare-and-swap.
            # The grant identity/proofs/epochs remain stable; the etcd key
            # revision advances and the old lease can no longer delete this key.
            txn = self._request("/v3/kv/txn", {
                "compare": [
                    {
                        "key": _b64(grant_key), "target": "VALUE", "result": "EQUAL",
                        "value": _b64(_unb64(current["value"])),
                    },
                    {
                        "key": _b64(grant_key), "target": "MOD", "result": "EQUAL",
                        "mod_revision": str(grant.control_plane_revision),
                    },
                ],
                "success": [{
                    "request_put": {
                        "key": _b64(grant_key),
                        "value": _b64(json.dumps(renewed_record, separators=(",", ":")).encode("utf-8")),
                        "lease": new_lease_id,
                    }
                }],
                "failure": [],
            })
            if txn.get("succeeded") is not True:
                raise EtcdControlPlaneError("Region grant changed before its lease could be renewed")
            try:
                revision = int(txn["header"]["revision"])
            except (KeyError, TypeError, ValueError) as exc:
                raise EtcdControlPlaneError("etcd renewal transaction omitted its commit revision") from exc
            expiry = self._lease_expiry(lease_started, ttl)
        except Exception:
            try:
                self._lease_revoke(new_lease_id)
            except Exception:
                pass
            raise

        # The key now belongs to the new lease. Failure to clean up the old
        # lease is harmless: it no longer owns a key and expires on its own.
        try:
            self._lease_revoke(old_lease_id)
        except Exception:
            pass
        return RegionOwnershipGrant(
            world_id=grant.world_id,
            ownership_unit_id=grant.ownership_unit_id,
            owner_server_id=grant.owner_server_id,
            grant_id=grant.grant_id,
            lease_id=new_lease_id,
            control_plane_revision=revision,
            owner=grant.owner,
            coordinator=ControlPlaneCommitCapability(
                coordinator_id=grant.coordinator.coordinator_id,
                coordinator_epoch=grant.coordinator.coordinator_epoch,
                proof=grant.coordinator.proof,
                grant_id=grant.grant_id,
                control_plane_revision=revision,
                lease_expires_at=expiry,
            ),
            lease_expires_at=expiry,
            ownership_transition_id=grant.ownership_transition_id,
            expected_previous_ownership_epoch=grant.expected_previous_ownership_epoch,
        )

    def release_region(self, grant: RegionOwnershipGrant) -> None:
        grant_key = self._key(grant.world_id, grant.ownership_unit_id, "grant")
        current = self._range(grant_key)
        if current is None:
            return
        record = self._decode_record(current)
        if not self._grant_matches(grant, record):
            return
        lease_id = grant.lease_id
        if not lease_id:
            raise EtcdControlPlaneError("Region grant has no lease to release")
        txn = self._request("/v3/kv/txn", {
            "compare": [
                {
                    "key": _b64(grant_key), "target": "VALUE", "result": "EQUAL",
                    "value": _b64(_unb64(current["value"])),
                },
                {
                    "key": _b64(grant_key), "target": "MOD", "result": "EQUAL",
                    "mod_revision": str(grant.control_plane_revision),
                },
            ],
            "success": [{"request_delete_range": {"key": _b64(grant_key)}}],
            "failure": [],
        })
        if txn.get("succeeded") is True:
            # The key is already atomically unavailable to new Owners. Revoking
            # the lease now only cleans up its remaining etcd lease state.
            self._lease_revoke(lease_id)

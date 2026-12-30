"""PostgreSQL-backed command receipt lifecycle storage.

This adapter persists ingress/execution lifecycle states. It deliberately refuses
to mark a command COMPLETED: that transition belongs only inside the future trusted
authoritative commit transaction that also writes Region state, domain events,
outbox records, and validates the database ownership fence.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timezone
import math
from typing import Any

from sqlalchemy import update
from sqlalchemy.dialects.postgresql import insert

from .contracts import COMMAND_STATUS_TRANSITIONS, CommandStatus
from .gameplay_database import gameplay_session
from .gameplay_models import CommandReceiptRecord
from .gameplay_persistence import CommandReceipt, CommandReceiptRepository


def _plain_json(value: Any) -> Any:
    """Detach immutable command results into JSON-compatible containers."""
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("receipt result numbers must be finite")
        return value
    if isinstance(value, Mapping):
        if not all(isinstance(key, str) for key in value):
            raise TypeError("receipt result object keys must be strings")
        return {key: _plain_json(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_plain_json(item) for item in value]
    raise TypeError(f"receipt result contains unsupported type {type(value).__name__}")


def _utc_datetime(value: datetime | None) -> datetime:
    if value is None:
        return datetime.now(timezone.utc)
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _to_receipt(record: CommandReceiptRecord) -> CommandReceipt:
    return CommandReceipt(
        world_id=record.world_id,
        source_id=record.source_id,
        command_id=record.command_id,
        actor_id=record.actor_id,
        command_type=record.command_type,
        payload_version=record.payload_version,
        payload_digest=record.payload_digest,
        semantic_fingerprint=record.semantic_fingerprint,
        status=CommandStatus(record.status),
        result=record.result,
        error_code=record.error_code,
        created_at=record.created_at,
        completed_at=record.completed_at,
    )


class PostgresCommandReceiptRepository(CommandReceiptRepository):
    """Persist command identity and non-completed lifecycle transitions in PostgreSQL."""

    _IDENTITY_COLUMNS = (
        CommandReceiptRecord.world_id,
        CommandReceiptRecord.source_id,
        CommandReceiptRecord.command_id,
    )

    def get(
        self, world_id: str, source_id: str, command_id: str
    ) -> CommandReceipt | None:
        with gameplay_session() as session:
            record = session.get(
                CommandReceiptRecord, (world_id, source_id, command_id)
            )
            return None if record is None else _to_receipt(record)

    def claim(self, receipt: CommandReceipt) -> tuple[bool, CommandReceipt]:
        if receipt.status is not CommandStatus.RECEIVED:
            raise ValueError("a new command receipt must start in RECEIVED")
        values = {
            "world_id": receipt.world_id,
            "source_id": receipt.source_id,
            "command_id": receipt.command_id,
            "actor_id": receipt.actor_id,
            "command_type": receipt.command_type,
            "payload_version": receipt.payload_version,
            "payload_digest": receipt.payload_digest,
            "semantic_fingerprint": receipt.semantic_fingerprint,
            "status": CommandStatus.RECEIVED.value,
            "result": None if receipt.result is None else _plain_json(receipt.result),
            "error_code": receipt.error_code,
            "created_at": _utc_datetime(receipt.created_at),
            "completed_at": None,
        }
        with gameplay_session() as session:
            inserted_id = session.execute(
                insert(CommandReceiptRecord)
                .values(**values)
                .on_conflict_do_nothing(index_elements=self._IDENTITY_COLUMNS)
                .returning(CommandReceiptRecord.command_id)
            ).scalar_one_or_none()
            stored = session.get(
                CommandReceiptRecord,
                (receipt.world_id, receipt.source_id, receipt.command_id),
            )
            if stored is None:
                raise RuntimeError("receipt insert completed without a readable stored row")
            return inserted_id is not None, _to_receipt(stored)

    def transition(
        self, receipt: CommandReceipt, *, expected_status: CommandStatus
    ) -> bool:
        target_status = receipt.status
        if target_status not in COMMAND_STATUS_TRANSITIONS.get(expected_status, frozenset()):
            raise ValueError(
                f"invalid command receipt transition: {expected_status.value} -> "
                f"{target_status.value}"
            )
        if target_status is CommandStatus.COMPLETED:
            raise RuntimeError(
                "COMPLETED must be written by the atomic authoritative commit boundary"
            )
        values: dict[str, Any] = {
            "status": target_status.value,
            "result": None if receipt.result is None else _plain_json(receipt.result),
            "error_code": receipt.error_code,
        }
        if target_status in (CommandStatus.REJECTED, CommandStatus.FAILED):
            values["completed_at"] = datetime.now(timezone.utc)
        with gameplay_session() as session:
            result = session.execute(
                update(CommandReceiptRecord)
                .where(
                    CommandReceiptRecord.world_id == receipt.world_id,
                    CommandReceiptRecord.source_id == receipt.source_id,
                    CommandReceiptRecord.command_id == receipt.command_id,
                    CommandReceiptRecord.semantic_fingerprint == receipt.semantic_fingerprint,
                    CommandReceiptRecord.status == expected_status.value,
                )
                .values(**values)
            )
            return result.rowcount == 1

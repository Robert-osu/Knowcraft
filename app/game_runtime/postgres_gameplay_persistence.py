"""PostgreSQL-backed command receipt lifecycle storage.

This adapter persists ingress/execution lifecycle states. It deliberately refuses
to mark a command COMPLETED: that transition belongs only inside the trusted
authoritative PostgreSQL commit transaction.

AUTHORITATIVE COMMIT CONTRACT (implement here or in a dedicated adapter):
- Use one PostgreSQL transaction for the Region state/version, COMPLETED receipt,
  domain events, and outbox rows. Any failure rolls all of them back.
- Serialize commits for one ownership unit by locking its ownership-fence row
  (SELECT ... FOR UPDATE) before validating owner_id and ownership_epoch.
- Validate the trusted Owner capability/proof inside that same commit boundary;
  a process-local ControlPlane check or a lease alone is not a fence.
- Apply the state update with an expected state_version and the validated fence;
  reject stale versions/epochs. Use the receipt's unique command identity for
  idempotency and verify the payload fingerprint on conflicts.
- Only report durable completion after PostgreSQL COMMIT succeeds. Publish the
  prepared in-memory snapshot/events afterwards; never publish first and persist
  second. Outbox delivery happens after commit and is retryable.

Keep claim()/nonterminal transitions separate if useful, but COMPLETED must never
be written through this lifecycle repository. Do not build a generic transaction
manager: use an explicit SQLAlchemy/PostgreSQL transaction and row-level locking.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timezone
import math
from typing import Any

from sqlalchemy import select, update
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
        ownership_unit_id=record.ownership_unit_id,
        payload=record.command_payload,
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

    def list_unresolved_system(
        self, world_id: str, ownership_unit_id: str, *, limit: int = 1
    ) -> tuple[CommandReceipt, ...]:
        if not isinstance(limit, int) or isinstance(limit, bool) or limit < 1:
            raise ValueError("limit must be a positive integer")
        with gameplay_session() as session:
            records = session.scalars(
                select(CommandReceiptRecord)
                .where(
                    CommandReceiptRecord.world_id == world_id,
                    CommandReceiptRecord.ownership_unit_id == ownership_unit_id,
                    CommandReceiptRecord.source_id.like("system:%"),
                    CommandReceiptRecord.status.in_([
                        CommandStatus.RECEIVED.value,
                        CommandStatus.QUEUED.value,
                        CommandStatus.EXECUTING.value,
                        CommandStatus.FAILED.value,
                    ]),
                )
                .order_by(CommandReceiptRecord.created_at)
                .limit(limit)
            ).all()
            return tuple(_to_receipt(record) for record in records)

    def list_unscoped_unresolved(
        self, world_id: str, *, limit: int = 1
    ) -> tuple[CommandReceipt, ...]:
        if not isinstance(limit, int) or isinstance(limit, bool) or limit < 1:
            raise ValueError("limit must be a positive integer")
        with gameplay_session() as session:
            records = session.scalars(
                select(CommandReceiptRecord)
                .where(
                    CommandReceiptRecord.world_id == world_id,
                    CommandReceiptRecord.ownership_unit_id.is_(None),
                    CommandReceiptRecord.status.in_([
                        CommandStatus.RECEIVED.value,
                        CommandStatus.QUEUED.value,
                        CommandStatus.EXECUTING.value,
                    ]),
                )
                .order_by(CommandReceiptRecord.created_at)
                .limit(limit)
            ).all()
            return tuple(_to_receipt(record) for record in records)

    def list_executing(
        self, world_id: str, ownership_unit_id: str, *, limit: int = 1000
    ) -> tuple[CommandReceipt, ...]:
        if not isinstance(limit, int) or isinstance(limit, bool) or limit < 1:
            raise ValueError("limit must be a positive integer")
        with gameplay_session() as session:
            records = session.scalars(
                select(CommandReceiptRecord)
                .where(
                    CommandReceiptRecord.world_id == world_id,
                    CommandReceiptRecord.ownership_unit_id == ownership_unit_id,
                    CommandReceiptRecord.status == CommandStatus.EXECUTING.value,
                )
                .order_by(
                    CommandReceiptRecord.created_at,
                    CommandReceiptRecord.source_id,
                    CommandReceiptRecord.command_id,
                )
                .limit(limit)
            ).all()
            return tuple(_to_receipt(record) for record in records)

    def list_pending(
        self, world_id: str, ownership_unit_id: str, *, limit: int = 1000
    ) -> tuple[CommandReceipt, ...]:
        if not isinstance(limit, int) or isinstance(limit, bool) or limit < 1:
            raise ValueError("limit must be a positive integer")
        with gameplay_session() as session:
            records = session.scalars(
                select(CommandReceiptRecord)
                .where(
                    CommandReceiptRecord.world_id == world_id,
                    CommandReceiptRecord.ownership_unit_id == ownership_unit_id,
                    CommandReceiptRecord.status.in_([
                        CommandStatus.RECEIVED.value, CommandStatus.QUEUED.value,
                    ]),
                    ~CommandReceiptRecord.source_id.like("system:%"),
                )
                .order_by(
                    CommandReceiptRecord.created_at,
                    CommandReceiptRecord.source_id,
                    CommandReceiptRecord.command_id,
                )
                .limit(limit)
            ).all()
            return tuple(_to_receipt(record) for record in records)

    def claim(self, receipt: CommandReceipt) -> tuple[bool, CommandReceipt]:
        if receipt.status is not CommandStatus.RECEIVED:
            raise ValueError("a new command receipt must start in RECEIVED")
        values = {
            "world_id": receipt.world_id,
            "source_id": receipt.source_id,
            "command_id": receipt.command_id,
            "ownership_unit_id": receipt.ownership_unit_id,
            "command_payload": (
                None if receipt.payload is None else _plain_json(receipt.payload)
            ),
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

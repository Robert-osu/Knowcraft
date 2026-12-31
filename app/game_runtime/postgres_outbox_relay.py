"""Retry-safe, leased delivery for committed gameplay domain events.

ROLE: deliver committed outbox events to downstream consumers without coupling
network I/O to the authoritative gameplay transaction.
FLOW: claim eligible rows with short PostgreSQL transactions and leases -> publish
outside the transaction -> acknowledge using the matching lease token -> retry
failures while preserving per-aggregate event order.
LEVELS: L1 = durable event delivery architecture; L2 = outbox dispatch and retry;
L3 = PostgresOutboxRelay, OutboxEvent, and publisher protocol.
STATUS: IMPLEMENTED — leased at-least-once relay, retry, ordering, and lease-token
acknowledgement are implemented as a standalone component.
NEXT: integrate relay startup, shutdown, health, and backpressure into the application
host lifecycle and connect a production publisher.
LIMITS: delivery is at-least-once. Consumers must deduplicate by event_id because a
worker may crash after publish but before acknowledgement. This relay is not yet
owned by the Region host lifecycle.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
import uuid
from typing import Callable, Protocol

from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import aliased

from .gameplay_database import gameplay_session
from .gameplay_models import DomainEventRecordModel, OutboxRecord


@dataclass(frozen=True, slots=True)
class OutboxEvent:
    event_id: str
    world_id: str
    ownership_unit_id: str
    aggregate_id: str
    aggregate_version: int
    event_index: int
    event_type: str
    payload: dict
    occurred_at: datetime
    attempt: int


class OutboxPublisher(Protocol):
    """A transport adapter; successful return means accepted by its durable broker."""

    def publish(self, event: OutboxEvent) -> None: ...


@dataclass(frozen=True, slots=True)
class OutboxDispatchResult:
    claimed: int
    published: int
    failed: int
    lease_lost: int


@dataclass(frozen=True, slots=True)
class _ClaimedEvent:
    event: OutboxEvent
    token: str


class PostgresOutboxRelay:
    """Multi-worker outbox relay using SKIP LOCKED and expiring claim leases."""

    def __init__(
        self,
        publisher: OutboxPublisher | Callable[[OutboxEvent], None],
        *,
        lease_seconds: int = 30,
        base_retry_seconds: int = 1,
        max_retry_seconds: int = 300,
    ) -> None:
        for name, value in (
            ("lease_seconds", lease_seconds),
            ("base_retry_seconds", base_retry_seconds),
            ("max_retry_seconds", max_retry_seconds),
        ):
            if isinstance(value, bool) or not isinstance(value, int) or value < 1:
                raise ValueError(f"{name} must be a positive integer")
        if max_retry_seconds < base_retry_seconds:
            raise ValueError("max_retry_seconds must be >= base_retry_seconds")
        if not callable(publisher) and not callable(getattr(publisher, "publish", None)):
            raise TypeError("publisher must be callable or expose publish(event)")
        self._publisher = publisher
        self._lease_seconds = lease_seconds
        self._base_retry_seconds = base_retry_seconds
        self._max_retry_seconds = max_retry_seconds

    def _publish(self, event: OutboxEvent) -> None:
        if callable(self._publisher):
            self._publisher(event)
        else:
            self._publisher.publish(event)

    def _claim(self, batch_size: int) -> tuple[_ClaimedEvent, ...]:
        claims: list[_ClaimedEvent] = []
        with gameplay_session() as session:
            prior_outbox = aliased(OutboxRecord)
            prior_event = aliased(DomainEventRecordModel)
            earlier_unpublished = (
                select(prior_outbox.event_id)
                .join(prior_event, prior_event.event_id == prior_outbox.event_id)
                .where(
                    prior_event.world_id == DomainEventRecordModel.world_id,
                    prior_event.ownership_unit_id == DomainEventRecordModel.ownership_unit_id,
                    prior_event.aggregate_id == DomainEventRecordModel.aggregate_id,
                    (
                        (prior_event.aggregate_version < DomainEventRecordModel.aggregate_version)
                        | (
                            (prior_event.aggregate_version == DomainEventRecordModel.aggregate_version)
                            & (prior_event.event_index < DomainEventRecordModel.event_index)
                        )
                    ),
                    prior_outbox.published_at.is_(None),
                )
                .exists()
            )
            rows = session.execute(
                select(OutboxRecord, DomainEventRecordModel)
                .join(
                    DomainEventRecordModel,
                    DomainEventRecordModel.event_id == OutboxRecord.event_id,
                )
                .where(
                    OutboxRecord.published_at.is_(None),
                    ~earlier_unpublished,
                    OutboxRecord.available_at <= func.clock_timestamp(),
                    or_(
                        OutboxRecord.claim_expires_at.is_(None),
                        OutboxRecord.claim_expires_at <= func.clock_timestamp(),
                    ),
                )
                .order_by(OutboxRecord.available_at, OutboxRecord.event_id)
                .limit(batch_size)
                .with_for_update(of=OutboxRecord, skip_locked=True)
            ).all()
            for outbox, domain_event in rows:
                token = uuid.uuid4().hex
                outbox.claim_token = token
                outbox.claim_expires_at = func.clock_timestamp() + timedelta(seconds=self._lease_seconds)
                outbox.attempts += 1
                claims.append(
                    _ClaimedEvent(
                        event=OutboxEvent(
                            event_id=domain_event.event_id,
                            world_id=domain_event.world_id,
                            ownership_unit_id=domain_event.ownership_unit_id,
                            aggregate_id=domain_event.aggregate_id,
                            aggregate_version=domain_event.aggregate_version,
                            event_index=domain_event.event_index,
                            event_type=domain_event.event_type,
                            payload=dict(domain_event.payload),
                            occurred_at=domain_event.occurred_at,
                            attempt=outbox.attempts,
                        ),
                        token=token,
                    )
                )
        return tuple(claims)

    def _acknowledge(self, claim: _ClaimedEvent) -> bool:
        with gameplay_session() as session:
            result = session.execute(
                update(OutboxRecord)
                .where(
                    OutboxRecord.event_id == claim.event.event_id,
                    OutboxRecord.published_at.is_(None),
                    OutboxRecord.claim_token == claim.token,
                )
                .values(
                    published_at=func.clock_timestamp(),
                    claim_token=None,
                    claim_expires_at=None,
                    last_error=None,
                )
            )
            return result.rowcount == 1

    def _retry(self, claim: _ClaimedEvent, error: Exception) -> bool:
        exponent = min(max(claim.event.attempt - 1, 0), 30)
        delay = min(
            self._base_retry_seconds * (2 ** exponent),
            self._max_retry_seconds,
        )
        message = f"{type(error).__name__}: {error}"[:2000]
        with gameplay_session() as session:
            result = session.execute(
                update(OutboxRecord)
                .where(
                    OutboxRecord.event_id == claim.event.event_id,
                    OutboxRecord.published_at.is_(None),
                    OutboxRecord.claim_token == claim.token,
                )
                .values(
                    available_at=func.clock_timestamp() + timedelta(seconds=delay),
                    claim_token=None,
                    claim_expires_at=None,
                    last_error=message,
                )
            )
            return result.rowcount == 1

    def dispatch_once(self, *, batch_size: int = 100) -> OutboxDispatchResult:
        """Claim a bounded batch and attempt each delivery once.

        No PostgreSQL transaction is held while the publisher performs I/O. A
        crash after broker acceptance but before _acknowledge causes redelivery;
        event_id is the stable consumer idempotency key.
        """
        if isinstance(batch_size, bool) or not isinstance(batch_size, int) or batch_size < 1:
            raise ValueError("batch_size must be a positive integer")
        claims = self._claim(batch_size)
        published = failed = lease_lost = 0
        for claim in claims:
            try:
                self._publish(claim.event)
            except Exception as exc:
                if self._retry(claim, exc):
                    failed += 1
                else:
                    lease_lost += 1
                continue
            if self._acknowledge(claim):
                published += 1
            else:
                # The lease expired/reassigned before acknowledgement. Do not
                # overwrite the new worker's claim; duplicate delivery is expected.
                lease_lost += 1
        return OutboxDispatchResult(
            claimed=len(claims),
            published=published,
            failed=failed,
            lease_lost=lease_lost,
        )

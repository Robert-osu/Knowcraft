"""Transactional Inbox boundary for idempotent PostgreSQL event consumers.

ROLE: make consumer-side PostgreSQL writes atomic with event_id deduplication.
FLOW: insert (consumer_id, event_id) -> lock/validate existing identity -> run a
database-only handler -> mark processed in the same transaction; publisher bridge
adapts the local Outbox relay to this consumer boundary.
LEVELS: L1 = durable event delivery architecture; L2 = consumer idempotency/Inbox;
L3 = PostgresInboxConsumer and PostgresInboxPublisher.
STATUS: IMPLEMENTED — transactional Inbox deduplication and local publisher bridge
exist in source; consumer credential provisioning and application wiring remain open.
NEXT: provision the restricted consumer identity, wire the publisher from application
lifespan, and define retention/dead-letter operations.
LIMITS: this does not make arbitrary network/file effects exactly-once. Handlers may
write only to the active PostgreSQL transaction under the consumer-only identity;
further external effects must use that consumer's own outbox. Gameplay Owner/runtime
credentials are not used by this consumer boundary.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
import hashlib
import json

from sqlalchemy import text
from sqlalchemy.orm import Session

from .gameplay_database import gameplay_event_consumer_session
from .postgres_outbox_relay import OutboxEvent


class InboxIdentityConflict(RuntimeError):
    """An event_id was reused with different immutable event content."""


class InboxIncompleteDelivery(RuntimeError):
    """A committed Inbox row is not marked processed; automatic replay is unsafe."""


@dataclass(frozen=True, slots=True)
class InboxConsumeResult:
    consumer_id: str
    event_id: str
    processed: bool


def _event_digest(event: OutboxEvent) -> str:
    canonical = json.dumps(
        {
            "world_id": event.world_id,
            "ownership_unit_id": event.ownership_unit_id,
            "aggregate_id": event.aggregate_id,
            "aggregate_version": event.aggregate_version,
            "event_index": event.event_index,
            "event_type": event.event_type,
            "payload": event.payload,
            "occurred_at": event.occurred_at.isoformat(),
        },
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    ).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


class PostgresInboxConsumer:
    """Deduplicate and apply one event in a single consumer-database transaction.

    The handler receives the active SQLAlchemy Session and must perform only
    transactional writes in that same PostgreSQL database. It must not commit/rollback the
    Session itself, call remote services, publish directly, or launch detached work.
    """

    def __init__(
        self,
        consumer_id: str,
        handler: Callable[[Session, OutboxEvent], None],
    ) -> None:
        if not isinstance(consumer_id, str) or not consumer_id.strip():
            raise ValueError("consumer_id is required")
        if len(consumer_id) > 160:
            raise ValueError("consumer_id exceeds 160 characters")
        if not callable(handler):
            raise TypeError("handler must be callable")
        self.consumer_id = consumer_id
        self._handler = handler

    def consume(self, event: OutboxEvent) -> InboxConsumeResult:
        if not isinstance(event, OutboxEvent):
            raise TypeError("event must be an OutboxEvent")
        digest = _event_digest(event)
        with gameplay_event_consumer_session() as session:
            inserted = session.execute(
                text("""
                    INSERT INTO public.gameplay_event_inbox (
                        consumer_id, event_id, event_type, event_digest, status
                    ) VALUES (
                        :consumer_id, :event_id, :event_type, :event_digest, 'processing'
                    )
                    ON CONFLICT (consumer_id, event_id) DO NOTHING
                    RETURNING event_id
                """),
                {
                    "consumer_id": self.consumer_id,
                    "event_id": event.event_id,
                    "event_type": event.event_type,
                    "event_digest": digest,
                },
            ).scalar_one_or_none()
            if inserted is None:
                existing = session.execute(
                    text("""
                        SELECT event_type, event_digest, status
                          FROM public.gameplay_event_inbox
                         WHERE consumer_id = :consumer_id AND event_id = :event_id
                         FOR UPDATE
                    """),
                    {"consumer_id": self.consumer_id, "event_id": event.event_id},
                ).mappings().one()
                if (
                    existing["event_type"] != event.event_type
                    or existing["event_digest"] != digest
                ):
                    raise InboxIdentityConflict(
                        "event_id was previously received with different event content"
                    )
                if existing["status"] == "processed":
                    return InboxConsumeResult(self.consumer_id, event.event_id, False)
                raise InboxIncompleteDelivery(
                    "Inbox row is not processed; refusing automatic handler replay"
                )

            self._handler(session, event)
            updated = session.execute(
                text("""
                    UPDATE public.gameplay_event_inbox
                       SET status = 'processed', processed_at = clock_timestamp()
                     WHERE consumer_id = :consumer_id AND event_id = :event_id
                       AND status = 'processing'
                """),
                {"consumer_id": self.consumer_id, "event_id": event.event_id},
            ).rowcount
            if updated != 1:
                raise RuntimeError("Inbox processing state changed unexpectedly")
        return InboxConsumeResult(self.consumer_id, event.event_id, True)



class PostgresInboxPublisher:
    """Local Outbox publisher that commits into a PostgreSQL Inbox consumer.

    This adapter is suitable for the initial single-server deployment when the
    consumer is in the same application process. The relay acknowledges its
    Outbox lease only after consume() commits; a crash before acknowledgement is
    safe because the consumer deduplicates the repeated event_id.
    """

    def __init__(self, consumer: PostgresInboxConsumer) -> None:
        if not isinstance(consumer, PostgresInboxConsumer):
            raise TypeError("consumer must be a PostgresInboxConsumer")
        self._consumer = consumer

    def publish(self, event: OutboxEvent) -> None:
        self._consumer.consume(event)

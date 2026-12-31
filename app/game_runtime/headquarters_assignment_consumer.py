"""First durable Headquarters domain consumer: bot assignment terminal reports.

ROLE: validate terminal assignment events and maintain the append-only Headquarters
report and conflict projections.
FLOW: Outbox delivers a committed terminal event -> transactional Inbox deduplicates
it -> consumer validates identity/status -> report or conflict row and processed marker
commit together under the restricted consumer identity.
LEVELS: L1 = authoritative task outcome and durable event architecture; L2 = domain
event consumption and Headquarters reporting; L3 = assignment report consumer/factory.
STATUS: PARTIAL — consumer, publisher factory, Inbox transaction, and append-only
projections exist in source; producer wiring and deployment remain open.
NEXT: emit terminal events from the authoritative bot assignment workflow, inject the
publisher from application lifespan, and provision the restricted consumer login.
LIMITS: this report ledger is a consumer-owned projection, not the authoritative
assignment registry. It cannot establish that a bot task completed unless the
authoritative producer committed that event. Handlers perform database-only writes.
"""
from __future__ import annotations

import json
from typing import Any, Mapping

from sqlalchemy import text
from sqlalchemy.orm import Session

from .postgres_event_inbox import PostgresInboxConsumer, PostgresInboxPublisher
from .postgres_outbox_relay import OutboxEvent


ASSIGNMENT_REPORT_CONSUMER_ID = "headquarters.assignment-reports.v1"
ASSIGNMENT_COMPLETED_EVENT = "headquarters.assignment.completed.v1"
ASSIGNMENT_FAILED_EVENT = "headquarters.assignment.failed.v1"


def _required_text(payload: Mapping[str, Any], name: str, *, maximum: int) -> str:
    value = payload.get(name)
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ValueError(f"assignment report payload requires {name}")
    return value.strip()


def _handle_assignment_report(session: Session, event: OutboxEvent) -> None:
    payload = event.payload
    if not isinstance(payload, Mapping):
        raise TypeError("assignment report payload must be an object")

    assignment_id = _required_text(payload, "assignment_id", maximum=160)
    base_id = _required_text(payload, "base_id", maximum=160)
    bot_id = _required_text(payload, "bot_id", maximum=160)
    task_type = _required_text(payload, "task_type", maximum=120)
    status = _required_text(payload, "status", maximum=16)
    error_code = payload.get("error_code")
    result = payload.get("result")

    if assignment_id != event.aggregate_id:
        raise ValueError("assignment_id must match the event aggregate_id")
    if status not in ("completed", "failed"):
        raise ValueError("assignment report status must be completed or failed")
    expected_event_type = (
        ASSIGNMENT_COMPLETED_EVENT if status == "completed"
        else ASSIGNMENT_FAILED_EVENT
    )
    if event.event_type != expected_event_type:
        raise ValueError("event_type does not match assignment report status")
    if status == "failed":
        error_code = _required_text(
            {"error_code": error_code}, "error_code", maximum=160
        )
    elif error_code is not None:
        raise ValueError("completed assignment reports cannot contain error_code")
    if result is not None and not isinstance(result, Mapping):
        raise TypeError("assignment report result must be an object when provided")

    inserted = session.execute(
        text("""
            INSERT INTO public.gameplay_headquarters_assignment_reports (
                world_id, ownership_unit_id, assignment_id, base_id, bot_id,
                task_type, status, result, error_code, source_event_id, occurred_at
            ) VALUES (
                :world_id, :ownership_unit_id, :assignment_id, :base_id, :bot_id,
                :task_type, :status, CAST(:result AS jsonb), :error_code,
                :source_event_id, :occurred_at
            )
            ON CONFLICT (world_id, assignment_id) DO NOTHING
            RETURNING assignment_id
        """),
        {
            "world_id": event.world_id,
            "ownership_unit_id": event.ownership_unit_id,
            "assignment_id": assignment_id,
            "base_id": base_id,
            "bot_id": bot_id,
            "task_type": task_type,
            "status": status,
            "result": None if result is None else json.dumps(
                dict(result), sort_keys=True, separators=(",", ":"),
                ensure_ascii=False, allow_nan=False,
            ),
            "error_code": error_code,
            "source_event_id": event.event_id,
            "occurred_at": event.occurred_at,
        },
    ).scalar_one_or_none()

    if inserted is None:
        existing_event_id = session.execute(
            text("""
                SELECT source_event_id
                  FROM public.gameplay_headquarters_assignment_reports
                 WHERE world_id = :world_id AND assignment_id = :assignment_id
                 FOR UPDATE
            """),
            {"world_id": event.world_id, "assignment_id": assignment_id},
        ).scalar_one_or_none()
        if existing_event_id is None:
            raise RuntimeError(
                "assignment report conflict row disappeared during locked lookup"
            )
        session.execute(
            text("""
                INSERT INTO public.gameplay_headquarters_assignment_report_conflicts (
                    world_id, ownership_unit_id, assignment_id, existing_event_id,
                    conflict_event_id, conflict_event_type, reason, occurred_at
                ) VALUES (
                    :world_id, :ownership_unit_id, :assignment_id, :existing_event_id,
                    :conflict_event_id, :conflict_event_type, :reason, :occurred_at
                )
            """),
            {
                "world_id": event.world_id,
                "ownership_unit_id": event.ownership_unit_id,
                "assignment_id": assignment_id,
                "existing_event_id": existing_event_id,
                "conflict_event_id": event.event_id,
                "conflict_event_type": event.event_type,
                "reason": "assignment_already_has_terminal_report",
                "occurred_at": event.occurred_at,
            },
        )


def create_headquarters_assignment_report_publisher() -> PostgresInboxPublisher:
    """Build the local publisher to inject into ServerMultiRegionRuntime.

    The restricted consumer credential must be configured before this factory is
    called. The runtime's relay remains at-least-once; the Inbox and report insert
    are committed atomically and deduplicated by (consumer_id, event_id).
    """
    return PostgresInboxPublisher(
        PostgresInboxConsumer(
            consumer_id=ASSIGNMENT_REPORT_CONSUMER_ID,
            handler=_handle_assignment_report,
        )
    )

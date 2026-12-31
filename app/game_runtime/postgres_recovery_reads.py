"""Read-only PostgreSQL queries used to build a consistent Region recovery plan.

ROLE: load durable checkpoints and committed domain events for recovery orchestration.
FLOW: a future recovery coordinator establishes a consistent recovery boundary ->
readers load checkpoint/event records -> planner reconstructs the required Region
state -> runtime must complete reconciliation before admitting commands.
LEVELS: L1 = Region durability and recovery architecture; L2 = PostgreSQL recovery
read path; L3 = checkpoint and event reader adapters.
STATUS: IMPLEMENTED — read-only PostgreSQL checkpoint and event queries are available.
NEXT: implement the enforcing recovery coordinator and connect these readers to its
lifecycle path; complete checkpoint format, consistency boundary, and operator
reconciliation.
LIMITS: the recovery coordinator is not implemented yet. These adapters do not
execute recovery, mutate authoritative state, or authorize writes. A caller must
coordinate a consistent recovery before readiness.
"""

from __future__ import annotations

from copy import deepcopy

from sqlalchemy import select

from .gameplay_database import gameplay_session
from .gameplay_models import DomainEventRecordModel, RuntimeCheckpointRecord
from .gameplay_persistence import DomainEventRecord, RuntimeCheckpoint


class PostgresCheckpointReader:
    def load(
        self, world_id: str, ownership_unit_id: str
    ) -> RuntimeCheckpoint | None:
        with gameplay_session() as session:
            row = session.get(RuntimeCheckpointRecord, (world_id, ownership_unit_id))
            if row is None:
                return None
            return RuntimeCheckpoint(
                world_id=row.world_id,
                ownership_unit_id=row.ownership_unit_id,
                schema_version=row.schema_version,
                state_version=row.state_version,
                state=deepcopy(row.state),
                captured_at=row.captured_at,
            )


class PostgresAggregateJournalReader:
    def list_after(
        self,
        world_id: str,
        ownership_unit_id: str,
        aggregate_id: str,
        aggregate_version: int,
        *,
        limit: int,
    ) -> tuple[DomainEventRecord, ...]:
        """Read one aggregate's events, not a global Region replay order."""
        if aggregate_version < 0 or limit < 1:
            raise ValueError("aggregate_version must be nonnegative and limit positive")
        with gameplay_session() as session:
            rows = session.scalars(
                select(DomainEventRecordModel)
                .where(
                    DomainEventRecordModel.world_id == world_id,
                    DomainEventRecordModel.ownership_unit_id == ownership_unit_id,
                    DomainEventRecordModel.aggregate_id == aggregate_id,
                    DomainEventRecordModel.aggregate_version > aggregate_version,
                )
                .order_by(
                    DomainEventRecordModel.aggregate_version,
                    DomainEventRecordModel.event_index,
                )
                .limit(limit)
            ).all()
            return tuple(
                DomainEventRecord(
                    event_id=row.event_id,
                    world_id=row.world_id,
                    ownership_unit_id=row.ownership_unit_id,
                    aggregate_id=row.aggregate_id,
                    aggregate_version=row.aggregate_version,
                    event_type=row.event_type,
                    payload=deepcopy(row.payload),
                    occurred_at=row.occurred_at,
                )
                for row in rows
            )

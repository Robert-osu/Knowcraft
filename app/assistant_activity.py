"""Persistent activity and experience history for Knowcraft."""
from __future__ import annotations
import json, uuid
from datetime import datetime, timezone
from typing import Any
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import ForeignKey, Index, String, Text, UniqueConstraint, select
from sqlalchemy.orm import Mapped, Session, mapped_column
from .database import Base, get_db

router = APIRouter(prefix="/api/assistant/activities", tags=["assistant-activities"])
CHANNELS = {"pre-entered-knowledge", "dialogue", "game-observation"}
STATUSES = {"started", "running", "paused", "completed", "failed", "interrupted", "cancelled"}
TERMINAL = {"completed", "failed", "interrupted", "cancelled"}

def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()

def dump_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)

def load_json(value: str | None, fallback: Any = None) -> Any:
    try:
        return json.loads(value) if value else fallback
    except (TypeError, ValueError):
        return fallback

class AssistantActivity(Base):
    __tablename__ = "assistant_activities"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    action_type: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    initiator: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="started", index=True)
    goal: Mapped[str] = mapped_column(String(1000), nullable=False, default="")
    context_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    result_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    error_text: Mapped[str] = mapped_column(Text, nullable=False, default="")
    provenance_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    started_at: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    updated_at: Mapped[str] = mapped_column(String(40), nullable=False)
    finished_at: Mapped[str | None] = mapped_column(String(40), nullable=True)

class AssistantActivityEvent(Base):
    __tablename__ = "assistant_activity_events"
    __table_args__ = (UniqueConstraint("event_key", name="uq_assistant_activity_event_key"),
        Index("ix_assistant_activity_event_activity_time", "activity_id", "occurred_at"))
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    event_key: Mapped[str] = mapped_column(String(120), nullable=False)
    activity_id: Mapped[str] = mapped_column(ForeignKey("assistant_activities.id"), nullable=False, index=True)
    event_type: Mapped[str] = mapped_column(String(80), nullable=False)
    status: Mapped[str | None] = mapped_column(String(24), nullable=True)
    payload_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    occurred_at: Mapped[str] = mapped_column(String(40), nullable=False, index=True)

class ActivityStart(BaseModel):
    activity_id: str | None = Field(default=None, min_length=8, max_length=64)
    action_type: str = Field(min_length=2, max_length=80)
    initiator: str = Field(default="assistant", min_length=2, max_length=40)
    goal: str = Field(default="", max_length=1000)
    context: dict[str, Any] = Field(default_factory=dict)
    provenance: dict[str, Any] = Field(default_factory=dict)
    started_at: str | None = Field(default=None, max_length=40)

class ActivityEventCreate(BaseModel):
    event_id: str = Field(min_length=8, max_length=120)
    event_type: str = Field(min_length=2, max_length=80)
    status: str | None = None
    progress: dict[str, Any] = Field(default_factory=dict)
    result: dict[str, Any] = Field(default_factory=dict)
    context: dict[str, Any] = Field(default_factory=dict)
    error: str = Field(default="", max_length=3000)
    occurred_at: str | None = Field(default=None, max_length=40)

def _json(value: dict[str, Any], label: str, limit: int = 24000) -> str:
    try:
        encoded = dump_json(value)
    except (TypeError, ValueError) as error:
        raise HTTPException(status_code=422, detail=f"{label}: invalid JSON data.") from error
    if len(encoded.encode("utf-8")) > limit:
        raise HTTPException(status_code=413, detail=f"{label}: payload too large.")
    return encoded

def _payload(item: AssistantActivity, db: Session | None = None) -> dict:
    result = {"id": item.id, "action_type": item.action_type, "initiator": item.initiator,
        "status": item.status, "goal": item.goal, "context": load_json(item.context_json, {}),
        "result": load_json(item.result_json, {}), "error": item.error_text,
        "provenance": load_json(item.provenance_json, {}), "started_at": item.started_at,
        "updated_at": item.updated_at, "finished_at": item.finished_at}
    if db is not None:
        rows = db.scalars(select(AssistantActivityEvent).where(AssistantActivityEvent.activity_id == item.id)
            .order_by(AssistantActivityEvent.occurred_at, AssistantActivityEvent.id)).all()
        result["events"] = [{"id": e.id, "event_id": e.event_key, "event_type": e.event_type,
            "status": e.status, "payload": load_json(e.payload_json, {}), "occurred_at": e.occurred_at} for e in rows]
    return result

@router.post("", status_code=201)
def start_activity(payload: ActivityStart, db: Session = Depends(get_db)):
    activity_id = payload.activity_id or str(uuid.uuid4())
    old = db.get(AssistantActivity, activity_id)
    if old is not None:
        if old.action_type != payload.action_type:
            raise HTTPException(status_code=409, detail="Activity ID belongs to another action.")
        return {"duplicate": True, "activity": _payload(old)}
    provenance = dict(payload.provenance)
    if provenance.get("channel") is not None and provenance["channel"] not in CHANNELS:
        raise HTTPException(status_code=422, detail="Unsupported provenance channel.")
    stamp = payload.started_at or now_iso()
    item = AssistantActivity(id=activity_id, action_type=payload.action_type, initiator=payload.initiator,
        status="running", goal=payload.goal.strip(), context_json=_json(payload.context, "Context"),
        result_json="{}", error_text="", provenance_json=_json(provenance, "Provenance"),
        started_at=stamp, updated_at=stamp)
    db.add(item)
    db.add(AssistantActivityEvent(event_key=activity_id + ":started", activity_id=activity_id,
        event_type="started", status="running", payload_json=_json({"goal": payload.goal, "context": payload.context}, "Event"),
        occurred_at=stamp))
    db.commit()
    db.refresh(item)
    return {"duplicate": False, "activity": _payload(item)}

@router.post("/{activity_id}/events")
def append_activity_event(activity_id: str, payload: ActivityEventCreate, db: Session = Depends(get_db)):
    item = db.get(AssistantActivity, activity_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Activity not found.")
    old = db.scalar(select(AssistantActivityEvent).where(AssistantActivityEvent.event_key == payload.event_id).limit(1))
    if old is not None:
        if old.activity_id != activity_id:
            raise HTTPException(status_code=409, detail="Event ID already belongs to another activity.")
        return {"duplicate": True, "activity": _payload(item)}
    if item.status in TERMINAL:
        raise HTTPException(status_code=409, detail="Activity is already terminal.")
    if payload.status is not None and payload.status not in STATUSES:
        raise HTTPException(status_code=422, detail="Unsupported activity status.")
    stamp = payload.occurred_at or now_iso()
    body = {"progress": payload.progress, "result": payload.result, "context": payload.context, "error": payload.error}
    db.add(AssistantActivityEvent(event_key=payload.event_id, activity_id=activity_id,
        event_type=payload.event_type, status=payload.status, payload_json=_json(body, "Event", 32000), occurred_at=stamp))
    if payload.context:
        context = load_json(item.context_json, {}); context.update(payload.context); item.context_json = _json(context, "Context")
    if payload.result:
        result = load_json(item.result_json, {}); result.update(payload.result); item.result_json = _json(result, "Result")
    if payload.error:
        item.error_text = payload.error
    if payload.status:
        item.status = payload.status
        if payload.status in TERMINAL:
            item.finished_at = stamp
    item.updated_at = stamp
    db.commit()
    db.refresh(item)
    return {"duplicate": False, "activity": _payload(item)}

@router.get("")
def list_activities(limit: int = Query(default=50, ge=1, le=200),
    status: str | None = Query(default=None, max_length=24),
    action_type: str | None = Query(default=None, max_length=80), db: Session = Depends(get_db)):
    query = select(AssistantActivity).order_by(AssistantActivity.started_at.desc(), AssistantActivity.id.desc())
    if status:
        if status not in STATUSES:
            raise HTTPException(status_code=422, detail="Unsupported status filter.")
        query = query.where(AssistantActivity.status == status)
    if action_type:
        query = query.where(AssistantActivity.action_type == action_type)
    rows = db.scalars(query.limit(limit)).all()
    return {"activities": [_payload(item) for item in rows], "count": len(rows)}

@router.get("/{activity_id}")
def get_activity(activity_id: str, db: Session = Depends(get_db)):
    item = db.get(AssistantActivity, activity_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Activity not found.")
    return {"activity": _payload(item, db)}

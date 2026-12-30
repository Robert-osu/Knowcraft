import uuid

from sqlalchemy import inspect, text

from . import models, knowledge_graph, dialogue_scheduler, assistant_activity  # noqa: F401 — register ORM models
from .database import Base, SessionLocal, engine
from .game_runtime.persistence import WorldControlPlaneRecord  # noqa: F401 — register durable runtime metadata
from .game_runtime.gameplay_persistence import (  # noqa: F401 — register durable gameplay models
    GameCommandReceipt, GameEventJournal, GameOutboxEvent, GameInboxReceipt,
    GameTaskAssignment, GameRuntimeCheckpoint,
)
from .seed import migrate_topic_identity, seed_topics


def recover_interrupted_activities() -> dict[str, int]:
    """Reconcile browser-owned activities after a server restart."""
    from .assistant_activity import AssistantActivity, AssistantActivityEvent, dump_json, load_json, now_iso
    from sqlalchemy import select
    counts = {"paused": 0, "interrupted": 0}
    stamp = now_iso()
    with SessionLocal() as db:
        rows = db.scalars(select(AssistantActivity).where(AssistantActivity.status.in_(("started", "running")))).all()
        for item in rows:
            if item.initiator == "scheduler":
                continue
            provenance = load_json(item.provenance_json, {})
            context = load_json(item.context_json, {})
            status = "interrupted" if item.action_type in {"dialogue-turn", "speech-output", "cross-source-review"} else "paused"
            context["recovery"] = {"reason": "server-restart", "detected_at": stamp, "previous_status": item.status, "resume_policy": "reattach-existing-work" if status == "paused" else "do-not-replay"}
            item.context_json = dump_json(context)
            item.status = status
            item.updated_at = stamp
            if status == "interrupted": item.finished_at = stamp
            db.add(AssistantActivityEvent(event_key=str(uuid.uuid4()), activity_id=item.id, event_type="runtime-restart-recovery", status=status, payload_json=dump_json({"context": context["recovery"], "provenance_channel": provenance.get("channel")}), occurred_at=stamp))
            counts[status] += 1
        db.commit()
    return counts

def initialize_database() -> None:
    """Create tables, apply lightweight schema migrations, and seed topics."""
    Base.metadata.create_all(bind=engine)
    graph_fact_columns = {column["name"] for column in inspect(engine).get_columns("knowledge_graph_facts")}
    graph_evidence_columns = {column["name"] for column in inspect(engine).get_columns("knowledge_graph_evidence")}
    graph_relation_columns = {column["name"] for column in inspect(engine).get_columns("knowledge_graph_relations")}
    derivation_columns = {
        column["name"] for column in inspect(engine).get_columns("knowledge_graph_derivations")
    }
    dialogue_turn_columns = {
        column["name"] for column in inspect(engine).get_columns("assistant_dialogue_turns")
    }
    with engine.begin() as connection:
        if "assertion_json" not in graph_fact_columns:
            connection.execute(text("ALTER TABLE knowledge_graph_facts ADD COLUMN assertion_json TEXT"))
        if "assertion_id" not in graph_evidence_columns:
            connection.execute(text("ALTER TABLE knowledge_graph_evidence ADD COLUMN assertion_id VARCHAR(36)"))
        if "assertion_id" not in graph_relation_columns:
            connection.execute(text("ALTER TABLE knowledge_graph_relations ADD COLUMN assertion_id VARCHAR(36)"))
        if "derived_assertion_id" not in derivation_columns:
            connection.execute(text("ALTER TABLE knowledge_graph_derivations ADD COLUMN derived_assertion_id VARCHAR(36)"))
        if "act" not in dialogue_turn_columns:
            connection.execute(text(
                "ALTER TABLE assistant_dialogue_turns ADD COLUMN act VARCHAR(100)"
            ))
        if "social_rule_id" not in dialogue_turn_columns:
            connection.execute(text(
                "ALTER TABLE assistant_dialogue_turns ADD COLUMN social_rule_id VARCHAR(180)"
            ))
        if "social_step_id" not in dialogue_turn_columns:
            connection.execute(text(
                "ALTER TABLE assistant_dialogue_turns ADD COLUMN social_step_id VARCHAR(100)"
            ))

    with engine.begin() as connection:
        if "rule_fact_id" not in derivation_columns:
            connection.execute(text(
                "ALTER TABLE knowledge_graph_derivations ADD COLUMN rule_fact_id VARCHAR(36)"
            ))
        if "premise_fact_ids_json" not in derivation_columns:
            connection.execute(text(
                "ALTER TABLE knowledge_graph_derivations ADD COLUMN premise_fact_ids_json "
                "TEXT NOT NULL DEFAULT '[]'"
            ))
        connection.execute(text(
            "CREATE INDEX IF NOT EXISTS ix_knowledge_graph_derivations_rule_fact_id "
            "ON knowledge_graph_derivations (rule_fact_id)"
        ))

    dependency_columns = {
        column["name"] for column in inspect(engine).get_columns("knowledge_graph_dependencies")
    }
    with engine.begin() as connection:
        if "premise_assertion_id" not in dependency_columns:
            connection.execute(text("ALTER TABLE knowledge_graph_dependencies ADD COLUMN premise_assertion_id VARCHAR(36)"))
        connection.execute(text(
            "UPDATE knowledge_graph_evidence SET assertion_id = fact_id WHERE assertion_id IS NULL"
        ))
        connection.execute(text(
            "UPDATE knowledge_graph_relations SET assertion_id = (" 
            "SELECT f.id FROM knowledge_graph_facts f "
            "WHERE knowledge_graph_relations.logical_key = f.logical_key || char(58) || 'relation' "
            "AND f.valid_to IS NULL ORDER BY f.recorded_at DESC LIMIT 1) "
            "WHERE assertion_id IS NULL"
        ))
        connection.execute(text(
            "UPDATE knowledge_graph_derivations SET derived_assertion_id = derived_fact_id "
            "WHERE derived_assertion_id IS NULL"
        ))
        connection.execute(text(
            "UPDATE knowledge_graph_dependencies SET premise_assertion_id = premise_fact_id "
            "WHERE premise_assertion_id IS NULL"
        ))

    flashcard_columns = {
        column["name"] for column in inspect(engine).get_columns("flashcards")
    }
    with engine.begin() as connection:
        if "difficulty" not in flashcard_columns:
            connection.execute(
                text(
                    "ALTER TABLE flashcards ADD COLUMN difficulty "
                    "VARCHAR(20) NOT NULL DEFAULT 'medium'"
                )
            )
        if "external_id" not in flashcard_columns:
            connection.execute(
                text("ALTER TABLE flashcards ADD COLUMN external_id VARCHAR(36)")
            )
        if "media_json" not in flashcard_columns:
            connection.execute(
                text(
                    "ALTER TABLE flashcards ADD COLUMN media_json "
                    "TEXT NOT NULL DEFAULT '[]'"
                )
            )
        missing_external_ids = connection.execute(
            text(
                "SELECT id FROM flashcards "
                "WHERE external_id IS NULL OR external_id = ''"
            )
        ).scalars().all()
        for card_id in missing_external_ids:
            connection.execute(
                text(
                    "UPDATE flashcards SET external_id = :external_id "
                    "WHERE id = :card_id"
                ),
                {
                    "external_id": str(uuid.uuid4()),
                    "card_id": card_id,
                },
            )
        connection.execute(
            text(
                "CREATE UNIQUE INDEX IF NOT EXISTS ix_flashcards_external_id "
                "ON flashcards (external_id)"
            )
        )

    with SessionLocal() as db:
        migrate_topic_identity(db)
        seed_topics(db)

    knowledge_graph.initialize_knowledge_graph()
    from .logical_rules import import_curated_logical_rules
    import_curated_logical_rules()
    recover_interrupted_activities()

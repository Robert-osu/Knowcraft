import uuid

from sqlalchemy import inspect, text

from . import models, knowledge_graph, dialogue_scheduler, assistant_activity  # noqa: F401 — register ORM models
from .database import Base, SessionLocal, engine
from .seed import migrate_topic_identity, seed_topics


def initialize_database() -> None:
    """Create tables, apply lightweight schema migrations, and seed topics."""
    Base.metadata.create_all(bind=engine)
    derivation_columns = {
        column["name"] for column in inspect(engine).get_columns("knowledge_graph_derivations")
    }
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

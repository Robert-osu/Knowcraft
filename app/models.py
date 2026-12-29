import uuid
from sqlalchemy import Boolean, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column
from .database import Base


class Topic(Base):
    __tablename__ = "topics"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    subject_id: Mapped[str] = mapped_column(String(80), nullable=False, default="backend", index=True)
    topic_key: Mapped[str] = mapped_column(String(120), nullable=False, default="")
    stage: Mapped[str] = mapped_column(String(40), index=True)
    category: Mapped[str] = mapped_column(String(80), index=True)
    title: Mapped[str] = mapped_column(String(160))
    description: Mapped[str] = mapped_column(Text, default="")
    theory: Mapped[str] = mapped_column(Text, default="")
    practice: Mapped[str] = mapped_column(Text, default="")
    acceptance: Mapped[str] = mapped_column(Text, default="")
    order: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(String(30), default="not_started")
    notes: Mapped[str] = mapped_column(Text, default="")
    github_url: Mapped[str] = mapped_column(String(500), default="")
    completed: Mapped[bool] = mapped_column(Boolean, default=False)


class Flashcard(Base):
    __tablename__ = "flashcards"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    external_id: Mapped[str] = mapped_column(String(36), unique=True, index=True, default=lambda: str(uuid.uuid4()))
    question: Mapped[str] = mapped_column(String(500))
    answer: Mapped[str] = mapped_column(Text)
    example: Mapped[str] = mapped_column(Text, default="")
    category: Mapped[str] = mapped_column(String(80), default="Общее", index=True)
    difficulty: Mapped[str] = mapped_column(String(20), default="medium", index=True)
    stage: Mapped[str | None] = mapped_column(String(40), nullable=True, index=True)
    topic_id: Mapped[int | None] = mapped_column(
        ForeignKey("topics.id", ondelete="SET NULL"), nullable=True, index=True
    )
    github_url: Mapped[str] = mapped_column(String(500), default="")
    media_json: Mapped[str] = mapped_column(Text, default="[]")
    fsrs_data: Mapped[str] = mapped_column(Text)
    next_due: Mapped[str] = mapped_column(String(40), index=True)
    created_at: Mapped[str] = mapped_column(String(40))


class FlashcardReview(Base):
    __tablename__ = "flashcard_reviews"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    flashcard_id: Mapped[int] = mapped_column(
        ForeignKey("flashcards.id", ondelete="CASCADE"), index=True
    )
    rating: Mapped[str] = mapped_column(String(20))
    reviewed_at: Mapped[str] = mapped_column(String(40), index=True)
    next_due: Mapped[str] = mapped_column(String(40))


class FlashcardSession(Base):
    __tablename__ = "flashcard_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    started_at: Mapped[str] = mapped_column(String(40))
    card_ids_json: Mapped[str] = mapped_column(Text, default="[]")
    completed_ids_json: Mapped[str] = mapped_column(Text, default="[]")
    completed: Mapped[bool] = mapped_column(Boolean, default=False)
    completed_at: Mapped[str | None] = mapped_column(String(40), nullable=True)
    next_session_at: Mapped[str | None] = mapped_column(String(40), nullable=True)


class DailyNewCardUsage(Base):
    __tablename__ = "flashcard_daily_new_usage"

    local_date: Mapped[str] = mapped_column(String(10), primary_key=True)
    count: Mapped[int] = mapped_column(Integer, default=0)


class TopicProgressEvent(Base):
    __tablename__ = "topic_progress_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    topic_id: Mapped[int] = mapped_column(Integer, index=True)
    subject_id: Mapped[str] = mapped_column(String(80), index=True)
    topic_title: Mapped[str] = mapped_column(String(160))
    stage: Mapped[str] = mapped_column(String(40), default="")
    event_type: Mapped[str] = mapped_column(String(30), default="verified")
    occurred_at: Mapped[str] = mapped_column(String(40), index=True)



class DailyLearningReport(Base):
    __tablename__ = "daily_learning_reports"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    report_date: Mapped[str] = mapped_column(String(10), unique=True, index=True)
    created_at: Mapped[str] = mapped_column(String(40), index=True)
    stats_json: Mapped[str] = mapped_column(Text)


class DailyReportScheduleState(Base):
    __tablename__ = "daily_report_schedule_state"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    last_processed_date: Mapped[str] = mapped_column(String(10))
    timezone: Mapped[str] = mapped_column(String(100), default="UTC")


class SkillProgress(Base):
    __tablename__ = "game_skill_progress"

    skill_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    level: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    current_xp: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class GameActorSkillProgress(Base):
    __tablename__ = "game_actor_skill_progress"

    base_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    actor_id: Mapped[str] = mapped_column(String(160), primary_key=True)
    skill_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    level: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    current_xp: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class GameAchievementCounter(Base):
    __tablename__ = "game_achievement_counters"

    event_name: Mapped[str] = mapped_column(String(120), primary_key=True)
    total: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class GameAchievementUnlock(Base):
    __tablename__ = "game_achievement_unlocks"

    achievement_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    unlocked_at: Mapped[str] = mapped_column(String(40), nullable=False)


class GameCharacterProgress(Base):
    __tablename__ = "game_character_progress"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    level: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    current_xp: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class GameAchievementReward(Base):
    __tablename__ = "game_achievement_rewards"

    achievement_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    xp_awarded: Mapped[int] = mapped_column(Integer, nullable=False)
    awarded_at: Mapped[str] = mapped_column(String(40), nullable=False)


class EvolutionGraphDocument(Base):
    __tablename__ = "evolution_graph_documents"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False, default="Новый граф")
    graph_json: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[str] = mapped_column(String(40), nullable=False)
    updated_at: Mapped[str] = mapped_column(String(40), nullable=False)


"""Create the initial PostgreSQL gameplay persistence schema.

Revision ID: 0001_gameplay_core
Revises:
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0001_gameplay_core"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    from app.game_runtime.gameplay_models import GameplayBase

    GameplayBase.metadata.create_all(bind=op.get_bind(), checkfirst=True)


def downgrade() -> None:
    from app.game_runtime.gameplay_models import GameplayBase

    GameplayBase.metadata.drop_all(bind=op.get_bind(), checkfirst=True)

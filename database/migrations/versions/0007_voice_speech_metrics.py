"""Store whether an answer was spoken and its descriptive speech metrics."""

from alembic import op
import sqlalchemy as sa

revision = "0007_voice_speech_metrics"
down_revision = "0006_user_accounts_ownership"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "answers",
        sa.Column("voice_input", sa.Boolean(), server_default=sa.false(), nullable=False),
    )
    op.add_column(
        "answers",
        sa.Column("speech_metrics_json", sa.JSON(), nullable=True),
    )


def downgrade() -> None:
    raise RuntimeError("This migration is forward-only to preserve answer history.")

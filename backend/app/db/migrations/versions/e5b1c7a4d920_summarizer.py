"""summarizer: paper files, passages, summaries and jobs

Revision ID: e5b1c7a4d920
Revises: d4a7b2c8f561
Create Date: 2026-12-06 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'e5b1c7a4d920'
down_revision: Union[str, Sequence[str], None] = 'd4a7b2c8f561'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table('paper_files',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('paper_id', sa.UUID(), nullable=False),
    sa.Column('paper_hash', sa.String(length=64), nullable=False),
    sa.Column('byte_size', sa.Integer(), nullable=False),
    sa.Column('pages', sa.Integer(), nullable=False),
    sa.Column('parser_version', sa.String(length=50), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['paper_id'], ['saved_papers.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('paper_id', name='uq_paper_files_paper')
    )
    op.create_index(op.f('ix_paper_files_paper_id'), 'paper_files', ['paper_id'], unique=False)

    op.create_table('passages',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('paper_id', sa.UUID(), nullable=False),
    sa.Column('passage_id', sa.String(length=120), nullable=False),
    sa.Column('ordinal', sa.Integer(), nullable=False),
    sa.Column('section', sa.Text(), nullable=True),
    sa.Column('text', sa.Text(), nullable=False),
    sa.Column('page', sa.Integer(), nullable=True),
    sa.Column('coords', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('text_hash', sa.String(length=64), nullable=False),
    sa.Column('paper_hash', sa.String(length=64), nullable=False),
    sa.Column('parser_version', sa.String(length=50), nullable=False),
    sa.Column('superseded', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['paper_id'], ['saved_papers.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('paper_id', 'passage_id', name='uq_passages_paper_passage')
    )
    op.create_index(op.f('ix_passages_paper_id'), 'passages', ['paper_id'], unique=False)

    op.create_table('summaries',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('paper_id', sa.UUID(), nullable=False),
    sa.Column('level', sa.String(length=20), nullable=False),
    sa.Column('mode', sa.String(length=20), nullable=False),
    sa.Column('summary_text', sa.Text(), nullable=False),
    sa.Column('problem', sa.Text(), nullable=True),
    sa.Column('methodology', sa.Text(), nullable=True),
    sa.Column('results', sa.Text(), nullable=True),
    sa.Column('limitations', sa.Text(), nullable=True),
    sa.Column('incomplete_fields', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('source_anchors', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('provider', sa.String(length=30), nullable=False),
    sa.Column('model', sa.String(length=120), nullable=False),
    sa.Column('provider_model', sa.String(length=160), nullable=False),
    sa.Column('prompt_version', sa.String(length=30), nullable=False),
    sa.Column('parser_version', sa.String(length=50), nullable=False),
    sa.Column('paper_hash', sa.String(length=64), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("level IN ('tldr', 'overview', 'structured')", name='ck_summaries_level'),
    sa.CheckConstraint("mode IN ('full_text', 'abstract_only')", name='ck_summaries_mode'),
    sa.ForeignKeyConstraint(['paper_id'], ['saved_papers.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('paper_id', 'level', 'paper_hash', 'provider_model', 'prompt_version', 'parser_version', name='uq_summaries_identity')
    )
    op.create_index(op.f('ix_summaries_paper_id'), 'summaries', ['paper_id'], unique=False)

    op.create_table('jobs',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('project_id', sa.UUID(), nullable=False),
    sa.Column('paper_id', sa.UUID(), nullable=False),
    sa.Column('kind', sa.String(length=20), nullable=False),
    sa.Column('level', sa.String(length=20), nullable=True),
    sa.Column('state', sa.String(length=20), server_default='queued', nullable=False),
    sa.Column('error_code', sa.String(length=50), nullable=True),
    sa.Column('error_message', sa.Text(), nullable=True),
    sa.Column('retryable', sa.Boolean(), server_default='false', nullable=False),
    sa.Column('attempts', sa.Integer(), server_default='0', nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('started_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('finished_at', sa.DateTime(timezone=True), nullable=True),
    sa.CheckConstraint("kind IN ('parse', 'summarize')", name='ck_jobs_kind'),
    sa.CheckConstraint("state IN ('queued', 'running', 'completed', 'failed', 'cancelled')", name='ck_jobs_state'),
    sa.ForeignKeyConstraint(['paper_id'], ['saved_papers.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['project_id'], ['projects.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_jobs_paper_id'), 'jobs', ['paper_id'], unique=False)
    op.create_index(op.f('ix_jobs_user_id'), 'jobs', ['user_id'], unique=False)


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(op.f('ix_jobs_user_id'), table_name='jobs')
    op.drop_index(op.f('ix_jobs_paper_id'), table_name='jobs')
    op.drop_table('jobs')
    op.drop_index(op.f('ix_summaries_paper_id'), table_name='summaries')
    op.drop_table('summaries')
    op.drop_index(op.f('ix_passages_paper_id'), table_name='passages')
    op.drop_table('passages')
    op.drop_index(op.f('ix_paper_files_paper_id'), table_name='paper_files')
    op.drop_table('paper_files')

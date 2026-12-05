"""saved papers

Revision ID: d4a7b2c8f561
Revises: c3f58a1d9e42
Create Date: 2026-12-05 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'd4a7b2c8f561'
down_revision: Union[str, Sequence[str], None] = 'c3f58a1d9e42'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table('saved_papers',
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('project_id', sa.UUID(), nullable=False),
    sa.Column('dedup_key', sa.String(length=200), nullable=False),
    sa.Column('title', sa.Text(), nullable=False),
    sa.Column('authors', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('year', sa.Integer(), nullable=True),
    sa.Column('venue', sa.Text(), nullable=True),
    sa.Column('type', sa.String(length=100), nullable=True),
    sa.Column('language', sa.String(length=50), nullable=True),
    sa.Column('abstract', sa.Text(), nullable=True),
    sa.Column('doi', sa.String(length=300), nullable=True),
    sa.Column('arxiv_id', sa.String(length=100), nullable=True),
    sa.Column('citation_count', sa.Integer(), nullable=True),
    sa.Column('citation_source', sa.String(length=50), nullable=True),
    sa.Column('open_access', sa.Boolean(), nullable=True),
    sa.Column('pdf_url', sa.Text(), nullable=True),
    sa.Column('url', sa.Text(), nullable=True),
    sa.Column('fields', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('kinds', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('field_tags', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('sources', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('status', sa.String(length=20), server_default='metadata_only', nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.CheckConstraint("status IN ('metadata_only', 'pending', 'ready', 'failed')", name='ck_saved_papers_status'),
    sa.CheckConstraint("title ~ '\\S'", name='ck_saved_papers_title_not_blank'),
    sa.ForeignKeyConstraint(['project_id'], ['projects.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('project_id', 'dedup_key', name='uq_saved_papers_project_dedup')
    )
    op.create_index(op.f('ix_saved_papers_project_id'), 'saved_papers', ['project_id'], unique=False)


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(op.f('ix_saved_papers_project_id'), table_name='saved_papers')
    op.drop_table('saved_papers')

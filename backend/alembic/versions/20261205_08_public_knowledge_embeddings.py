"""Link public documents to catalog products and store pgvector embeddings."""

from alembic import op
import sqlalchemy as sa

from app.models.embedding import EmbeddingVector

revision = "20261205_08"
down_revision = "20261205_07"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("knowledge_documents", sa.Column("product_id", sa.Uuid()))
    op.create_foreign_key(
        op.f("fk_knowledge_documents_product_id_store_id"),
        "knowledge_documents", "products", ["product_id", "store_id"], ["id", "store_id"],
        ondelete="RESTRICT",
    )
    op.create_check_constraint(
        op.f("ck_knowledge_documents_product_has_store"),
        "knowledge_documents", "product_id IS NULL OR store_id IS NOT NULL",
    )
    op.add_column("knowledge_chunks", sa.Column("embedding", EmbeddingVector()))
    op.create_index(
        "ix_knowledge_chunks_embedding_cosine", "knowledge_chunks", ["embedding"],
        postgresql_using="hnsw", postgresql_ops={"embedding": "vector_cosine_ops"},
        postgresql_where=sa.text("embedding IS NOT NULL"),
    )


def downgrade():
    op.drop_index("ix_knowledge_chunks_embedding_cosine", table_name="knowledge_chunks")
    op.drop_column("knowledge_chunks", "embedding")
    op.drop_constraint(op.f("ck_knowledge_documents_product_has_store"), "knowledge_documents", type_="check")
    op.drop_constraint(op.f("fk_knowledge_documents_product_id_store_id"), "knowledge_documents", type_="foreignkey")
    op.drop_column("knowledge_documents", "product_id")

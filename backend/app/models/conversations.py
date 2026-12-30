from datetime import datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, MutableRecord, Record
from .embedding import EmbeddingVector


class Conversation(MutableRecord, Base):
    __tablename__ = "conversations"
    __table_args__ = (
        sa.CheckConstraint(
            "conversation_type IN ('ai_shopping', 'store_consultation', 'service_ticket', 'ops_procurement', 'ops_management')",
            name="conversation_type_values",
        ),
        sa.CheckConstraint(
            "status IN ('active', 'closed', 'archived')", name="status_values"
        ),
        sa.UniqueConstraint("langgraph_thread_id"),
        sa.UniqueConstraint("id", "store_id", "buyer_account_id"),
        sa.Index(
            "ix_conversations_buyer_type_last_message",
            "buyer_account_id",
            "conversation_type",
            sa.text("last_message_at DESC"),
        ),
        sa.Index(
            "ix_conversations_store_type_last_message",
            "store_id",
            "conversation_type",
            sa.text("last_message_at DESC"),
        ),
        sa.CheckConstraint(
            "conversation_type <> 'store_consultation' OR (store_id IS NOT NULL AND buyer_account_id IS NOT NULL)",
            name="store_consultation_scope",
        ),
        sa.CheckConstraint(
            "conversation_type <> 'ai_shopping' OR (store_id IS NULL AND buyer_account_id IS NOT NULL)",
            name="ai_shopping_scope",
        ),
        sa.CheckConstraint(
            "conversation_type <> 'ops_procurement' OR "
            "(store_id IS NOT NULL AND employee_account_id IS NOT NULL AND buyer_account_id IS NULL)",
            name="ops_procurement_scope",
        ),
        sa.CheckConstraint(
            "conversation_type <> 'ops_management' OR "
            "(store_id IS NOT NULL AND employee_account_id IS NOT NULL AND buyer_account_id IS NULL)",
            name="ops_management_scope",
        ),
        sa.Index(
            "ix_conversations_management_owner", "employee_account_id", "store_id", "last_message_at", "id",
            postgresql_where=sa.text("conversation_type = 'ops_management'"),
        ),
        sa.Index(
            "ix_conversations_procurement_owner",
            "employee_account_id", "store_id", "created_at",
            postgresql_where=sa.text("conversation_type = 'ops_procurement'"),
        ),
    )

    buyer_account_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("buyer_accounts.id", ondelete="RESTRICT")
    )
    employee_account_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("employee_accounts.id", ondelete="RESTRICT")
    )
    store_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    conversation_type: Mapped[str] = mapped_column(sa.String(32))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="active")
    langgraph_thread_id: Mapped[str | None] = mapped_column(sa.String(128))
    context_json: Mapped[dict[str, Any]] = mapped_column(
        JSONB(), server_default=sa.text("'{}'::jsonb")
    )
    buyer_read_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    last_message_at: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))


class ConversationMessage(Record, Base):
    __tablename__ = "conversation_messages"
    __table_args__ = (
        sa.UniqueConstraint("conversation_id", "client_message_id"),
        sa.CheckConstraint(
            "sender_type IN ('buyer', 'employee', 'ai', 'system')",
            name="sender_type_values",
        ),
        sa.CheckConstraint(
            "message_type IN ('text', 'card', 'event')", name="message_type_values"
        ),
        sa.CheckConstraint(
            "visibility IN ('buyer', 'internal')", name="visibility_values"
        ),
        sa.CheckConstraint(
            "source IN ('ai_draft', 'human', 'human_edited', 'system')",
            name="source_values",
        ),
        sa.Index(
            "ix_conversation_messages_conversation_id_created_at",
            "conversation_id",
            "created_at",
        ),
        sa.Index(
            "ix_conversation_messages_pending_replies", "created_at", "id",
            postgresql_where=sa.text("metadata ->> 'guide_state' IN ('queued', 'running')"),
        ),
        sa.Index(
            "ix_conversation_messages_visibility_created_at", "visibility", "created_at"
        ),
    )

    conversation_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("conversations.id", ondelete="RESTRICT")
    )
    client_message_id: Mapped[str | None] = mapped_column(sa.String(128))
    sender_type: Mapped[str] = mapped_column(sa.String(16))
    sender_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    message_type: Mapped[str] = mapped_column(sa.String(16))
    content: Mapped[str] = mapped_column(sa.Text())
    visibility: Mapped[str] = mapped_column(sa.String(16), server_default="buyer")
    source: Mapped[str] = mapped_column(sa.String(32))
    metadata_json: Mapped[dict[str, Any]] = mapped_column(
        "metadata", JSONB(), server_default=sa.text("'{}'::jsonb")
    )


class KnowledgeDocument(MutableRecord, Base):
    __tablename__ = "knowledge_documents"
    __table_args__ = (
        sa.CheckConstraint(
            "doc_type IN ('product_manual', 'policy', 'faq', 'sop')",
            name="doc_type_values",
        ),
        sa.CheckConstraint(
            "source_type IN ('upload', 'import', 'demo')", name="source_type_values"
        ),
        sa.CheckConstraint(
            "visibility IN ('public', 'internal')", name="visibility_values"
        ),
        sa.CheckConstraint(
            "status IN ('draft', 'active', 'expired', 'disabled')", name="status_values"
        ),
        sa.Index(
            "ix_knowledge_documents_store_id_doc_type_status",
            "store_id",
            "doc_type",
            "status",
        ),
        sa.Index("ix_knowledge_documents_visibility_status", "visibility", "status"),
        sa.Index(
            "uq_knowledge_documents_source_version",
            "store_id",
            "source_type",
            "source_uri",
            "version",
            unique=True,
            postgresql_where=sa.text("source_uri IS NOT NULL"),
            postgresql_nulls_not_distinct=True,
        ),
        sa.CheckConstraint("effective_to > effective_from", name="effective_period"),
        sa.ForeignKeyConstraint(
            ("product_id", "store_id"), ("products.id", "products.store_id"), ondelete="RESTRICT",
        ),
        sa.CheckConstraint("product_id IS NULL OR store_id IS NOT NULL", name="product_has_store"),
    )

    store_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    product_id: Mapped[UUID | None] = mapped_column(sa.Uuid())
    title: Mapped[str] = mapped_column(sa.String(200))
    doc_type: Mapped[str] = mapped_column(sa.String(32))
    source_type: Mapped[str] = mapped_column(sa.String(32))
    source_uri: Mapped[str | None] = mapped_column(sa.Text())
    version: Mapped[str] = mapped_column(sa.String(32))
    visibility: Mapped[str] = mapped_column(sa.String(16))
    status: Mapped[str] = mapped_column(sa.String(32), server_default="draft")
    effective_from: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    effective_to: Mapped[datetime | None] = mapped_column(sa.DateTime(timezone=True))
    checksum: Mapped[str | None] = mapped_column(sa.String(64))


class KnowledgeChunk(MutableRecord, Base):
    __tablename__ = "knowledge_chunks"
    __table_args__ = (
        sa.CheckConstraint(
            "visibility IN ('public', 'internal')", name="visibility_values"
        ),
        sa.UniqueConstraint(
            "document_id",
            "chunk_index",
            "embedding_version",
            postgresql_nulls_not_distinct=True,
        ),
        sa.CheckConstraint("chunk_index >= 0", name="chunk_index_nonnegative"),
        sa.CheckConstraint("token_count >= 0", name="token_count_nonnegative"),
        sa.Index(
            "ix_knowledge_chunks_embedding_cosine", "embedding", postgresql_using="hnsw",
            postgresql_ops={"embedding": "vector_cosine_ops"},
            postgresql_where=sa.text("embedding IS NOT NULL"),
        ),
    )

    document_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("knowledge_documents.id", ondelete="RESTRICT")
    )
    store_id: Mapped[UUID | None] = mapped_column(
        sa.Uuid(), sa.ForeignKey("stores.id", ondelete="RESTRICT")
    )
    chunk_index: Mapped[int] = mapped_column(sa.Integer())
    content: Mapped[str] = mapped_column(sa.Text())
    token_count: Mapped[int | None] = mapped_column(sa.Integer())
    embedding: Mapped[str | None] = mapped_column(EmbeddingVector())
    embedding_model: Mapped[str | None] = mapped_column(sa.String(64))
    embedding_version: Mapped[str | None] = mapped_column(sa.String(32))
    metadata_json: Mapped[dict[str, Any]] = mapped_column(
        "metadata", JSONB(), server_default=sa.text("'{}'::jsonb")
    )
    visibility: Mapped[str] = mapped_column(sa.String(16))


class MessageCitation(Record, Base):
    __tablename__ = "message_citations"
    __table_args__ = (
        sa.UniqueConstraint("message_id", "chunk_id"),
        sa.Index("ix_message_citations_chunk_id", "chunk_id"),
    )

    message_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("conversation_messages.id", ondelete="CASCADE")
    )
    chunk_id: Mapped[UUID] = mapped_column(
        sa.Uuid(), sa.ForeignKey("knowledge_chunks.id", ondelete="RESTRICT")
    )
    rank: Mapped[int | None] = mapped_column(sa.Integer())
    score: Mapped[Decimal | None] = mapped_column(sa.Numeric(8, 6))
    quote: Mapped[str | None] = mapped_column(sa.Text())

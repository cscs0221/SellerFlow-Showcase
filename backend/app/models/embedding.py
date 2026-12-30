import sqlalchemy as sa
from sqlalchemy.dialects.postgresql.base import ischema_names

EMBEDDING_DIMENSIONS = 1024


class EmbeddingVector(sa.types.UserDefinedType):
    """The pgvector type used by the local Qwen knowledge index."""

    cache_ok = True

    def __init__(self, dimensions=EMBEDDING_DIMENSIONS):
        self.dimensions = int(dimensions)

    def get_col_spec(self, **kw):
        return f"vector({self.dimensions})"

    def bind_expression(self, bindvalue):
        return sa.cast(bindvalue, self)


# Keep PostgreSQL reflection usable for Alembic and schema verification.
ischema_names["vector"] = EmbeddingVector

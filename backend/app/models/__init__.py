"""Load all model classes into the Alembic metadata."""

from . import (
    accounts,
    after_sales,
    auth,
    catalog,
    commerce,
    conversations,
    logistics,
    operations,
    procurement,
)
from .base import Base

__all__ = [
    "Base",
    "accounts",
    "after_sales",
    "auth",
    "catalog",
    "commerce",
    "conversations",
    "logistics",
    "operations",
    "procurement",
]

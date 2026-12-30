import os
from collections.abc import Iterator

import pytest
from sqlalchemy.engine import Connection

from app.core.database import get_engine


@pytest.fixture
def connection() -> Iterator[Connection]:
    if os.environ.get("SELLERFLOW_DB_TESTS") != "1":
        pytest.skip("Set SELLERFLOW_DB_TESTS=1 to run against a development database")
    with get_engine().connect() as conn:
        transaction = conn.begin()
        try:
            yield conn
        finally:
            transaction.rollback()

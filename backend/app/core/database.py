import os
from collections.abc import Iterator
from functools import lru_cache

from sqlalchemy import create_engine
from sqlalchemy.engine import URL, Engine, make_url
from sqlalchemy.exc import ArgumentError
from sqlalchemy.orm import Session, sessionmaker


def database_url() -> URL:
    configured = os.environ.get("DATABASE_URL")
    if configured:
        try:
            url = make_url(configured)
        except (ArgumentError, ValueError):
            raise ValueError("DATABASE_URL is invalid") from None
        if url.drivername != "postgresql+psycopg":
            if url.drivername == "postgresql":
                url = url.set(drivername="postgresql+psycopg")
            else:
                raise ValueError("DATABASE_URL must use PostgreSQL with psycopg")
        return url

    password = os.environ.get("POSTGRES_PASSWORD")
    if not password:
        raise ValueError(
            "Set DATABASE_URL or POSTGRES_PASSWORD for the development database"
        )
    return URL.create(
        "postgresql+psycopg",
        username=os.environ.get("POSTGRES_USER", "sellerflow"),
        password=password,
        host=os.environ.get("POSTGRES_HOST", "127.0.0.1"),
        port=int(os.environ.get("POSTGRES_PORT", "55432")),
        database=os.environ.get("POSTGRES_DB", "sellerflow"),
    )


@lru_cache(maxsize=1)
def get_engine() -> Engine:
    return create_engine(
        database_url(),
        pool_pre_ping=True,
        hide_parameters=True,
        connect_args={"options": "-c timezone=UTC"},
    )


@lru_cache(maxsize=1)
def get_session_factory() -> sessionmaker[Session]:
    return sessionmaker(get_engine(), expire_on_commit=False)


def get_session() -> Iterator[Session]:
    # The service owns its transaction boundary. Closing the session rolls back
    # any transaction the caller left open.
    with get_session_factory()() as session:
        yield session

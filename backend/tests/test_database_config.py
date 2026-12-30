import pytest

from app.core.database import database_url


def test_environment_fields_support_password_characters(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("POSTGRES_PASSWORD", "test-value@:/?#")
    monkeypatch.setenv("POSTGRES_PORT", "55432")
    monkeypatch.setenv("POSTGRES_DB", "sellerflow")
    url = database_url()
    assert url.drivername == "postgresql+psycopg"
    assert url.password == "test-value@:/?#"
    assert url.database == "sellerflow"
    assert url.port == 55432
    assert url.password not in str(url)


def test_rejects_non_postgresql_configuration(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "sqlite:///sellerflow.db")
    with pytest.raises(ValueError, match="must use PostgreSQL"):
        database_url()

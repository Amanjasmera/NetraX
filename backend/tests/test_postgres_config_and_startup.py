import sys
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from sqlalchemy import inspect

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import app.database as db_module
from app.api.routes_auth import login
from app.api.routes_doctor_portal import get_doctor_portal_stats
from app.api.routes_health import health_check
from app.core.auth import get_current_user_from_token, require_doctor
from app.main import app, lifespan
from app.models import UserLoginRequest


def _run_lifespan_startup_sync(fastapi_app):
    """Drives an async lifespan context manager's startup & shutdown without socketpair/event-loop."""
    ctx = lifespan(fastapi_app)
    enter_coro = ctx.__aenter__()
    try:
        enter_coro.send(None)
    except StopIteration:
        pass
    return ctx


def test_database_url_resolution_and_sqlite_fallback(monkeypatch):
    """Verifies DATABASE_URL resolution, postgres:// normalization, and safe SQLite fallback."""
    monkeypatch.setenv("DATABASE_URL", "postgres://netrax_user:netrax_pass@127.0.0.1:5432/netrax_db")
    assert db_module.resolve_database_url() == "postgresql://netrax_user:netrax_pass@127.0.0.1:5432/netrax_db"

    monkeypatch.setenv("DATABASE_URL", "  'postgresql://netrax_user:secret@127.0.0.1:5432/netrax_db'  ")
    assert db_module.resolve_database_url() == "postgresql://netrax_user:secret@127.0.0.1:5432/netrax_db"

    monkeypatch.setenv("DATABASE_URL", "")
    fallback_url = db_module.resolve_database_url()
    assert fallback_url.startswith("sqlite:///")
    assert fallback_url.endswith("retinal_screening.db")


def test_postgresql_engine_pooling_configuration(monkeypatch):
    """Verifies PostgreSQL engine configures pool_pre_ping and pool sizing when DATABASE_URL is PostgreSQL."""
    monkeypatch.setenv("DB_POOL_SIZE", "12")
    monkeypatch.setenv("DB_MAX_OVERFLOW", "24")

    captured_calls = []

    def fake_create_engine(url, **kwargs):
        captured_calls.append((url, kwargs))
        return object()

    with patch.object(db_module, "create_engine", side_effect=fake_create_engine):
        db_module.create_configured_engine("postgresql://netrax_user:netrax_pass@127.0.0.1:5432/netrax_db")

    assert len(captured_calls) == 1
    url, kwargs = captured_calls[0]
    assert url in {
        "postgresql://netrax_user:netrax_pass@127.0.0.1:5432/netrax_db",
        "postgresql+psycopg2://netrax_user:netrax_pass@127.0.0.1:5432/netrax_db",
    }
    assert kwargs["pool_pre_ping"] is True
    assert kwargs["pool_size"] == 12
    assert kwargs["max_overflow"] == 24
    assert kwargs["pool_recycle"] == 1800


def test_app_lifespan_initializes_tables_and_role_workflows():
    """Verifies startup lifespan initializes all tables, seeds user/doctor roles, and serves health & RBAC endpoints."""
    ctx = _run_lifespan_startup_sync(app)
    try:
        inspector = inspect(db_module.engine)
        tables = set(inspector.get_table_names())
        expected_tables = {
            "users",
            "patients",
            "screenings",
            "lesions",
            "doctor_reviews",
            "active_learning_logs",
            "predictions",
            "audit_logs",
            "clinic_devices",
        }
        assert expected_tables.issubset(tables)

        health_data = health_check()
        assert health_data["database"]["connected"] is True
        assert health_data["database"]["dialect"] in {"sqlite", "postgresql"}

        db = db_module.SessionLocal()
        try:
            # General user login is disabled (403 Forbidden), and require_doctor restricts non-doctor users
            with pytest.raises(HTTPException) as login_exc:
                login(UserLoginRequest(email="user@netrax.ai", password="user123"), db=db)
            assert login_exc.value.status_code == 403

            from app.models import User as UserModel
            user_obj = db.query(UserModel).filter(UserModel.username == "user").first()
            assert user_obj is not None

            with pytest.raises(HTTPException) as exc_info:
                require_doctor(current_user=user_obj)
            assert exc_info.value.status_code == 403

            # Seeded doctor login & doctor portal access
            doc_login = login(UserLoginRequest(email="doctor@netrax.ai", password="doctor123"), db=db)
            assert doc_login.role == "doctor"
            doc_obj = get_current_user_from_token(doc_login.access_token, db)
            assert doc_obj is not None

            verified_doc = require_doctor(current_user=doc_obj)
            stats = get_doctor_portal_stats(current_user=verified_doc, db=db)
            assert stats.total_screenings >= 0
        finally:
            db.close()
    finally:
        exit_coro = ctx.__aexit__(None, None, None)
        try:
            exit_coro.send(None)
        except StopIteration:
            pass

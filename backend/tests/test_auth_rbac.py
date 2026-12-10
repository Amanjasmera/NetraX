import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

import uuid
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.main import app
from app.database import SessionLocal, init_db
from app.models import (
    User,
    UserLoginRequest,
    UserProfileUpdateRequest,
    DoctorReviewCreate,
)
from app.core.auth import (
    hash_password,
    verify_password,
    create_access_token,
    verify_access_token,
    seed_default_users,
)
from app.api.routes_auth import (
    login,
    get_current_user_profile,
    get_roles,
    update_user_profile,
)
from app.api.routes_doctor import submit_doctor_review


@pytest.fixture(scope="module")
def db_session():
    init_db()
    db = SessionLocal()
    seed_default_users(db)
    yield db
    db.close()


def test_password_hashing():
    raw_pass = "SecureRetina#2026"
    hashed = hash_password(raw_pass)
    assert hashed != raw_pass
    assert verify_password(raw_pass, hashed) is True
    assert verify_password("wrong_password", hashed) is False


def test_roles_listing_doctor_only():
    roles = get_roles()
    role_names = [r["role"] for r in roles]
    assert role_names == ["Doctor"]
    assert roles[0]["can_review"] is True


def test_seed_default_doctor_user(db_session):
    doctor = db_session.query(User).filter(User.username == "doctor").first()
    assert doctor is not None
    assert doctor.role == "Doctor"
    assert verify_password("doctor123", doctor.hashed_password) is True


def test_login_doctor_succeeds(db_session):
    req = UserLoginRequest(username="doctor", password="doctor123")
    res = login(req, db=db_session)
    assert res.user.role == "Doctor"
    assert res.user.username == "doctor"
    assert res.token is not None

    payload = verify_access_token(res.token)
    assert payload is not None
    assert payload["role"] == "Doctor"


def test_general_user_login_and_public_signup_disabled(db_session):
    with pytest.raises(HTTPException) as exc_info:
        login(UserLoginRequest(username="user", password="user123"), db=db_session)
    assert exc_info.value.status_code == 403
    assert "disabled" in exc_info.value.detail.lower()

    with pytest.raises(HTTPException) as role_exc:
        login(UserLoginRequest(username="doctor", password="doctor123", role="user"), db=db_session)
    assert role_exc.value.status_code == 403

    with TestClient(app) as client:
        assert client.post("/api/v1/auth/register", json={}).status_code in (404, 405)
        assert client.post("/api/v1/auth/demo-switch?role=User").status_code in (404, 405)
        res = client.post("/api/v1/auth/login", json={"email": "user@netrax.ai", "password": "user123"})
        assert res.status_code == 403


def test_login_invalid_password(db_session):
    req = UserLoginRequest(username="doctor", password="incorrectpassword")
    with pytest.raises(HTTPException) as exc_info:
        login(req, db=db_session)
    assert exc_info.value.status_code == 401


def test_get_current_user_profile(db_session):
    login_res = login(UserLoginRequest(username="doctor", password="doctor123"), db=db_session)
    profile = get_current_user_profile(authorization=f"Bearer {login_res.token}", db=db_session)
    assert profile.username == "doctor"
    assert profile.role == "Doctor"


def test_doctor_review_rbac_enforcement(db_session):
    user_obj = db_session.query(User).filter(User.username == "user").first()
    assert user_obj is not None
    user_token = create_access_token(user_id=user_obj.id, role="User")

    rev_req = DoctorReviewCreate(
        doctor_name="Standard User",
        confirmed_grade=2,
        referral_recommendation="Refer to retina specialist",
    )

    with pytest.raises(HTTPException) as exc_info:
        submit_doctor_review(
            screening_id="nonexistent_id",
            review_data=rev_req,
            authorization=f"Bearer {user_token}",
            db=db_session,
        )
    assert exc_info.value.status_code == 403
    assert "Doctor privileges required" in exc_info.value.detail


def test_update_doctor_profile_in_database(db_session):
    uid = uuid.uuid4().hex[:6]
    doc_user = User(
        username=f"upd_{uid}",
        email=f"upd_{uid}@hospital.org",
        password_hash=hash_password("oldPassword123"),
        full_name="Initial Name",
        role="Doctor",
        license_id="MCI-OLD",
        license_number="MCI-OLD",
        is_verified=True,
    )
    db_session.add(doc_user)
    db_session.commit()
    db_session.refresh(doc_user)

    token = create_access_token(user_id=doc_user.id, role=doc_user.role)

    upd_req = UserProfileUpdateRequest(
        full_name="Dr. Updated Name, MD",
        license_number="MCI-NEW-9999",
        current_password="oldPassword123",
        new_password="newPassword456",
    )
    upd_res = update_user_profile(upd_req, authorization=f"Bearer {token}", db=db_session)
    assert upd_res.user.full_name == "Dr. Updated Name, MD"
    assert upd_res.user.license_number == "MCI-NEW-9999"

    db_user = db_session.query(User).filter(User.username == f"upd_{uid}").first()
    assert db_user.full_name == "Dr. Updated Name, MD"
    assert verify_password("newPassword456", db_user.hashed_password) is True

    # Role downgrade to User is rejected
    with pytest.raises(HTTPException) as role_exc:
        update_user_profile(
            UserProfileUpdateRequest(role="user"),
            authorization=f"Bearer {upd_res.token}",
            db=db_session,
        )
    assert role_exc.value.status_code == 403

    # Password update fails if current password is wrong
    with pytest.raises(HTTPException) as exc_info:
        update_user_profile(
            UserProfileUpdateRequest(
                current_password="wrongOldPassword",
                new_password="anotherPassword",
            ),
            authorization=f"Bearer {upd_res.token}",
            db=db_session,
        )
    assert exc_info.value.status_code == 400
    assert "Current password is incorrect" in exc_info.value.detail

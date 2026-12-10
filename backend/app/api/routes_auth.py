from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Header, status
from sqlalchemy.orm import Session
from sqlalchemy import or_

from app.database import get_db
from app.models import (
    User,
    UserLoginRequest,
    UserProfileUpdateRequest,
    UserResponse,
    AuthResponse,
)
from app.core.auth import (
    hash_password,
    verify_password,
    create_access_token,
    get_current_user_from_token,
    seed_default_users,
)

router = APIRouter(prefix="/auth", tags=["Authentication & RBAC"])

ALLOWED_DOCTOR_ROLES = {"doctor", "clinician", "admin"}


@router.post(
    "/login",
    response_model=AuthResponse,
    status_code=status.HTTP_200_OK,
    summary="Doctor Authentication & JWT Token Issue",
)
def login(req: UserLoginRequest, db: Session = Depends(get_db)):
    """
    Authenticates authorized Doctor / Clinic credentials by email or username.
    General public user login is disabled.
    """
    seed_default_users(db)

    identifier = (req.email or req.username or "").strip()
    if not identifier:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Email or username is required.",
        )

    if req.role and req.role.strip().lower() not in ALLOWED_DOCTOR_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="General user login is disabled. Only authorized Doctor login is permitted.",
        )

    user = db.query(User).filter(
        or_(
            User.username == identifier,
            User.email == identifier.lower(),
        )
    ).first()

    if not user or not verify_password(req.password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid doctor credentials. Please verify your email/username and password.",
        )

    if (user.role or "").strip().lower() not in ALLOWED_DOCTOR_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="General user login is disabled. Please sign in with an authorized Doctor account.",
        )

    token = create_access_token(user_id=user.id, role=user.role)
    user_resp = UserResponse.from_orm(user)

    return AuthResponse(
        access_token=token,
        token=token,
        token_type="bearer",
        role=user.role.lower(),
        full_name=user.full_name,
        user=user_resp,
    )


@router.get(
    "/me",
    response_model=UserResponse,
    status_code=status.HTTP_200_OK,
    summary="Get Authenticated Doctor Profile",
)
def get_current_user_profile(
    authorization: Optional[str] = Header(None),
    db: Session = Depends(get_db),
):
    """
    Retrieves the authenticated doctor's profile from their Bearer token.
    """
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid Authorization header.",
        )

    token = authorization.split("Bearer ", 1)[1].strip()
    user = get_current_user_from_token(token, db)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session expired or invalid token. Please log in again.",
        )

    if (user.role or "").strip().lower() not in ALLOWED_DOCTOR_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access restricted to authorized Doctor accounts.",
        )

    return UserResponse.from_orm(user)


@router.put(
    "/profile",
    response_model=AuthResponse,
    status_code=status.HTTP_200_OK,
    summary="Update Authenticated Doctor Profile in Database",
)
def update_user_profile(
    req: UserProfileUpdateRequest,
    authorization: Optional[str] = Header(None),
    db: Session = Depends(get_db),
):
    """
    Updates the authenticated doctor's personal details, license, or password.
    """
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required: Missing or invalid Authorization header.",
        )

    token = authorization.split("Bearer ", 1)[1].strip()
    user = get_current_user_from_token(token, db)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session expired or invalid token. Please log in again.",
        )

    if (user.role or "").strip().lower() not in ALLOWED_DOCTOR_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access restricted to authorized Doctor accounts.",
        )

    if req.full_name is not None and req.full_name.strip():
        user.full_name = req.full_name.strip()

    if req.email is not None and req.email.strip():
        new_email = req.email.strip().lower()
        if new_email != user.email:
            existing = db.query(User).filter(User.email == new_email, User.id != user.id).first()
            if existing:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="This email address is already registered to another account.",
                )
            user.email = new_email

    if req.role is not None and req.role.strip():
        new_role = req.role.strip().lower()
        if new_role not in ALLOWED_DOCTOR_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only authorized Doctor / Clinic roles are supported.",
            )
        role_map = {
            "doctor": "Doctor",
            "clinician": "Doctor",
            "admin": "admin",
        }
        user.role = role_map[new_role]

    license_val = req.license_id or req.license_number
    if license_val is not None:
        user.license_id = license_val.strip() if license_val.strip() else None
        user.license_number = license_val.strip() if license_val.strip() else None

    if req.new_password is not None and req.new_password.strip():
        if not req.current_password or not verify_password(req.current_password, user.hashed_password):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Current password is incorrect. Please verify your current password to set a new one.",
            )
        user.password_hash = hash_password(req.new_password.strip())

    db.commit()
    db.refresh(user)

    new_token = create_access_token(user_id=user.id, role=user.role)
    user_resp = UserResponse.from_orm(user)
    return AuthResponse(
        access_token=new_token,
        token=new_token,
        token_type="bearer",
        role=user.role.lower(),
        full_name=user.full_name,
        user=user_resp,
    )


@router.get(
    "/roles",
    summary="List Supported Clinical Role",
)
def get_roles():
    """Returns authorized Doctor / Clinic portal access info."""
    return [
        {
            "role": "Doctor",
            "name": "Ophthalmologist / Clinician",
            "description": "Full access to Reception Desk, Doctor Cabin review queue, grade overrides, and Follow-Up reminders.",
            "can_review": True,
        }
    ]

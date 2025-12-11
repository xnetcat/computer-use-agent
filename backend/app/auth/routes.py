from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, EmailStr

from .jwt import hash_password, verify_password, create_access_token
from ..database import db

router = APIRouter()


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


class UserResponse(BaseModel):
    id: str
    email: str
    max_sessions: int


@router.post("/register", response_model=TokenResponse)
async def register(request: RegisterRequest):
    """Register a new user."""
    # Check if user already exists
    existing = await db.user.find_unique(where={"email": request.email})
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Email already registered",
        )
    
    # Create user
    user = await db.user.create(
        data={
            "email": request.email,
            "passwordHash": hash_password(request.password),
        }
    )
    
    # Generate token
    token = create_access_token(data={"sub": user.id})
    return TokenResponse(access_token=token)


@router.post("/login", response_model=TokenResponse)
async def login(request: LoginRequest):
    """Login and get access token."""
    user = await db.user.find_unique(where={"email": request.email})
    
    if not user or not verify_password(request.password, user.passwordHash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )
    
    token = create_access_token(data={"sub": user.id})
    return TokenResponse(access_token=token)





# We need to redefine with the dependency properly
from .dependencies import get_current_user
from fastapi import Depends


@router.get("/me", response_model=UserResponse, name="get_current_user_info")
async def get_current_user_info(user=Depends(get_current_user)):
    """Get current user info."""
    return UserResponse(
        id=user.id,
        email=user.email,
        max_sessions=user.maxSessions,
    )

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from typing import Any, cast
from ..database import db
from prisma.models import User
from prisma import Json
from ..auth import get_current_user

router = APIRouter()

class SettingsUpdate(BaseModel):
    theme: str | None = None
    default_keep_alive: bool | None = None
    timeout_minutes: int | None = None

@router.get("", response_model=dict)
async def get_settings(user: User = Depends(get_current_user)):
    """Get global/user settings."""
    config_key = f"user_settings_{user.id}"
    settings = await db.config.find_unique(where={"key": config_key})
    
    defaults = {
        "theme": "system",
        "default_keep_alive": True,
        "timeout_minutes": 10
    }
    
    if settings:
        # settings.value is typed as Json, treat as dict
        val = cast(dict[str, Any], settings.value) # type: ignore
        return {**defaults, **val}
    return defaults

@router.post("", response_model=dict)
async def update_settings(
    settings: SettingsUpdate,
    user: User = Depends(get_current_user)
):
    """Update user settings."""
    config_key = f"user_settings_{user.id}"
    
    current = await db.config.find_unique(where={"key": config_key})
    
    current_val: dict[str, Any]
    if current and current.value is not None:
        current_val = cast(dict[str, Any], current.value) # type: ignore
    else:
        current_val = {
            "theme": "system",
            "default_keep_alive": True,
            "timeout_minutes": 10
        }
    
    # Update provided fields
    if settings.theme is not None:
        current_val["theme"] = settings.theme
    if settings.default_keep_alive is not None:
        current_val["default_keep_alive"] = settings.default_keep_alive
    if settings.timeout_minutes is not None:
        current_val["timeout_minutes"] = settings.timeout_minutes
        
    await db.config.upsert(
        where={"key": config_key},
        data={
            "create": {"key": config_key, "value": Json(current_val)},
            "update": {"value": Json(current_val)}
        }
    )
    
    return current_val

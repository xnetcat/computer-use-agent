from fastapi import Depends, HTTPException, status, Request
from typing import Optional
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials

from .jwt import decode_token
from ..database import db

security = HTTPBearer(auto_error=False)


async def get_current_user(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security),
):
    """Get the current authenticated user from the JWT token."""
    token = None
    if credentials:
        token = credentials.credentials
    elif request.query_params.get("token"):
        token = request.query_params.get("token")
    
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated",
        )

    payload = decode_token(token)
    user_id = payload.get("sub")
    
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token payload",
        )
    
    user = await db.user.find_unique(where={"id": user_id})
    
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found",
        )
    
    return user


from fastapi import WebSocket, status as status_code

async def get_current_user_ws(
    websocket: WebSocket,
):
    """Get the current authenticated user from the JWT token in query params."""
    token = websocket.query_params.get("token")
    
    if not token:
        # We can't use HTTPException inside a websocket dependency context effectively before accept
        # But we can simpler raise a normal exception or let it fail?
        # Standard practice is to check query params early.
        # However, FastAPI's way to handle this in dependency is to return None or raise.
        # If we raise HTTPException, FastAPI will try to return JSON response which fails for WS upgrade.
        # We'll rely on the caller to handle exception or use the WebSocketException
        from starlette.websockets import WebSocketDisconnect
        raise WebSocketDisconnect(code=status_code.WS_1008_POLICY_VIOLATION)

    try:
        payload = decode_token(token)
        user_id = payload.get("sub")
        if not user_id:
             raise Exception("Invalid payload")
             
        user = await db.user.find_unique(where={"id": user_id})
        if not user:
            raise Exception("User not found")
            
        return user
    except Exception:
        from starlette.websockets import WebSocketDisconnect
        raise WebSocketDisconnect(code=status_code.WS_1008_POLICY_VIOLATION)

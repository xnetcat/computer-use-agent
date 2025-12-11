from pydantic import BaseModel
from datetime import datetime
from typing import Optional, Any


class SessionCreate(BaseModel):
    title: Optional[str] = None
    from_session_id: Optional[str] = None


class SessionResponse(BaseModel):
    id: str
    title: Optional[str]
    status: str
    container_id: Optional[str]
    vnc_port: Optional[int]
    novnc_port: Optional[int]
    vnc_url: Optional[str] = None
    novnc_url: Optional[str] = None
    # agent_port is intentionally excluded - agent API is not directly accessible
    created_at: datetime
    updated_at: datetime
    last_active_at: datetime
    is_keep_alive: bool

    class Config:
        from_attributes = True


class SessionListResponse(BaseModel):
    sessions: list[SessionResponse]
    total: int


class MessageCreate(BaseModel):
    content: str


class MessageResponse(BaseModel):
    id: str
    session_id: str
    role: str
    content: Any
    metadata: Optional[Any]
    created_at: datetime

    class Config:
        from_attributes = True


class MessageListResponse(BaseModel):
    messages: list[MessageResponse]
    total: int


class StreamEvent(BaseModel):
    """SSE event types for real-time streaming."""
    type: str  # session_started, thinking, text, tool_use, tool_result, error, complete
    data: Any

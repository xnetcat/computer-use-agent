from fastapi import APIRouter, HTTPException, status, Depends
from fastapi.responses import StreamingResponse
from sse_starlette.sse import EventSourceResponse
from typing import AsyncGenerator, Dict, Set, Optional
import asyncio
import json
import logging

from ..database import db
from ..auth.dependencies import get_current_user
from ..models.schemas import MessageCreate, MessageResponse, MessageListResponse
from ..services.cleanup import cleanup_session
from ..config import get_settings
from ..logging_config import get_logger

router = APIRouter()
logger = get_logger(__name__)
settings = get_settings()

# Track active SSE streams and message queues per session
_active_streams: Dict[str, asyncio.Queue] = {}
_message_events: Dict[str, asyncio.Event] = {}


def _message_to_response(message) -> MessageResponse:
    """Convert Prisma message to response model."""
    return MessageResponse(
        id=message.id,
        session_id=message.sessionId,
        role=message.role,
        content=message.content,
        metadata=message.metadata,
        created_at=message.createdAt,
    )


@router.get("/{session_id}/messages", response_model=MessageListResponse)
async def list_messages(
    session_id: str,
    skip: int = 0,
    limit: int = 100,
    user=Depends(get_current_user),
):
    """Get all messages for a session."""
    # Verify session belongs to user
    session = await db.session.find_first(
        where={"id": session_id, "userId": user.id}
    )
    
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Session not found",
        )
    
    messages = await db.message.find_many(
        where={"sessionId": session_id},
        order={"createdAt": "asc"},
        skip=skip,
        take=limit,
    )
    
    total = await db.message.count(where={"sessionId": session_id})
    
    return MessageListResponse(
        messages=[_message_to_response(m) for m in messages],
        total=total,
    )


from prisma import Json

from ..services.agent_service import agent_service

@router.post("/{session_id}/messages", response_model=MessageResponse, status_code=status.HTTP_201_CREATED)
async def create_message(
    session_id: str,
    request: MessageCreate,
    user=Depends(get_current_user),
):
    """Send a user message to the session."""
    # Verify session belongs to user and is active
    session = await db.session.find_first(
        where={"id": session_id, "userId": user.id}
    )
    
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Session not found",
        )
    
    if session.status != "ACTIVE":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Session is not active (status: {session.status})",
        )
    
    # Save user message
    from prisma.enums import MessageRole
    
    message = await db.message.create(
        data={
            "sessionId": session_id,
            "role": MessageRole.USER,
            "content": Json({"type": "text", "text": request.content}),
        }
    )
    
    logger.info(f"User message added to session {session_id}")

    from datetime import datetime, timezone
    # Update session activity
    await db.session.update(
        where={"id": session_id},
        data={"lastActiveAt": datetime.now(timezone.utc)}
    )
    
    # Broadcast User Message to all listeners (for other tabs/clients)
    msg_resp = _message_to_response(message)
    msg_dict = msg_resp.dict()
    msg_dict["created_at"] = msg_dict["created_at"].isoformat()
    
    await agent_service.broadcast(session_id, {
        "type": "message",
        "data": msg_dict
    })

    # Trigger Agent Execution (detached)
    await agent_service.process_message(session_id, request.content)
    
    return msg_resp


@router.get("/{session_id}/stream")
async def stream_session(
    session_id: str,
    user=Depends(get_current_user),
):
    """SSE endpoint for real-time agent updates."""
    # Verify session belongs to user
    session = await db.session.find_first(
        where={"id": session_id, "userId": user.id}
    )
    
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Session not found",
        )
    
    async def event_generator() -> AsyncGenerator[dict, None]:
        """Generate SSE events for agent activity."""
        try:
            # Initial connection event
            yield {
                "event": "message",
                "data": json.dumps({
                    "type": "connected",
                    "data": {
                        "session_id": session_id,
                        "vnc_port": session.vncPort,
                        "novnc_port": session.containerPort,
                    }
                })
            }
            
            # 1. Send Conversation History
            all_messages = await db.message.find_many(
                where={"sessionId": session_id},
                order={"createdAt": "asc"}, # Send in chronological order
            )
            
            history_data = [_message_to_response(m).dict() for m in all_messages]
            # Convert datetime objects to string for JSON serialization
            for msg in history_data:
                msg["created_at"] = msg["created_at"].isoformat()
            
            yield {
                "event": "message",
                "data": json.dumps({
                    "type": "history",
                    "data": history_data
                })
            }
            
            # 2. Subscribe to AgentService for real-time events
            # This returns an async generator yielding events from the queue
            # It includes any buffered events if the agent is already running
            async for event in agent_service.subscribe(session_id):
                # Check for special internal events if any?
                # agent_service mainly yields: text, tool_use, tool_result, message (completed), error
                
                # Wrap in standard SSE format
                # event is already a dict like {"type": "text", "data": ...} or {"type": "message", "data": ...}
                
                yield {
                    "event": "message",
                    "data": json.dumps(event)
                }
                
        except asyncio.CancelledError:
            logger.info(f"SSE stream cancelled for session {session_id}")
            raise
        except Exception as e:
            logger.error(f"SSE stream error for session {session_id}: {e}", exc_info=True)
            yield {
                "event": "message",
                "data": json.dumps({
                    "type": "error",
                    "data": {"message": str(e)}
                })
            }
    
    return EventSourceResponse(event_generator())

async def delayed_cleanup(session_id: str, delay: int = 60):
    """Wait for delay seconds, then cleanup if not reconnected."""
    # This is a naive implementation. A better one would check if a new connection 
    # was established for the same session.
    # For now, we'll just wait and cleanup.
    logger.info(f"Scheduling cleanup for session {session_id} in {delay}s")
    await asyncio.sleep(delay)
    # Check if session is still active (and maybe if user reconnected? 
    # We don't have easy way to check active connections here without shared state)
    # But if the requirement is "cleanup after user disconnects", this is a start.
    # Ideally we'd check if there are any active SSE connections.
    await cleanup_session(session_id)

"""
Messages API routes.
Handles message CRUD and SSE streaming for real-time agent updates.
"""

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
from ..agent.wrapper import AgentWrapper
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
    
    # Signal that a new message is available for processing
    if session_id in _message_events:
        _message_events[session_id].set()
        # Reset the event for next message
        _message_events[session_id].clear()
    
    return _message_to_response(message)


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
    
    # Initialize message event for this session if not exists
    if session_id not in _message_events:
        _message_events[session_id] = asyncio.Event()
    
    async def event_generator() -> AsyncGenerator[dict, None]:
        """Generate SSE events for agent activity."""
        agent = AgentWrapper(session_id=session_id, db=db)
        last_processed_message_id: Optional[str] = None
        
        try:
            # Initial connection event
            yield {
                "event": "connected",
                "data": {
                    "session_id": session_id,
                    "vnc_port": session.vncPort,
                    "novnc_port": session.containerPort,
                },
            }
            
            # Get all existing messages to find the last one
            all_messages = await db.message.find_many(
                where={"sessionId": session_id},
                order={"createdAt": "desc"},
            )
            if all_messages:
                last_processed_message_id = all_messages[0].id
            
            # Main loop: wait for new messages and process them
            while True:
                # Wait for new message event or timeout
                try:
                    await asyncio.wait_for(_message_events[session_id].wait(), timeout=1.0)
                except asyncio.TimeoutError:
                    # Timeout - check session status
                    session_check = await db.session.find_unique(where={"id": session_id})
                    if not session_check or session_check.status not in ["ACTIVE", "STARTING"]:
                        yield {
                            "event": "session_ended",
                            "data": {"status": session_check.status if session_check else "unknown"},
                        }
                        break
                    continue
                
                # Get all messages to find new ones (in chronological order)
                all_messages = await db.message.find_many(
                    where={"sessionId": session_id},
                    order={"createdAt": "asc"},
                )
                
                # Process new USER messages that haven't been processed yet
                # Find messages after the last processed one
                process_next = last_processed_message_id is None
                for message in all_messages:
                    # Start processing after we find the last processed message
                    if last_processed_message_id and message.id == last_processed_message_id:
                        process_next = True
                        continue
                    
                    # Skip until we reach new messages
                    if not process_next:
                        continue
                    
                    if message.role == "USER":
                        # Emit user message event
                        yield {
                            "event": "user_message",
                            "data": message.content if isinstance(message.content, dict) else {"text": str(message.content)},
                        }
                        
                        # Process through agent
                        async for event in agent.process_message(message.content):
                            # Event data should be a dict, not a JSON string
                            event_data = event.get("data", {})
                            yield {
                                "event": event.get("type", "message"),
                                "data": event_data,
                            }
                        
                        last_processed_message_id = message.id
                        break  # Process one message at a time, wait for next event
                
        except asyncio.CancelledError:
            logger.info(f"SSE stream cancelled for session {session_id}")
            raise
        except Exception as e:
            logger.error(f"SSE stream error for session {session_id}: {e}", exc_info=True)
            yield {
                "event": "error",
                "data": {"message": str(e)},
            }
        finally:
            # Cleanup
            if session_id in _message_events:
                del _message_events[session_id]
    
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

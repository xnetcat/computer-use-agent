from fastapi import APIRouter, WebSocket, WebSocketDisconnect, Depends
from typing import Any
import json
import logging
import asyncio

from ..database import db
from ..agent.wrapper import AgentWrapper
from ..logging_config import get_logger
from ..auth.dependencies import get_current_user_ws

router = APIRouter()
logger = get_logger(__name__)

@router.websocket("/{session_id}/ws")
async def websocket_endpoint(
    websocket: WebSocket,
    session_id: str,
    user = Depends(get_current_user_ws) 
):
    await websocket.accept()
    logger.info(f"WebSocket connected for session {session_id} user {user.id}")
    
    # Import AgentService here to avoid circular imports if any
    from ..services.agent_service import agent_service
    
    subscriber_task = None
    
    try:
        # 1. Send initial session state (ports)
        session = await db.session.find_unique(where={"id": session_id})
        if not session:
            await websocket.close(code=4004, reason="Session not found")
            return

        await websocket.send_json({
            "type": "connected",
            "data": {
                "session_id": session_id,
                "vnc_port": session.vncPort,
                "novnc_port": session.containerPort,
                "agent_port": session.containerPort + 2000 if session.containerPort else None
            }
        })
        
        # 2. Send existing history
        messages = await db.message.find_many(
            where={"sessionId": session_id},
            order={"createdAt": "asc"}
        )
        
        history_list = []
        for m in messages:
            content = m.content
            # Normalize content for frontend
            if isinstance(content, dict) and "text" in content:
                content = content["text"]
            elif isinstance(content, dict) and "content" in content:
                 content = content["content"]

            history_list.append({
                "id": m.id,
                "role": m.role,
                "content": content,
                "created_at": m.createdAt.isoformat()
            })
            
        await websocket.send_json({
            "type": "history",
            "data": history_list
        })
        
        # 2b. Send onboarding message if this is a new session (no messages yet)
        if len(history_list) == 0:
            onboarding_msg = {
                "type": "system",
                "data": {
                    "content": "👋 Welcome! I'm your Computer Use assistant. I can help you with tasks on this virtual desktop.\n\n"
                    "**What I can do:**\n"
                    "• Browse the web and interact with websites\n"
                    "• Open and use applications\n"
                    "• Create, edit, and manage files\n"
                    "• Run terminal commands\n"
                    "• Take screenshots and navigate the desktop\n\n"
                    "Just describe what you'd like me to do, and I'll get started!"
                }
            }
            await websocket.send_json(onboarding_msg)
        
        # 3. Subscribe to agent events in background
        async def subscriber():
            async for event in agent_service.subscribe(session_id):
                try:
                    await websocket.send_json(event)
                except Exception:
                    # If send fails, stop subscriber
                    break
        
        subscriber_task = asyncio.create_task(subscriber())
        
        # 4. Listen for incoming messages
        while True:
            data = await websocket.receive_text()
            try:
                payload = json.loads(data)
            except json.JSONDecodeError:
                continue
                
            # Handle ping (heartbeat) or regular message
            # Always update activity timestamp
            from datetime import datetime, timezone
            await db.session.update(
                where={"id": session_id},
                data={"lastActiveAt": datetime.now(timezone.utc)}
            )
            
            if payload.get("type") == "ping":
                continue
                
            if "content" not in payload:
                continue
                
            user_content = payload["content"]
            
            # Save user message
            from prisma.enums import MessageRole
            from prisma import Json
            
            # Save to DB
            user_msg = await db.message.create(
                data={
                    "session": {"connect": {"id": session_id}},
                    "role": MessageRole.USER,
                    "content": Json({"type": "text", "text": user_content}),
                }
            )
            
            # Ack/Echo back to user immediately
            await websocket.send_json({
                "type": "message",
                "data": {
                    "id": user_msg.id,
                    "role": "USER",
                    "content": user_content,
                    "created_at": user_msg.createdAt.isoformat()
                }
            })
            
            # Dispatch to AgentService (detached execution)
            await agent_service.process_message(session_id, {"type": "text", "text": user_content})
                
    except WebSocketDisconnect:
        logger.info(f"WebSocket disconnected for session {session_id}")
    except Exception as e:
        logger.error(f"WebSocket error: {e}", exc_info=True)
        try:
            await websocket.close()
        except:
            pass
    finally:
        if subscriber_task:
            subscriber_task.cancel()
            try:
                await subscriber_task
            except asyncio.CancelledError:
                pass

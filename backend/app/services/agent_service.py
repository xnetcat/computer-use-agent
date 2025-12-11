import asyncio
import logging
from typing import Dict, Set, Optional, AsyncGenerator, Any
from dataclasses import dataclass
from datetime import datetime, timezone
from prisma import Json
from prisma.enums import MessageRole

from ..agent.wrapper import AgentWrapper, AgentEvent
from ..database import db

logger = logging.getLogger(__name__)

class AgentService:
    """
    Singleton service to manage active agent execution tasks.
    Ensures agent keeps running even if WebSocket disconnects.
    Buffers events so reconnecting clients can see streaming history.
    """
    _instance = None
    
    def __init__(self):
        self._active_tasks: Dict[str, asyncio.Task] = {}
        self._listeners: Dict[str, Set[asyncio.Queue]] = {}
        # Buffer events per session so reconnecting clients can see streaming history
        self._event_buffers: Dict[str, list] = {}
        
    @classmethod
    def get_instance(cls):
        if cls._instance is None:
            cls._instance = cls()
        return cls._instance
        
    async def process_message(self, session_id: str, content: Any):
        """
        Process a message for a session in a detached background task.
        """
        # Check if there is already an active task for this session
        previous_task = self._active_tasks.get(session_id)
        
        async def chained_task():
            # If there was a previous task, wait for it to finish
            if previous_task and not previous_task.done():
                try:
                    await previous_task
                except asyncio.CancelledError:
                    pass # Previous task cancelled, proceed
                except Exception as e:
                    logger.error(f"Previous task for session {session_id} failed: {e}")
            
            # Run the new message processing
            await self._run_agent_loop(session_id, content)

        # Start the new task (which might wait for the previous one)
        task = asyncio.create_task(chained_task())
        self._active_tasks[session_id] = task
        
        # Clean up task reference when done
        # We only remove if it's still the current task (might have been replaced by a newer chained one)
        def cleanup(t):
            if self._active_tasks.get(session_id) == t:
                self._cleanup_task(session_id)
                
        task.add_done_callback(cleanup)
        
    async def _run_agent_loop(self, session_id: str, content: Any):
        """
        The actual agent execution loop running in background.
        Handles persistence of events to DB.
        """
        # Initialize event buffer for this session (clear any stale buffer)
        self._event_buffers[session_id] = []
        
        try:
            agent = AgentWrapper(session_id=session_id, db=db)
            
            message_parts = []
            has_started = False
            
            async for event in agent.process_message(content):
                # Valid event types: thinking, text, tool_use, tool_result, error, complete
                
                # Signal start of message on first event
                if not has_started:
                    await self._broadcast(session_id, {"type": "message_start"})
                    has_started = True

                # Broadcast to all active listeners (WebSockets)
                await self._broadcast(session_id, event)
                
                # Accumulate parts for persistence
                event_type = event.get("type")
                event_data = event.get("data", {})
                
                if event_type == "text" or (event_type == "content" and isinstance(event_data, dict) and event_data.get("type") == "text"):
                     text_chunk = event_data.get("text", "") if isinstance(event_data, dict) else str(event_data)
                     if text_chunk:
                         # Merge contiguous text parts
                         if message_parts and message_parts[-1]["type"] == "text":
                             message_parts[-1]["text"] += text_chunk
                         else:
                             message_parts.append({"type": "text", "text": text_chunk})
                
                # Handle tool_use events (both direct and wrapped in content)
                elif event_type == "tool_use" or (event_type == "content" and isinstance(event_data, dict) and event_data.get("type") == "tool_use"):
                    # Extract tool use data
                    if event_type == "content":
                        # Data is the inner dict
                        tool_data = event_data
                    else:
                        tool_data = event_data

                    message_parts.append({
                        "type": "tool_use",
                        # Handle varied ID field names
                        "tool_use_id": tool_data.get("id", tool_data.get("tool_use_id")),
                        "name": tool_data.get("name"),
                        "input": tool_data.get("input"),
                    })
                
                elif event_type == "tool_result":
                    message_parts.append({
                        "type": "tool_result",
                        "tool_use_id": event_data.get("tool_id", event_data.get("tool_use_id", "")),
                        "output": event_data.get("output", event_data.get("content", "")),
                        "image": event_data.get("base64_image", event_data.get("image"))
                    })
                
                elif event_type == "file_transfer":
                    message_parts.append({
                        "type": "file_transfer",
                        "tool_use_id": event_data.get("tool_id"),
                        "filename": event_data.get("filename"),
                        "mime_type": event_data.get("mime_type"),
                        "base64_data": event_data.get("base64_data"),
                        "output": event_data.get("output", "")
                    })
            
            # Save unified message with all parts at the end
            if message_parts:
                saved_message = await db.message.create(
                    data={
                        "sessionId": session_id,
                        "role": MessageRole.ASSISTANT,
                        "content": Json({"type": "parts", "parts": message_parts}),
                        "metadata": Json({"event_type": "turn_complete"}),
                    }
                )
                
                # Broadcast the final saved message to client to conclude streaming
                message_dict = {
                    "id": saved_message.id,
                    "session_id": saved_message.sessionId,
                    "role": saved_message.role,
                    "content": None, # client uses parts
                    "parts": message_parts,
                    "metadata": saved_message.metadata,
                    "created_at": saved_message.createdAt.isoformat() if saved_message.createdAt else None
                }
                await self._broadcast(session_id, {"type": "message", "data": message_dict})
                
        except Exception as e:
            logger.error(f"Error in detached agent loop for {session_id}: {e}", exc_info=True)
            await self._broadcast(session_id, {"type": "error", "data": {"message": str(e)}})
            
    async def _save_event(self, session_id: str, event_type: str, event_data: Any):
        """Save an event to the database."""
        try:
            role_map = {
                "text": MessageRole.ASSISTANT,
                "thinking": MessageRole.ASSISTANT,
                "tool_use": MessageRole.TOOL_USE,
                "tool_result": MessageRole.TOOL_RESULT,
            }
            
            role = role_map.get(event_type, MessageRole.ASSISTANT)
            
            # Ensure data is JSON serializable
            if isinstance(event_data, str):
                saved_content = {"type": "text", "text": event_data}
            else:
                saved_content = event_data

            message = await db.message.create(
                data={
                    "sessionId": session_id,
                    "role": role,
                    "content": Json(saved_content),
                    "metadata": Json({"event_type": event_type}),
                }
            )
            return message
        except Exception as e:
            logger.error(f"Failed to save event to DB: {e}")

    async def broadcast(self, session_id: str, event: dict):
        """Public method to broadcast events to listeners."""
        await self._broadcast(session_id, event)

    async def _broadcast(self, session_id: str, event: dict):
        """Send event to all subscribed queues for this session and buffer for reconnection."""
        # Buffer event if task is still running (for replay on reconnection)
        if session_id in self._event_buffers:
            self._event_buffers[session_id].append(event)
        
        if session_id in self._listeners:
            dead_queues = set()
            for q in self._listeners[session_id]:
                try:
                    await q.put(event)
                except Exception:
                    dead_queues.add(q)
            
            # Cleanup dead queues
            for q in dead_queues:
                self._listeners[session_id].discard(q)

    def _cleanup_task(self, session_id: str):
        """Clean up after task completes. Keep buffer for a short time for late reconnections."""
        if session_id in self._active_tasks:
            del self._active_tasks[session_id]
        # Note: We don't clear buffer immediately - it will be cleared on next message or after timeout
        # This allows late reconnecters to still see the full history

    def is_task_running(self, session_id: str) -> bool:
        """Check if an agent task is currently running for this session."""
        if session_id not in self._active_tasks:
            return False
        task = self._active_tasks[session_id]
        return not task.done()
    
    def get_buffered_events(self, session_id: str) -> list:
        """Get buffered events for a session (for replay on reconnection)."""
        return self._event_buffers.get(session_id, [])
    
    def clear_buffer(self, session_id: str):
        """Clear the event buffer for a session."""
        if session_id in self._event_buffers:
            del self._event_buffers[session_id]

    async def subscribe(self, session_id: str) -> AsyncGenerator[dict, None]:
        """
        Subscribe to events for a session.
        Yields events as they happen.
        """
        queue = asyncio.Queue()
        
        if session_id not in self._listeners:
            self._listeners[session_id] = set()
            
        self._listeners[session_id].add(queue)
        
        # Replay buffered events for this session so the client catches up
        if session_id in self._event_buffers:
            for event in self._event_buffers[session_id]:
                yield event
        
        try:
            while True:
                event = await queue.get()
                yield event
        finally:
            if session_id in self._listeners:
                self._listeners[session_id].discard(queue)
                if not self._listeners[session_id]:
                    del self._listeners[session_id]

agent_service = AgentService.get_instance()

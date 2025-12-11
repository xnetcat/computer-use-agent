"""
Agent wrapper that integrates with the computer-use-demo loop.py.
Provides async streaming of agent events for SSE consumption.
"""

import asyncio
import json
from typing import AsyncGenerator, Any, Optional
from dataclasses import dataclass
import logging
import httpx

from ..config import get_settings
from ..database import db

logger = logging.getLogger(__name__)
settings = get_settings()


@dataclass
class AgentEvent:
    """Event emitted by the agent during execution."""
    type: str  # thinking, text, tool_use, tool_result, screenshot, error, complete
    data: Any


class AgentWrapper:
    """
    Wrapper around the computer-use-demo agent loop.
    
    In production, this communicates with the agent container via HTTP/WebSocket.
    The agent container runs the actual loop.py and tools.
    """
    
    def __init__(self, session_id: str, db):
        self.session_id = session_id
        self.db = db
        self._running = False
        self._event_queue: asyncio.Queue[AgentEvent] = asyncio.Queue()
    
    async def _get_agent_url(self) -> Optional[str]:
        """Get the URL for the agent container's API."""
        session = await self.db.session.find_unique(where={"id": self.session_id})
        if not session or not session.containerId:
            return None
            
        try:
            # Use container manager to get ports (most reliable method)
            from ..services.container_manager import container_manager
            
            ports = container_manager.get_container_ports(session.containerId)
            if not ports:
                logger.error(f"Could not get port mappings for container {session.containerId}")
                return None
            
            _, _, agent_port = ports
            
            # Determine hostname based on environment
            # If backend is running in Docker, use host.docker.internal to reach host ports
            # If backend is running on host, use localhost
            from ..services.container_manager import get_host_for_port_access
            hostname = get_host_for_port_access()
            
            return f"http://{hostname}:{agent_port}"
            
        except Exception as e:
            logger.error(f"Failed to resolve agent URL: {e}", exc_info=True)
            return None
    
    async def process_message(self, content: dict) -> AsyncGenerator[dict, None]:
        """
        Process a user message through the agent container.
        This is called when a new user message arrives.
        """
        async for event in self._process_user_message(content):
            yield event
    
    async def _process_user_message(self, content: dict) -> AsyncGenerator[dict, None]:
        """
        Process a user message through the agent.
        
        In the full implementation, this sends the message to the agent container
        and streams back the results. For now, this is a placeholder that
        demonstrates the event structure.
        """
        # Get agent container URL
        agent_url = await self._get_agent_url()
        
        if not agent_url:
            yield {
                "type": "error",
                "data": {"message": "Agent container not available"},
            }
            return
        
        try:
            # In real implementation: POST to agent container and stream response
            # For now, we'll use the agent module directly if available
            
            # Prepare request payload
            # content is {"type": "text", "text": "..."}
            message_text = content.get("text", "") if isinstance(content, dict) else str(content)
            
            # Fetch conversation history
            # Get the last 50 messages for context (increased from 10 to avoid context fragmentation)
            history_messages = await self.db.message.find_many(
                where={"sessionId": self.session_id},
                order={"createdAt": "desc"},
                take=50,
            )
            # Reverse to get chronological order
            history_messages.reverse()
            
            # Smart Filtering: Ensure we don't start with an orphaned tool_result (User)
            # which would cause an "unexpected tool_use_id" error because the corresponding
            # tool_use (Assistant) was in the previous page of history.
            if history_messages and history_messages[0].role == "USER":
                content = history_messages[0].content
                is_tool_result = False
                
                # Check different content formats for tool_result
                if isinstance(content, dict) and content.get("type") == "tool_result":
                    is_tool_result = True
                elif isinstance(content, list):
                    for block in content:
                        if isinstance(block, dict) and block.get("type") == "tool_result":
                            is_tool_result = True
                            break
                            
                if is_tool_result:
                    # Drop this orphaned message
                    # logger.info(f"Dropping orphaned tool_result message {history_messages[0].id} from context")
                    history_messages.pop(0)
            
            formatted_history = []
            for msg in history_messages:
                # Skip the current user message if it's already in DB (to avoid duplication in context)
                # But here we are processing a new message that might not be in DB yet, 
                # or we are processing it as it comes in.
                # The agent API expects 'role' (user/assistant) and 'content' (list of blocks)
                
                # Determine correct API role
                # User sends: text, tool_result
                # Assistant sends: text, tool_use
                if msg.role == "USER" or msg.role == "TOOL_RESULT":
                    role = "user"
                else: 
                    # ASSISTANT, TOOL_USE, or fallback
                    role = "assistant"
                
                # Ensure content is a list of blocks with proper 'type' field
                msg_content = msg.content
                
                if msg_content is None:
                     # Skip messages with no content
                     continue
                
                # Normalize to list format
                if isinstance(msg_content, str):
                    msg_content = [{"type": "text", "text": msg_content}]
                elif isinstance(msg_content, dict):
                    # Check for our custom "parts" format and expand it
                    if msg_content.get("type") == "parts" and "parts" in msg_content:
                        # Expand parts to Anthropic format
                        expanded_parts = []
                        for part in msg_content["parts"]:
                            if part.get("type") == "text":
                                expanded_parts.append({"type": "text", "text": part.get("text", "")})
                            elif part.get("type") == "tool_use":
                                expanded_parts.append({
                                    "type": "tool_use",
                                    "id": part.get("tool_use_id", ""),
                                    "name": part.get("name", ""),
                                    "input": part.get("input", {})
                                })
                            elif part.get("type") == "tool_result":
                                expanded_parts.append({
                                    "type": "tool_result",
                                    "tool_use_id": part.get("tool_use_id", ""),
                                    "content": part.get("output", "")
                                })
                        msg_content = expanded_parts if expanded_parts else [{"type": "text", "text": ""}]
                    elif "type" in msg_content:
                        msg_content = [msg_content]
                    elif "text" in msg_content:
                        msg_content = [{"type": "text", "text": msg_content["text"]}]
                    else:
                        # Invalid dict without type - skip this message
                        logger.warning(f"Skipping message with invalid content (missing type): {msg_content}")
                        continue
                elif isinstance(msg_content, list):
                    # Filter the list to only include valid content blocks
                    valid_blocks = []
                    for block in msg_content:
                        if isinstance(block, dict):
                            if "type" in block:
                                valid_blocks.append(block)
                            elif "text" in block:
                                valid_blocks.append({"type": "text", "text": block["text"]})
                            # Skip blocks without type or text
                        elif isinstance(block, str):
                            valid_blocks.append({"type": "text", "text": block})
                    
                    if not valid_blocks:
                        # No valid blocks, skip this message
                        logger.warning(f"Skipping message with no valid content blocks")
                        continue
                    msg_content = valid_blocks
                else:
                    # Unknown type, convert to string text
                    msg_content = [{"type": "text", "text": str(msg_content)}]
                
                # Split blocks into separate messages based on role requirements
                # Anthropic API requires ToolResult to be in 'user' messages, 
                # while ToolUse and Assistant Text must be in 'assistant' messages.
                
                current_api_msg_content = []
                current_role = role # Start with the message's primary role
                
                # Debug logging
                # logger.info(f"Processing message {msg.id} with role {role} and {len(msg_content)} blocks")
                
                for block in msg_content:
                    block_type = block.get("type", "text")
                    
                    if block_type == "tool_result":
                        # Tool results must always be USER role in API
                        if current_role == "assistant":
                            # Flush current assistant block
                            if current_api_msg_content:
                                formatted_history.append({"role": "assistant", "content": current_api_msg_content})
                                current_api_msg_content = []
                            current_role = "user"
                        
                        current_api_msg_content.append(block)
                        
                    elif block_type in ["text", "tool_use"]:
                        # Text and ToolUse are usually Assistant, unless it's a User message
                        target_role = "user" if msg.role == "USER" and block_type == "text" else "assistant"
                        
                        # If we have tool output (User role) and now have assistant text/tool_use, switch back
                        if current_role != target_role:
                            # Flush current block
                            if current_api_msg_content:
                                formatted_history.append({"role": current_role, "content": current_api_msg_content})
                                current_api_msg_content = []
                            current_role = target_role
                            
                        current_api_msg_content.append(block)
                
                # Flush final block
                if current_api_msg_content:
                    formatted_history.append({"role": current_role, "content": current_api_msg_content})

            payload = {
                "message": message_text,
                "messages": formatted_history, 
                "model": "claude-sonnet-4-5-20250929",
            }
            
            # Call agent container
            async with httpx.AsyncClient(timeout=300.0) as client:
                async with client.stream("POST", f"{agent_url}/run", json=payload) as response:
                    if response.status_code != 200:
                        error_text = await response.read()
                        yield {
                            "type": "error",
                            "data": {"message": f"Agent returned {response.status_code}: {error_text.decode()}"}
                        }
                        return

                    async for line in response.aiter_lines():
                        if not line.strip():
                            continue
                        
                        if line.startswith("data: "):
                            line = line[6:]
                        
                        try:
                            event = json.loads(line)
                            event_type = event.get("type", "message")
                            event_data = event.get("data", {})
                            
                            # Map agent event types to our event types
                            mapped_type = event_type
                            if event_type == "content":
                                # Content events can be text or other types
                                if isinstance(event_data, dict) and event_data.get("type") == "text":
                                    mapped_type = "text"
                                    # Frontend expects data.text or data.content
                                    event_data = {"text": event_data.get("text", ""), "content": event_data.get("text", "")}
                                elif isinstance(event_data, str):
                                    mapped_type = "text"
                                    event_data = {"text": event_data, "content": event_data}
                            elif mapped_type == "text":
                                # Ensure text events have the right structure
                                if isinstance(event_data, str):
                                    event_data = {"text": event_data, "content": event_data}
                                elif isinstance(event_data, dict) and "text" not in event_data:
                                    # If it's a dict but no text field, try to extract
                                    event_data = {"text": str(event_data), "content": str(event_data)}
                            
                            yield {
                                "type": mapped_type,
                                "data": event_data,
                            }
                            
                            # Save important events to database - REMOVED
                            # Persistence is now handled by AgentService
                            # if mapped_type in ["text", "tool_use", "tool_result"]:
                            #    await self._save_agent_event(...)
                        except json.JSONDecodeError:
                            logger.warning(f"Failed to decode agent event: {line}")
            
            # Signal that agent processing is complete
            yield {
                "type": "complete",
                "data": {"message": "Agent processing complete"},
            }
            
        except httpx.RequestError as e:
            logger.error(f"Failed to communicate with agent container: {e}")
            yield {
                "type": "error",
                "data": {"message": f"Agent communication error: {str(e)}"},
            }
    
    async def _save_agent_event(self, event: dict):
        """Save an agent event to the database as a message."""
        from prisma import Json
        from prisma.enums import MessageRole
        
        role_map = {
            "text": MessageRole.ASSISTANT,
            "thinking": MessageRole.ASSISTANT,
            "tool_use": MessageRole.TOOL_USE,
            "tool_result": MessageRole.TOOL_RESULT,
        }
        
        role = role_map.get(event.get("type"), MessageRole.ASSISTANT)
        
        await self.db.message.create(
            data={
                "sessionId": self.session_id,
                "role": role,
                "content": Json(event.get("data", {})),
                "metadata": Json({"event_type": event.get("type")}),
            }
        )
    
    def stop(self):
        """Stop the event stream."""
        self._running = False

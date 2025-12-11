"""
Session Rename Tool - Allows the agent to rename the current session.
This is a "hidden" tool that the agent uses automatically to set appropriate titles.
"""

import os
from dataclasses import dataclass
from typing import Literal

import httpx
from anthropic.types.beta import BetaToolUnionParam

from .base import BaseAnthropicTool, ToolResult


@dataclass(kw_only=True)
class SessionRenameTool(BaseAnthropicTool):
    """
    A tool that allows the agent to rename the current session.
    
    The agent should use this automatically after initial messages to set 
    a descriptive title based on the conversation topic.
    """
    
    name: Literal["session_rename"] = "session_rename"
    
    def to_params(self) -> BetaToolUnionParam:
        return {
            "type": "custom",
            "name": self.name,
            "description": """Rename the current chat session with a descriptive title based on the conversation.
Use this tool ONLY when:
1. The session has a default name like "Session #1" or "New Session"
2. After the first few messages when you understand what the user wants
3. The title should be concise (3-6 words), descriptive, and reflect the main topic

Examples of good titles:
- "Firefox Setup Help"
- "Python Script Debugging"
- "Document Processing Task"
- "Web Scraping Automation"

Do NOT use this if the session already has a meaningful title.""",
            "input_schema": {
                "type": "object",
                "properties": {
                    "title": {
                        "type": "string",
                        "description": "The new title for the session (3-6 words, descriptive)",
                    },
                },
                "required": ["title"],
            },
        }
    
    async def __call__(
        self,
        *,
        title: str,
    ) -> ToolResult:
        """Execute the session rename."""
        try:
            session_id = os.environ.get("SESSION_ID")
            if not session_id:
                return ToolResult(error="SESSION_ID not set")
            
            backend_url = os.environ.get("BACKEND_URL", "http://host.docker.internal:8000")
            service_token = os.environ.get("SERVICE_TOKEN", "")
            
            headers = {}
            if service_token:
                headers["X-Service-Token"] = service_token
            
            async with httpx.AsyncClient() as client:
                response = await client.post(
                    f"{backend_url}/api/sessions/internal/{session_id}/rename",
                    json={"title": title},
                    headers=headers,
                    timeout=5.0
                )
                
                if response.status_code == 200:
                    return ToolResult(output=f"Session renamed to: {title}")
                else:
                    return ToolResult(error=f"Failed to rename session: {response.text}")
                    
        except Exception as e:
            return ToolResult(error=f"Failed to rename session: {str(e)}")

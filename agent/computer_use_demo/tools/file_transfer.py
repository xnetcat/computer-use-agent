"""
File Transfer Tool - Allows the agent to send files back to the user.
"""

import base64
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from anthropic.types.beta import BetaToolUnionParam

from .base import BaseAnthropicTool, ToolResult, ToolError


@dataclass(kw_only=True)
class FileTransferTool(BaseAnthropicTool):
    """
    A tool that allows the agent to send files to the user.
    
    The agent can use this to:
    - Send a file from the container to the user for download
    - Read and send file contents
    """
    
    name: Literal["file_transfer"] = "file_transfer"
    max_file_size: int = 50 * 1024 * 1024  # 50MB limit
    
    def to_params(self) -> BetaToolUnionParam:
        return {
            "type": "custom",
            "name": self.name,
            "description": """Send a file to the user for download. Use this when the user asks you to send, share, or provide a file from the container.

Parameters:
- file_path: The absolute path to the file in the container (e.g., /home/computeruse/document.pdf)
- description: A brief description of the file being sent

The file will be made available for the user to download.""",
            "input_schema": {
                "type": "object",
                "properties": {
                    "file_path": {
                        "type": "string",
                        "description": "The absolute path to the file to send",
                    },
                    "description": {
                        "type": "string",
                        "description": "A brief description of the file",
                    },
                },
                "required": ["file_path"],
            },
        }
    
    async def __call__(
        self,
        *,
        file_path: str,
        description: str = "",
    ) -> ToolResult:
        """Execute the file transfer."""
        try:
            path = Path(file_path)
            
            # Validate the file exists
            if not path.exists():
                return ToolResult(error=f"File not found: {file_path}")
            
            if not path.is_file():
                return ToolResult(error=f"Path is not a file: {file_path}")
            
            # Check file size
            file_size = path.stat().st_size
            if file_size > self.max_file_size:
                return ToolResult(
                    error=f"File too large ({file_size / 1024 / 1024:.1f}MB). Maximum size is {self.max_file_size / 1024 / 1024:.0f}MB"
                )
            
            # Read and encode the file
            with open(path, "rb") as f:
                file_data = f.read()
            
            base64_data = base64.b64encode(file_data).decode("utf-8")
            
            # Determine MIME type
            import mimetypes
            mime_type, _ = mimetypes.guess_type(str(path))
            mime_type = mime_type or "application/octet-stream"
            
            # Return a special result that includes file info
            # The agent_server will handle sending this to the backend
            return ToolResult(
                output=f"File ready for transfer: {path.name} ({file_size / 1024:.1f}KB)",
                # Store file info in a parseable format - we'll use a special prefix
                system=f"FILE_TRANSFER:{path.name}:{mime_type}:{base64_data}"
            )
            
        except PermissionError:
            return ToolResult(error=f"Permission denied: {file_path}")
        except Exception as e:
            return ToolResult(error=f"Failed to read file: {str(e)}")

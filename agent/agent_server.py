"""
Agent API Server - Runs inside the agent container.
Provides HTTP/WebSocket interface for the main backend to communicate with the agent.
"""

import asyncio
import json
from typing import Any
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
import os
from datetime import datetime
import logging

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("agent_server")

# Import the computer-use-demo loop and tools
from computer_use_demo.loop import sampling_loop, APIProvider, SYSTEM_PROMPT
from computer_use_demo.tools import ToolResult, ToolVersion
from computer_use_demo.tools.computer import ComputerTool20241022
import httpx
import base64

# Global computer tool for screenshots
computer_tool = ComputerTool20241022()

app = FastAPI(title="Agent API")
# Note: No CORS middleware - agent API should only be accessed by backend, not directly by frontend


class RunRequest(BaseModel):
    """Request to run the agent loop."""
    message: str
    messages: list[dict] = []  # Existing conversation history
    model: str = "claude-sonnet-4-5-20250929"
    system_prompt_suffix: str = ""


class HealthResponse(BaseModel):
    status: str
    display: str


@app.get("/health", response_model=HealthResponse)
async def health():
    """Health check endpoint."""
    display = os.environ.get("DISPLAY", ":1")
    logger.debug(f"Health check requested. Display: {display}")
    return HealthResponse(status="healthy", display=display)


async def screenshot_loop(session_id: str):
    """Periodic screenshot task."""
    backend_url = os.environ.get("BACKEND_URL", "http://host.docker.internal:8000")
    service_token = os.environ.get("SERVICE_TOKEN", "")
    logger = logging.getLogger("screenshot_loop")
    logger.info(f"Starting screenshot loop for session {session_id}")
    
    while True:
        try:
            # Take screenshot
            result = await computer_tool(action="screenshot")
            if result.base64_image:
                # Send to backend using internal endpoint
                headers = {}
                if service_token:
                    headers["X-Service-Token"] = service_token
                
                async with httpx.AsyncClient() as client:
                    await client.post(
                        f"{backend_url}/api/sessions/internal/{session_id}/timeline",
                        json={
                            "type": "screenshot",
                            "screenshot": result.base64_image,
                            "data": {"timestamp": datetime.now().isoformat()}
                        },
                        headers=headers,
                        timeout=5.0
                    )
                logger.debug("Screenshot sent to backend")
        except Exception as e:
            logger.error(f"Screenshot error: {e}")
            
        await asyncio.sleep(5)  # Every 5 seconds


@app.post("/run")
async def run_agent(request: RunRequest):
    """
    Run the agent loop and stream results.
    Returns SSE stream of agent events.
    """
    logger.info(f"Received run request. Message: {request.message[:50]}...")
    
    api_key = os.environ.get("ANTHROPIC_API_KEY", "")
    if not api_key:
        logger.error("ANTHROPIC_API_KEY not set")
        return {"error": "ANTHROPIC_API_KEY not set"}
    
    # Build messages
    messages = request.messages.copy()
    messages.append({
        "role": "user",
        "content": [{"type": "text", "text": request.message}]
    })
    
    # Event queue for streaming
    event_queue: asyncio.Queue = asyncio.Queue()
    
    def output_callback(content_block):
        """Called when agent produces output."""
        # Skip text content blocks - they're already sent via stream_callback
        # This prevents duplication where text appears twice (streaming + complete)
        if isinstance(content_block, dict) and content_block.get("type") == "text":
            logger.debug(f"Skipping text content block (already streamed)")
            return
        
        logger.debug(f"Agent output: {str(content_block)[:50]}...")
        event_queue.put_nowait({
            "type": "content",
            "data": content_block if isinstance(content_block, dict) else str(content_block)
        })
    
    def tool_output_callback(result: ToolResult, tool_id: str):
        """Called when a tool produces output."""
        logger.info(f"Tool output for {tool_id}. Error: {result.error}, Has image: {bool(result.base64_image)}")
        
        # Check if this is a file transfer result
        if result.system and result.system.startswith("FILE_TRANSFER:"):
            try:
                # Parse file transfer data: FILE_TRANSFER:filename:mime_type:base64_data
                parts = result.system.split(":", 3)
                if len(parts) == 4:
                    _, filename, mime_type, base64_data = parts
                    logger.info(f"File transfer: {filename} ({mime_type})")
                    
                    # Send file transfer event
                    event_queue.put_nowait({
                        "type": "file_transfer",
                        "data": {
                            "tool_id": tool_id,
                            "filename": filename,
                            "mime_type": mime_type,
                            "base64_data": base64_data,
                            "output": result.output,
                        }
                    })

            except Exception as e:
                logger.error(f"Failed to parse file transfer: {e}")
        
        event_queue.put_nowait({
            "type": "tool_result",
            "data": {
                "tool_id": tool_id,
                "output": result.output,
                "error": result.error,
                "base64_image": result.base64_image,  # Send full image, not truncated
            }
        })
    
    def api_response_callback(request, response, error):
        """Called for API responses."""
        if error:
            logger.error(f"API Error: {error}")
            event_queue.put_nowait({
                "type": "error",
                "data": {"message": str(error)}
            })
    
    def stream_callback(text: str):
        """Called for each text token from streaming API."""
        logger.debug(f"Stream token: {text[:20]}...")
        event_queue.put_nowait({
            "type": "text",
            "data": {"text": text}
        })
    
    async def run_loop():
        """Run the agent loop in background."""
        logger.info("Starting agent sampling loop")
        try:
            result = await sampling_loop(
                model=request.model,
                provider=APIProvider.ANTHROPIC,
                system_prompt_suffix=request.system_prompt_suffix,
                messages=messages,
                output_callback=output_callback,
                tool_output_callback=tool_output_callback,
                api_response_callback=api_response_callback,
                api_key=api_key,
                tool_version="computer_use_20250124",
                stream_callback=stream_callback,
            )
            logger.info("Agent sampling loop completed")
            event_queue.put_nowait({"type": "complete", "data": {"messages": len(result)}})
        except Exception as e:
            logger.error(f"Error in agent loop: {e}", exc_info=True)
            event_queue.put_nowait({"type": "error", "data": {"message": str(e)}})
        finally:
            event_queue.put_nowait(None)  # Signal end of stream
    
    async def event_generator():
        """Generate SSE events."""
        # Start the agent loop
        asyncio.create_task(run_loop())
        # Start screenshot loop
        session_id = os.environ.get("SESSION_ID", "unknown")
        screenshot_task = asyncio.create_task(screenshot_loop(session_id))
        
        try:
            while True:
                event = await event_queue.get()
                if event is None:
                    break
                yield f"data: {json.dumps(event)}\n\n"
        finally:
            screenshot_task.cancel()
            logger.info("Event stream finished")
    
    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
    )


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    """
    WebSocket endpoint for bidirectional agent communication.
    Allows real-time message exchange with the agent.
    """
    await websocket.accept()
    logger.info("WebSocket connection accepted")
    api_key = os.environ.get("ANTHROPIC_API_KEY", "")
    
    messages = []
    
    try:
        while True:
            # Receive message from client
            data = await websocket.receive_json()
            logger.debug(f"WebSocket received: {data.get('type')}")
            
            if data.get("type") == "message":
                user_message = data.get("content", "")
                messages.append({
                    "role": "user",
                    "content": [{"type": "text", "text": user_message}]
                })
                
                # Event handlers that send to WebSocket
                async def output_callback(content_block):
                    await websocket.send_json({
                        "type": "content",
                        "data": content_block if isinstance(content_block, dict) else str(content_block)
                    })
                
                async def tool_output_callback(result: ToolResult, tool_id: str):
                    await websocket.send_json({
                        "type": "tool_result",
                        "data": {
                            "tool_id": tool_id,
                            "output": result.output,
                            "error": result.error,
                            "has_screenshot": bool(result.base64_image),
                        }
                    })
                
                def api_response_callback(request, response, error):
                    if error:
                        logger.error(f"API Error (WS): {error}")
                        asyncio.create_task(websocket.send_json({
                            "type": "error",
                            "data": {"message": str(error)}
                        }))
                
                try:
                    # Run agent loop (sync callbacks wrapped)
                    logger.info("Starting agent sampling loop (WS)")
                    result = await sampling_loop(
                        model="claude-sonnet-4-5-20250929",
                        provider=APIProvider.ANTHROPIC,
                        system_prompt_suffix="",
                        messages=messages,
                        output_callback=lambda x: asyncio.create_task(output_callback(x)),
                        tool_output_callback=lambda r, t: asyncio.create_task(tool_output_callback(r, t)),
                        api_response_callback=api_response_callback,
                        api_key=api_key,
                        tool_version="computer_use_20250124",
                    )
                    messages = result  # Update with full conversation
                    await websocket.send_json({"type": "complete"})
                    logger.info("Agent sampling loop completed (WS)")
                except Exception as e:
                    logger.error(f"Error in agent loop (WS): {e}", exc_info=True)
                    await websocket.send_json({
                        "type": "error",
                        "data": {"message": str(e)}
                    })
                    
    except WebSocketDisconnect:
        logger.info("WebSocket disconnected")
        pass


if __name__ == "__main__":
    import uvicorn
    logger.info("Starting Agent API Server on port 8080")
    uvicorn.run(app, host="0.0.0.0", port=8080)

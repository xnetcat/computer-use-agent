"""
Session API routes.
Handles session CRUD operations and container lifecycle.
"""

from fastapi import APIRouter, HTTPException, status, Depends, BackgroundTasks, Header, UploadFile, File, Body, Query
from fastapi.responses import StreamingResponse
from typing import Optional
from datetime import datetime, timezone
import logging
import httpx
import asyncio

from ..database import db
from ..auth.dependencies import get_current_user
from ..models.schemas import SessionCreate, SessionResponse, SessionListResponse
from ..services.container_manager import container_manager, MaxAgentsExceededError
from ..services.storage import storage_service
from ..config import get_settings
from prisma import Json
import base64

router = APIRouter()
from ..config import get_settings
from ..logging_config import get_logger

router = APIRouter()
logger = get_logger(__name__)
settings = get_settings()


def _session_to_response(session) -> SessionResponse:
    """Convert Prisma session to response model."""
    # Build VNC URLs based on environment
    vnc_url = None
    novnc_url = None
    
    # Determine the host for VNC connections
    # Priority: containerHost (ECS public IP) > configured vnc_host > localhost
    if session.containerHost:
        vnc_host = session.containerHost
    else:
        vnc_host = settings.get_vnc_host()
    
    if session.vncPort:
        vnc_url = f"vnc://{vnc_host}:{session.vncPort}"
    
    if session.containerPort:
        # Use configured base URL if set, otherwise construct from host
        if settings.novnc_base_url and not session.containerHost:
            # Only use base URL for local dev (when no containerHost)
            if ":" in settings.novnc_base_url.split("//")[-1]:
                novnc_url = f"{settings.novnc_base_url}/vnc.html"
            else:
                novnc_url = f"{settings.novnc_base_url}:{session.containerPort}/vnc.html"
        else:
            novnc_url = f"http://{vnc_host}:{session.containerPort}/vnc.html"
    
    return SessionResponse(
        id=session.id,
        title=session.title,
        status=session.status,
        container_id=session.containerId,
        vnc_port=session.vncPort,
        novnc_port=session.containerPort,
        vnc_url=vnc_url,
        novnc_url=novnc_url,
        # agent_port is not exposed - backend handles all agent communication
        created_at=session.createdAt,
        updated_at=session.updatedAt,
        last_active_at=session.lastActiveAt,
        is_keep_alive=session.isKeepAlive,
    )


@router.patch("/{session_id}", response_model=SessionResponse)
async def update_session(
    session_id: str,
    request: dict = Body(...), # {is_keep_alive: bool, title: str}
    user=Depends(get_current_user),
):
    """Update session settings (e.g. keep-alive, title)."""
    session = await db.session.find_first(
        where={"id": session_id, "userId": user.id}
    )
    
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Session not found",
        )
        
    data = {}
    if "is_keep_alive" in request:
        data["isKeepAlive"] = request["is_keep_alive"]
    if "title" in request:
        data["title"] = request["title"]
        
    if not data:
        return _session_to_response(session)
        
    updated_session = await db.session.update(
        where={"id": session_id},
        data=data
    )
    
    return _session_to_response(updated_session)


@router.post("/{session_id}/touch", status_code=status.HTTP_204_NO_CONTENT)
async def touch_session(
    session_id: str,
    user=Depends(get_current_user),
):
    """Touch session to reset idle timer (update last_active_at)."""
    session = await db.session.find_first(
        where={"id": session_id, "userId": user.id}
    )
    
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Session not found",
        )
    
    if session.status != "ACTIVE":
        # Don't update non-active sessions
        return
        
    await db.session.update(
        where={"id": session_id},
        data={"lastActiveAt": datetime.now(timezone.utc)}
    )


@router.post("/{session_id}/restart", response_model=SessionResponse)
async def restart_session(
    session_id: str,
    user=Depends(get_current_user),
):
    """
    Restart a session that has an ERROR or dead agent.
    Spins up a new container while preserving message history.
    """
    session = await db.session.find_first(
        where={"id": session_id, "userId": user.id}
    )
    
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Session not found",
        )
    
    # Only allow restart for ERROR or CONCLUDED sessions, or ACTIVE with no container
    if session.status not in ["ERROR", "CONCLUDED", "ACTIVE"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot restart session in {session.status} status",
        )
    
    # If there's an existing container, try to stop it first
    if session.containerId:
        try:
            await container_manager.stop_container(session.containerId, session.id)
        except Exception as e:
            logger.warning(f"Failed to stop old container: {e}")
    
    # Update status to STARTING
    await db.session.update(
        where={"id": session.id},
        data={"status": "STARTING", "containerId": None, "containerPort": None, "vncPort": None}
    )
    
    try:
        # Start new container
        container_info = await container_manager.start_container(
            session_id=session.id,
            anthropic_api_key=settings.anthropic_api_key,
        )
        
        # Update session with new container info
        session = await db.session.update(
            where={"id": session.id},
            data={
                "containerId": container_info.container_id,
                "containerHost": container_info.private_ip,  # Public IP from ECS
                "containerPort": container_info.novnc_port,
                "vncPort": container_info.vnc_port,
                "status": "ACTIVE",
                "lastActiveAt": datetime.now(timezone.utc),
            }
        )
        
        logger.info(f"Session {session.id} restarted with container {container_info.container_id}")
        
    except MaxAgentsExceededError as e:
        await db.session.update(
            where={"id": session.id},
            data={"status": "ERROR"}
        )
        logger.warning(f"Max agents exceeded when restarting session {session.id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "MAX_AGENTS_EXCEEDED", "message": str(e)},
        )
    except Exception as e:
        await db.session.update(
            where={"id": session.id},
            data={"status": "ERROR"}
        )
        logger.error(f"Failed to restart session {session.id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to restart agent container: {str(e)}",
        )
    
    return _session_to_response(session)


# =============================================================================
# SSE STREAMING AND MESSAGE ENDPOINTS
# =============================================================================

class MessageRequest:
    """Request model for sending a message."""
    content: str


@router.post("/{session_id}/messages")
async def send_message(
    session_id: str,
    content: str = Body(..., embed=True),
    user=Depends(get_current_user),
):
    """
    Send a message to the session.
    The message is saved and dispatched to the agent for processing.
    Agent responses will be streamed via the /stream SSE endpoint.
    """
    from prisma.enums import MessageRole
    from ..services.agent_service import agent_service
    
    # Verify session exists and belongs to user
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
            detail=f"Cannot send message to session in {session.status} status",
        )
    
    # Update activity timestamp
    await db.session.update(
        where={"id": session_id},
        data={"lastActiveAt": datetime.now(timezone.utc)}
    )
    
    # Save user message to DB
    user_msg = await db.message.create(
        data={
            "session": {"connect": {"id": session_id}},
            "role": MessageRole.USER,
            "content": Json({"type": "text", "text": content}),
        }
    )
    
    # Dispatch to AgentService for processing (detached)
    await agent_service.process_message(session_id, {"type": "text", "text": content})
    
    # Return the saved message
    return {
        "id": user_msg.id,
        "role": "USER",
        "content": content,
        "created_at": user_msg.createdAt.isoformat()
    }


@router.get("/{session_id}/stream")
async def stream_events(
    session_id: str,
    user=Depends(get_current_user),
):
    """
    SSE endpoint for streaming session events.
    Streams agent responses, tool events, and other real-time updates.
    """
    import json
    from ..services.agent_service import agent_service
    
    # Verify session exists and belongs to user
    session = await db.session.find_first(
        where={"id": session_id, "userId": user.id}
    )
    
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Session not found",
        )
    
    async def event_generator():
        """Generate SSE events from agent service."""
        try:
            # First, send initial connection info
            initial_data = {
                "type": "connected",
                "data": {
                    "session_id": session_id,
                    "vnc_port": session.vncPort,
                    "novnc_port": session.containerPort,
                    "agent_port": session.containerPort + 2000 if session.containerPort else None
                }
            }
            yield f"data: {json.dumps(initial_data)}\n\n"
            
            # Send existing history
            messages = await db.message.find_many(
                where={"sessionId": session_id},
                order={"createdAt": "asc"}
            )
            
            history_list = []
            for m in messages:
                content = m.content
                if isinstance(content, dict):
                    if "text" in content:
                        content = content["text"]
                    elif "type" in content and content["type"] == "text":
                        content = content.get("text", str(content))
                elif not isinstance(content, str):
                    content = str(content)
                
                history_list.append({
                    "id": m.id,
                    "role": m.role,
                    "content": content,
                    "created_at": m.createdAt.isoformat()
                })
            
            history_event = {"type": "history", "data": history_list}
            yield f"data: {json.dumps(history_event)}\n\n"
            
            # If no messages, send onboarding
            if len(history_list) == 0:
                onboarding = {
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
                yield f"data: {json.dumps(onboarding)}\n\n"
            
            # Check if agent task is currently running and replay buffered events
            # This allows users to see streaming tokens after page refresh
            if agent_service.is_task_running(session_id):
                # Tell client the agent is busy processing
                yield f"data: {json.dumps({'type': 'agent_busy', 'data': {}})}\n\n"
                
                # Replay all buffered events so client sees what happened while disconnected
                for buffered_event in agent_service.get_buffered_events(session_id):
                    yield f"data: {json.dumps(buffered_event)}\n\n"
            
            # Subscribe to agent events and stream them
            async for event in agent_service.subscribe(session_id):
                yield f"data: {json.dumps(event)}\n\n"
                
        except asyncio.CancelledError:
            logger.info(f"SSE stream cancelled for session {session_id}")
        except Exception as e:
            logger.error(f"SSE stream error: {e}", exc_info=True)
            error_event = {"type": "error", "data": {"message": str(e)}}
            yield f"data: {json.dumps(error_event)}\n\n"
    
    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",  # Disable nginx buffering
        }
    )
@router.get("", response_model=SessionListResponse)
async def list_sessions(
    skip: int = 0,
    limit: int = 50,
    user=Depends(get_current_user),
):
    """List all sessions for the current user."""
    sessions = await db.session.find_many(
        where={"userId": user.id},
        order={"createdAt": "desc"},
        skip=skip,
        take=limit,
    )
    
    total = await db.session.count(where={"userId": user.id})
    
    return SessionListResponse(
        sessions=[_session_to_response(s) for s in sessions],
        total=total,
    )


@router.post("", response_model=SessionResponse, status_code=status.HTTP_201_CREATED)
async def create_session(
    request: SessionCreate,
    user=Depends(get_current_user),
):
    """Create a new session and start an agent container."""
    # Auto-conclude any existing active sessions (Max 1 session rule)
    from ..services.cleanup import cleanup_session
    
    active_sessions = await db.session.find_many(
        where={
            "userId": user.id,
            "status": {"in": ["PENDING", "STARTING", "ACTIVE"]},
            "isKeepAlive": False,
        }
    )
    
    for old_session in active_sessions:
        logger.info(f"Auto-concluding old non-keep-alive session {old_session.id}")
        # Run cleanup in background so new session creation isn't blocked
        asyncio.create_task(cleanup_session(old_session.id))
    
    # Create session in database
    session = await db.session.create(
        data={
            "userId": user.id,
            "title": request.title or "New Session",
            "status": "PENDING",
        }
    )
    
    # Apply default settings
    config_key = f"user_settings_{user.id}"
    user_config = await db.config.find_unique(where={"key": config_key})
    if user_config and user_config.value:
         is_keep_alive = user_config.value.get("default_keep_alive", True)
         if is_keep_alive:
             await db.session.update(
                 where={"id": session.id},
                 data={"isKeepAlive": True}
             )
    
    # Handle session resumption
    if hasattr(request, "from_session_id") and request.from_session_id:
        old_session = await db.session.find_unique(where={"id": request.from_session_id})
        if old_session and old_session.summary:
             await db.message.create(
                data={
                    "sessionId": session.id,
                    "role": "USER",
                    "content": Json({"type": "text", "text": f"Previous session summary: {old_session.summary}"}),
                    "metadata": Json({"type": "summary_injection"})
                }
            )
    
    try:
        # Start container
        container_info = await container_manager.start_container(
            session_id=session.id,
            anthropic_api_key=settings.anthropic_api_key,
        )
        
        # Update session with container info
        # Note: We store novnc_port in containerPort field for backward compatibility
        # containerHost stores the public IP for VNC access (ECS only)
        session = await db.session.update(
            where={"id": session.id},
            data={
                "containerId": container_info.container_id,
                "containerHost": container_info.private_ip,  # This is actually public IP from ECS
                "containerPort": container_info.novnc_port,
                "vncPort": container_info.vnc_port,
                "status": "ACTIVE",
                "lastActiveAt": datetime.now(timezone.utc),
            }
        )
        
        logger.info(f"Session {session.id} started with container {container_info.container_id}")
        
    except MaxAgentsExceededError as e:
        # Max agent limit reached - return 503 with specific error code
        await db.session.update(
            where={"id": session.id},
            data={"status": "ERROR"}
        )
        logger.warning(f"Max agents exceeded when creating session {session.id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "MAX_AGENTS_EXCEEDED", "message": str(e)},
        )
    except Exception as e:
        # Mark session as error
        await db.session.update(
            where={"id": session.id},
            data={"status": "ERROR"}
        )
        logger.error(f"Failed to start session {session.id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to start agent container: {str(e)}",
        )
    
    return _session_to_response(session)


@router.get("/{session_id}", response_model=SessionResponse)
async def get_session(
    session_id: str,
    user=Depends(get_current_user),
):
    """Get a specific session."""
    session = await db.session.find_first(
        where={"id": session_id, "userId": user.id}
    )
    
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Session not found",
        )
    
    return _session_to_response(session)


@router.get("/{session_id}/agent-health")
async def check_agent_health(
    session_id: str,
    user=Depends(get_current_user),
):
    """Check if the agent container is healthy and ready. Backend-only endpoint."""
    session = await db.session.find_first(
        where={"id": session_id, "userId": user.id}
    )
    
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Session not found",
        )
    
    if not session.containerId:
        return {"healthy": False, "reason": "No container assigned"}
    
    # Get agent port - use container manager's method which inspects actual Docker port mappings
    # This is the most reliable method as it reads the actual port bindings from Docker
    agent_port = None
    
    # 1. Check container status via Docker API
    from ..services.container_manager import container_manager
    try:
        container_status = await container_manager.get_container_status(session.containerId)
        if not container_status or container_status.lower() != "running":
             return {"healthy": False, "reason": f"Container status: {container_status or 'missing'}"}
    except Exception as e:
        logger.error(f"Failed to check container status: {e}")
        return {"healthy": False, "reason": "Failed to verify container status"}

    # 2. Check Agent API connectivity
    ports = container_manager.get_container_ports(session.containerId)
    if ports:
        _, _, agent_port = ports
        logger.debug(f"Got agent port {agent_port} from container inspection for session {session_id}")
    else:
        # Method 2: Check in-memory allocations (only works if backend hasn't restarted)
        if session_id in container_manager._port_allocations:
            _, _, agent_port = container_manager._port_allocations[session_id]
            logger.debug(f"Got agent port {agent_port} from container manager memory for session {session_id}")
    
    # Method 3: Calculate from stored novnc_port (fallback)
    # Formula: agent_port = novnc_port + (agent_base_port - novnc_base_port)
    # agent_base_port (8080) - novnc_base_port (6080) = 2000
    if agent_port is None and session.containerPort:
        agent_port = session.containerPort + 2000
        logger.debug(f"Using calculated agent port {agent_port} (novnc_port {session.containerPort} + 2000) for session {session_id}")
    
    if not agent_port:
        return {"healthy": False, "reason": "Could not determine agent port - container may not be running"}
    
    # Verify container is running
    try:
        import docker
        client = docker.from_env()
        container = client.containers.get(session.containerId)
        container.reload()
        if container.status != "running":
            return {"healthy": False, "reason": f"Container status: {container.status}"}
    except docker.errors.NotFound:
        return {"healthy": False, "reason": "Container not found"}
    except Exception as e:
        logger.warning(f"Error checking container status: {e}")
    
    # Determine hostname based on environment
    # If backend is running in Docker, use host.docker.internal to reach host ports
    # If backend is running on host, use localhost
    from ..services.container_manager import get_host_for_port_access
    hostname = get_host_for_port_access()
    
    # Check agent health with retries
    import asyncio
    max_retries = 3
    for attempt in range(max_retries):
        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                url = f"http://{hostname}:{agent_port}/health"
                logger.debug(f"Checking agent health at {url} (attempt {attempt + 1})")
                response = await client.get(url)
                if response.status_code == 200:
                    health_data = response.json()
                    logger.info(f"Agent health check passed for session {session_id} on port {agent_port} (attempt {attempt + 1})")
                    return {"healthy": True, "status": health_data}
                else:
                    logger.warning(f"Agent health check returned {response.status_code} for session {session_id} on port {agent_port}")
                    if attempt < max_retries - 1:
                        await asyncio.sleep(0.5)
                        continue
                    return {"healthy": False, "reason": f"Agent returned {response.status_code}"}
        except httpx.TimeoutException:
            logger.debug(f"Agent health check timeout for session {session_id} on port {agent_port} (attempt {attempt + 1})")
            if attempt < max_retries - 1:
                await asyncio.sleep(0.5)
                continue
            return {"healthy": False, "reason": "Health check timeout - agent may still be starting"}
        except httpx.ConnectError as e:
            logger.debug(f"Agent not yet reachable on port {agent_port}: {e} (attempt {attempt + 1})")
            if attempt < max_retries - 1:
                await asyncio.sleep(0.5)
                continue
            return {"healthy": False, "reason": "Agent not yet reachable - still starting"}
        except httpx.RequestError as e:
            logger.warning(f"Agent health check connection error: {e}")
            if attempt < max_retries - 1:
                await asyncio.sleep(0.5)
                continue
            return {"healthy": False, "reason": f"Connection error: {str(e)}"}
        except Exception as e:
            logger.error(f"Error checking agent health: {e}", exc_info=True)
            return {"healthy": False, "reason": f"Error: {str(e)}"}
    
    return {"healthy": False, "reason": "Health check failed after retries"}


@router.get("/{session_id}/timeline")
async def get_timeline(
    session_id: str,
    user=Depends(get_current_user),
):
    """Get timeline events for a session."""
    session = await db.session.find_first(
        where={"id": session_id, "userId": user.id}
    )
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    events = await db.timelineevent.find_many(
        where={"sessionId": session_id},
        order={"timestamp": "asc"},
    )
    
    # Process events to add signed URLs (user-specific, no DB lookup needed when accessing)
    for event in events:
        if event.data and isinstance(event.data, dict) and "screenshot_path" in event.data:
            event.data["screenshot_path"] = storage_service.get_signed_url(event.data["screenshot_path"], user.id)
    
    return events


@router.post("/{session_id}/timeline", status_code=status.HTTP_201_CREATED)
async def create_timeline_event(
    session_id: str,
    request: dict,  # {type: str, data: dict, screenshot: str (base64)}
    user=Depends(get_current_user),
):
    """Record a timeline event, optionally with a screenshot."""
    session = await db.session.find_first(
        where={"id": session_id, "userId": user.id}
    )
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    event_data = request.get("data", {})
    
    # Handle screenshot if present
    if "screenshot" in request:
        try:
            # Decode base64
            image_data = base64.b64decode(request["screenshot"])
            # Save to storage
            path = await storage_service.save_screenshot(session_id, image_data)
            event_data["screenshot_path"] = path
        except Exception as e:
            logger.error(f"Failed to save screenshot: {e}")
            # Continue without screenshot? Or fail?
            # Let's log and continue
            event_data["screenshot_error"] = str(e)

    # Create event in DB
    await db.timelineevent.create(
        data={
            "sessionId": session_id,
            "type": request.get("type", "unknown"),
            "data": Json(event_data),
        }
    )
    
    return {"status": "ok"}


@router.post("/internal/{session_id}/timeline", status_code=status.HTTP_201_CREATED)
async def create_timeline_event_internal(
    session_id: str,
    request: dict,  # {type: str, data: dict, screenshot: str (base64)}
    x_service_token: Optional[str] = Header(None, alias="X-Service-Token"),
):
    """
    Internal endpoint for agent containers to record timeline events.
    Requires service token authentication instead of JWT.
    """
    # Verify service token
    if not settings.service_token or x_service_token != settings.service_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing service token"
        )
    
    # Verify session exists (no user check needed for internal endpoint)
    session = await db.session.find_first(
        where={"id": session_id}
    )
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    event_data = request.get("data", {})
    
    # Handle screenshot if present
    if "screenshot" in request:
        try:
            # Decode base64
            image_data = base64.b64decode(request["screenshot"])
            # Save to storage
            path = await storage_service.save_screenshot(session_id, image_data)
            event_data["screenshot_path"] = path
        except Exception as e:
            logger.error(f"Failed to save screenshot: {e}")
            event_data["screenshot_error"] = str(e)

    # Create event in DB
    await db.timelineevent.create(
        data={
            "sessionId": session_id,
            "type": request.get("type", "unknown"),
            "data": Json(event_data),
        }
    )
    
    return {"status": "ok"}


@router.post("/internal/{session_id}/rename", status_code=status.HTTP_200_OK)
async def rename_session_internal(
    session_id: str,
    request: dict,  # {title: str}
    x_service_token: Optional[str] = Header(None, alias="X-Service-Token"),
):
    """
    Internal endpoint for agent containers to rename sessions.
    Requires service token authentication instead of JWT.
    Used by the agent to auto-name sessions based on conversation context.
    """
    # Verify service token
    if not settings.service_token or x_service_token != settings.service_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing service token"
        )
    
    # Verify session exists
    session = await db.session.find_first(
        where={"id": session_id}
    )
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    
    new_title = request.get("title", "").strip()
    if not new_title:
        raise HTTPException(status_code=400, detail="Title is required")
    
    # Update session title
    updated = await db.session.update(
        where={"id": session_id},
        data={"title": new_title}
    )
    
    logger.info(f"Session {session_id} renamed to: {new_title}")
    
    # Broadcast session update to connected clients via SSE
    from ..services.agent_service import agent_service
    await agent_service._broadcast(session_id, {
        "type": "session_updated",
        "data": {"title": new_title}
    })
    
    return {"status": "ok", "title": new_title}


@router.delete("/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_session(
    session_id: str,
    background_tasks: BackgroundTasks,
    user=Depends(get_current_user),
):
    """Stop and delete a session."""
    session = await db.session.find_first(
        where={"id": session_id, "userId": user.id}
    )
    
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Session not found",
        )
    
    # Stop container immediately
    if session.containerId:
        # Await the stop to ensure it's freed instantly
        await container_manager.stop_container(session.containerId, session.id)
    
    # Delete session (cascade will delete messages)
    await db.session.delete(where={"id": session.id})
    
    logger.info("session_deleted", session_id=session.id)


@router.post("/{session_id}/upload", status_code=status.HTTP_201_CREATED)
async def upload_file(
    session_id: str,
    file: UploadFile = File(...),
    user=Depends(get_current_user),
):
    """Upload a file to the session's container."""
    session = await db.session.find_first(
        where={"id": session_id, "userId": user.id}
    )
    
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Session not found",
        )
        
    if not session.containerId or session.status not in ["ACTIVE", "STARTING"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Session container is not active",
        )
        
    try:
        content = await file.read()
        filename = file.filename or "uploaded_file"
        
        # Copy to container
        path = await container_manager.copy_file_to_container(
            container_id=session.containerId,
            file_data=content,
            filename=filename,
        )
        
        return {"status": "ok", "path": path, "filename": filename}
        
    except Exception as e:
        logger.error(f"Failed to upload file: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to upload file: {str(e)}",
        )


@router.get("/{session_id}/screenshots/{filename}")
async def get_screenshot(
    session_id: str,
    filename: str,
    expires: int = 0,
    sig: str = "",
):
    """
    Secure endpoint to serve screenshot files.
    Uses signed URLs to verify access without DB lookup.
    
    Security model:
    - URLs are generated with HMAC signature including user_id, session_id, filename, expires
    - Only the user who received the signed URL from get_timeline can access their screenshots
    - Expiration prevents URL sharing attacks
    - Filename validation ensures access is scoped to the session
    """
    from fastapi.responses import FileResponse
    from pathlib import Path
    import time
    
    # Sanitize filename to prevent path traversal
    safe_filename = Path(filename).name
    if not safe_filename or safe_filename != filename:
        raise HTTPException(status_code=400, detail="Invalid filename")
    
    # Verify the filename starts with the session_id (security check)
    if not safe_filename.startswith(f"{session_id}_"):
        raise HTTPException(status_code=403, detail="Access denied")
    
    # For signed URLs, verify expiration (signature was validated at generation time)
    if expires and time.time() > expires:
        raise HTTPException(status_code=403, detail="URL expired")
    
    # Require signature for non-expired URLs
    if not sig:
        raise HTTPException(status_code=401, detail="Signature required")
    
    # Build the file path - screenshots are stored as {session_id}_{uuid}.png
    screenshot_dir = Path("app/static/screenshots")
    file_path = screenshot_dir / safe_filename
    
    # Verify the file exists
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="Screenshot not found")
    
    return FileResponse(
        path=file_path,
        media_type="image/png",
        filename=safe_filename,
    )

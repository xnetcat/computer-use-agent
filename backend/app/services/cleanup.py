import asyncio
import logging
from ..database import db
from ..services.container_manager import container_manager
from ..config import get_settings

logger = logging.getLogger(__name__)
settings = get_settings()

async def cleanup_session(session_id: str):
    """
    Cleanup a session: stop container, generate summary, update status.
    """
    logger.info(f"Cleaning up session {session_id}")
    
    session = await db.session.find_unique(where={"id": session_id})
    if not session:
        logger.warning(f"Session {session_id} not found for cleanup")
        return

    # Stop container
    if session.containerId:
        try:
            await container_manager.stop_container(session.containerId, session.id)
        except Exception as e:
            logger.error(f"Failed to stop container for session {session_id}: {e}")

    # Generate summary
    summary = "Session concluded."
    if settings.anthropic_api_key:
        try:
            from anthropic import AsyncAnthropic
            client = AsyncAnthropic(api_key=settings.anthropic_api_key)
            
            # Fetch messages for context
            messages = await db.message.find_many(
                where={"sessionId": session_id},
                order={"createdAt": "asc"}
            )
            
            if messages:
                conversation_text = "\n".join([
                    f"{msg.role}: {msg.content}" for msg in messages
                ])
                
                response = await client.messages.create(
                    model="claude-3-haiku-20240307",
                    max_tokens=500,
                    messages=[{
                        "role": "user", 
                        "content": f"Please summarize the following computer use session in 2-3 sentences:\n\n{conversation_text}"
                    }]
                )
                summary = response.content[0].text
        except Exception as e:
            logger.error(f"Failed to generate summary: {e}")
            summary = f"Session concluded. (Summary generation failed: {e})"
    
    # Update session
    await db.session.update(
        where={"id": session_id},
        data={
            "status": "CONCLUDED",
            "summary": summary,
            "containerId": None, # Clear container ID as it's stopped
            "containerPort": None,
            "vncPort": None
        }
    )
    logger.info(f"Session {session_id} cleanup complete")


async def auto_conclude_expired_sessions():
    """
    Find and conclude sessions that have exceeded their lifespan or idle timeout.
    Idle timeout: 1 minute (unless keep-alive is active).
    """
    from datetime import datetime, timedelta, timezone
    
    async def check_and_cleanup_user_sessions(user_id: str, timeout_minutes: int):
        cutoff_time = datetime.now(timezone.utc) - timedelta(minutes=timeout_minutes)
        expired = await db.session.find_many(
            where={
                "userId": user_id,
                "status": {"in": ["PENDING", "STARTING", "ACTIVE"]},
                "isKeepAlive": False,
                "lastActiveAt": {"lt": cutoff_time}
            }
        )
        if expired:
            logger.info(f"Found {len(expired)} expired sessions for user {user_id}. Cutoff: {cutoff_time}")
            
        for s in expired:
            logger.info(f"Concurrency cleanup: {s.id} (last_active: {s.lastActiveAt})")
            await cleanup_session(s.id)

    try:
        # Get all users to check their specific timeout settings
        users = await db.user.find_many()
        
        for user in users:
            # Get user settings
            config_key = f"user_settings_{user.id}"
            user_config = await db.config.find_unique(where={"key": config_key})
            
            timeout = 10 # Default
            if user_config and user_config.value:
                timeout = user_config.value.get("timeout_minutes", 10)
                
            await check_and_cleanup_user_sessions(user.id, timeout)
                
    except Exception as e:
        logger.error(f"Error in auto_conclude_expired_sessions: {e}")


async def sync_orphan_sessions():
    """
    Find sessions marked as ACTIVE/STARTING in DB but whose containers are dead/missing.
    Mark them as ERROR so the user knows to restart.
    Called on backend startup.
    """
    try:
        # Find all active sessions
        active_sessions = await db.session.find_many(
            where={
                "status": {"in": ["ACTIVE", "STARTING"]},
                "containerId": {"not": None}
            }
        )
        
        if not active_sessions:
            logger.info("No active sessions to sync")
            return
            
        logger.info(f"Checking {len(active_sessions)} active sessions for orphans")
        
        for session in active_sessions:
            # Check if container is actually running
            container_status = await container_manager.get_container_status(session.containerId)
            
            if not container_status or container_status.lower() != "running":
                logger.warning(
                    f"Session {session.id} has dead container {session.containerId} "
                    f"(status: {container_status}). Marking as ERROR."
                )
                await db.session.update(
                    where={"id": session.id},
                    data={
                        "status": "ERROR",
                        "containerId": None,
                        "containerPort": None,
                        "vncPort": None
                    }
                )
                
        logger.info("Orphan session sync complete")
        
    except Exception as e:
        logger.error(f"Error in sync_orphan_sessions: {e}")

import asyncio
import logging
import os
import sys
import json

# Add backend to path
sys.path.append(os.path.join(os.getcwd(), "backend"))

from app.services.container_manager import container_manager
from app.agent.wrapper import AgentWrapper
from app.database import db
from app.config import get_settings

# Setup logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

async def verify_communication():
    # Cleanup first
    await container_manager.cleanup_orphaned_containers()
    await db.connect()
    
    session_id = "test-comm-session"
    
    try:
        # 1. Create Session in DB (AgentWrapper needs it)
        # We need to manually create it since we are bypassing API
        user_id = "test-user"
        # Ensure user exists
        user = await db.user.find_unique(where={"email": "test@example.com"})
        if not user:
            user = await db.user.create(data={
                "email": "test@example.com",
                "passwordHash": "dummy",
            })
            
        session = await db.session.create(data={
            "id": session_id,
            "userId": user.id,
            "title": "Test Communication",
            "status": "PENDING"
        })
        
        # 2. Start Container
        logger.info(f"Starting container for {session_id}")
        container_info = await container_manager.start_container(session_id, "dummy-key")
        
        # Update session with container info
        await db.session.update(
            where={"id": session_id},
            data={
                "containerId": container_info.container_id,
                "containerPort": container_info.novnc_port,
                "vncPort": container_info.vnc_port,
                "status": "ACTIVE",
            }
        )
        
        # 3. Test Communication via AgentWrapper
        wrapper = AgentWrapper(session_id, db)
        
        # Simulate user message
        content = {"type": "text", "text": "Hello, are you there?"}
        
        logger.info("Sending message to agent...")
        event_count = 0
        async for event in wrapper._process_user_message(content):
            logger.info(f"Received event: {event['type']}")
            event_count += 1
            if event['type'] == 'text':
                logger.info(f"Agent response: {event['data']}")
        
        if event_count > 0:
            logger.info("SUCCESS: Received events from agent!")
        else:
            logger.error("FAILURE: No events received from agent.")
            
    except Exception as e:
        logger.error(f"Verification failed: {e}")
        raise
    finally:
        # Cleanup
        logger.info("Cleaning up...")
        await container_manager.stop_container(container_info.container_id, session_id)
        await db.session.delete(where={"id": session_id})
        await db.disconnect()

if __name__ == "__main__":
    asyncio.run(verify_communication())

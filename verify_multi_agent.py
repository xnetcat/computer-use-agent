import asyncio
import logging
import os
import sys

# Add backend to path
sys.path.append(os.path.join(os.getcwd(), "backend"))

from app.services.container_manager import container_manager
from app.config import get_settings

# Setup logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

async def verify_multi_agent():
    settings = get_settings()
    logger.info(f"Settings: vnc={settings.vnc_base_port}, novnc={settings.novnc_base_port}, agent={settings.agent_base_port}")
    
    # Cleanup first
    await container_manager.cleanup_orphaned_containers()
    
    session1 = "aaaa-session-1"
    session2 = "bbbb-session-2"
    
    try:
        # Start first container
        logger.info(f"Starting container for {session1}")
        c1 = await container_manager.start_container(session1, "dummy-key")
        logger.info(f"Container 1: {c1}")
        
        # Start second container
        logger.info(f"Starting container for {session2}")
        c2 = await container_manager.start_container(session2, "dummy-key")
        logger.info(f"Container 2: {c2}")
        
        # Verify ports are different
        assert c1.vnc_port != c2.vnc_port
        assert c1.novnc_port != c2.novnc_port
        assert c1.agent_port != c2.agent_port
        
        # Verify agent ports are mapped correctly (8080 -> agent_port)
        # We can inspect docker container to verify
        import docker
        client = docker.from_env()
        
        dc1 = client.containers.get(c1.container_id)
        dc2 = client.containers.get(c2.container_id)
        
        dc1_ports = dc1.attrs['NetworkSettings']['Ports']
        dc2_ports = dc2.attrs['NetworkSettings']['Ports']
        
        logger.info(f"Container 1 Ports: {dc1_ports}")
        logger.info(f"Container 2 Ports: {dc2_ports}")
        
        assert dc1_ports['8080/tcp'][0]['HostPort'] == str(c1.agent_port)
        assert dc2_ports['8080/tcp'][0]['HostPort'] == str(c2.agent_port)
        
        logger.info("SUCCESS: Multiple agents spawned with unique ports!")
        
    except Exception as e:
        logger.error(f"Verification failed: {e}")
        raise
    finally:
        # Cleanup
        logger.info("Cleaning up...")
        if 'c1' in locals():
            await container_manager.stop_container(c1.container_id, session1)
        if 'c2' in locals():
            await container_manager.stop_container(c2.container_id, session2)

if __name__ == "__main__":
    asyncio.run(verify_multi_agent())

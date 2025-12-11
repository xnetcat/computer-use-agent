"""
Container management service for agent session containers.
Handles container lifecycle: create, start, stop, remove.
Supports both local Docker and AWS ECS with EC2 capacity provider.
"""

import asyncio
import os
import io
import tarfile
from abc import ABC, abstractmethod
from typing import Optional
from dataclasses import dataclass
import logging

from ..config import get_settings
from ..logging_config import get_logger

logger = get_logger(__name__)
settings = get_settings()


class MaxAgentsExceededError(Exception):
    """Raised when attempting to start an agent but max limit is reached."""
    pass



def get_host_for_port_access() -> str:
    """
    Determine the correct hostname to use for accessing host ports.
    - If running in Docker: use host.docker.internal (works on Docker Desktop)
    - If running on host: use localhost
    """
    is_docker = os.path.exists('/.dockerenv')
    return "host.docker.internal" if is_docker else "localhost"


@dataclass
class ContainerInfo:
    container_id: str
    vnc_port: int
    novnc_port: int
    agent_port: int
    status: str
    # ECS-specific fields
    task_arn: Optional[str] = None
    private_ip: Optional[str] = None


class ContainerManagerBase(ABC):
    """Abstract base class for container management."""
    
    @abstractmethod
    async def start_container(
        self,
        session_id: str,
        anthropic_api_key: str,
    ) -> ContainerInfo:
        """Start a new agent container for a session."""
        pass
    
    @abstractmethod
    async def stop_container(self, container_id: str, session_id: str):
        """Stop and remove a container."""
        pass
    
    @abstractmethod
    async def get_container_status(self, container_id: str) -> Optional[str]:
        """Get the status of a container."""
        pass
    
    @abstractmethod
    async def cleanup_orphaned_containers(self):
        """Clean up any containers that were left running."""
        pass
    
    @abstractmethod
    async def list_active_containers(self) -> list[dict]:
        """List all active agent containers."""
        pass
    
    @abstractmethod
    async def copy_file_to_container(
        self,
        container_id: str,
        file_data: bytes,
        filename: str,
        destination_dir: str = "/home/computeruse/uploads"
    ) -> str:
        """Copy a file to the container. Returns the full path of the saved file."""
        pass
    
    @abstractmethod
    def get_container_ports(self, container_id: str) -> Optional[tuple[int, int, int]]:
        """Get port mappings for a container."""
        pass


class DockerContainerManager(ContainerManagerBase):
    """Docker-based container manager for local development."""
    
    def __init__(self):
        import docker
        self._client: Optional[docker.DockerClient] = None
        self._port_allocations: dict[str, tuple[int, int, int]] = {}
        self._next_port_offset = 0
    
    @property
    def client(self):
        import docker
        if self._client is None:
            self._client = docker.from_env()
        return self._client
    
    def _allocate_ports(self, session_id: str) -> tuple[int, int, int]:
        """Allocate VNC, noVNC, and agent ports for a session."""
        vnc_port = settings.vnc_base_port + self._next_port_offset
        novnc_port = settings.novnc_base_port + self._next_port_offset
        agent_port = settings.agent_base_port + self._next_port_offset
        self._next_port_offset += 1
        
        if self._next_port_offset >= settings.max_containers:
            self._next_port_offset = 0
        
        self._port_allocations[session_id] = (vnc_port, novnc_port, agent_port)
        return vnc_port, novnc_port, agent_port
    
    def _release_ports(self, session_id: str):
        """Release allocated ports for a session."""
        if session_id in self._port_allocations:
            del self._port_allocations[session_id]
    
    async def start_container(
        self,
        session_id: str,
        anthropic_api_key: str,
    ) -> ContainerInfo:
        import docker
        
        # Check max agent limit
        active_containers = await self.list_active_containers()
        if len(active_containers) >= settings.max_containers:
            logger.warning("max_agents_exceeded", 
                current=len(active_containers), 
                max=settings.max_containers)
            raise MaxAgentsExceededError(
                f"Maximum of {settings.max_containers} agents already running. "
                "Please wait for an existing session to complete."
            )
        
        vnc_port, novnc_port, agent_port = self._allocate_ports(session_id)
        
        logger.info("starting_container", session_id=session_id, vnc_port=vnc_port, novnc_port=novnc_port, agent_port=agent_port)
        
        try:
            loop = asyncio.get_running_loop()
            backend_host = get_host_for_port_access()
            backend_url = f"http://{backend_host}:8000"
            
            if os.path.exists('/.dockerenv'):
                backend_url = os.environ.get("BACKEND_URL", "http://host.docker.internal:8000")
            
            container = await loop.run_in_executor(
                None,
                lambda: self.client.containers.run(
                    settings.agent_image,
                    detach=True,
                    name=f"agent-{session_id[:8]}",
                    environment={
                        "ANTHROPIC_API_KEY": anthropic_api_key,
                        "SESSION_ID": session_id,
                        "BACKEND_URL": backend_url,
                        "SERVICE_TOKEN": settings.service_token,
                        "DISPLAY_NUM": "1",
                        "WIDTH": "1024",
                        "HEIGHT": "768",
                        "DISPLAY": ":1",
                    },
                    ports={
                        "5900/tcp": vnc_port,
                        "6080/tcp": novnc_port,
                        "8080/tcp": agent_port,
                    },
                    labels={
                        "app": "computer-use-agent",
                        "session_id": session_id,
                    },
                    remove=False,
                )
            )
            
            logger.info("container_started", container_id=container.id, session_id=session_id)
            
            return ContainerInfo(
                container_id=container.id,
                vnc_port=vnc_port,
                novnc_port=novnc_port,
                agent_port=agent_port,
                status="running",
            )
            
        except docker.errors.ImageNotFound:
            self._release_ports(session_id)
            logger.error("agent_image_not_found", image=settings.agent_image)
            raise RuntimeError(f"Agent image not found: {settings.agent_image}")
        
        except docker.errors.APIError as e:
            self._release_ports(session_id)
            logger.error("docker_api_error", error=str(e))
            raise RuntimeError(f"Failed to start container: {e}")
    
    async def stop_container(self, container_id: str, session_id: str):
        import docker
        try:
            loop = asyncio.get_running_loop()
            
            def stop_and_remove():
                try:
                    container = self.client.containers.get(container_id)
                    container.stop(timeout=10)
                    container.remove()
                except docker.errors.NotFound:
                    logger.warning("container_not_found_for_stop", container_id=container_id)
            
            await loop.run_in_executor(None, stop_and_remove)
            self._release_ports(session_id)
            logger.info("container_stopped", container_id=container_id)
            
        except Exception as e:
            logger.error("error_stopping_container", container_id=container_id, error=str(e))
    
    async def get_container_status(self, container_id: str) -> Optional[str]:
        import docker
        try:
            loop = asyncio.get_running_loop()
            container = await loop.run_in_executor(
                None,
                lambda: self.client.containers.get(container_id)
            )
            return container.status
        except docker.errors.NotFound:
            return None
        except Exception as e:
            logger.error("error_getting_container_status", error=str(e))
            return None
    
    async def cleanup_orphaned_containers(self):
        try:
            loop = asyncio.get_running_loop()
            
            def cleanup():
                containers = self.client.containers.list(
                    filters={"label": "app=computer-use-agent"}
                )
                for container in containers:
                    try:
                        container.stop(timeout=5)
                        container.remove()
                        logger.info("cleaned_up_orphaned_container", container_id=container.id)
                    except Exception as e:
                        logger.warning("failed_cleanup_container", container_id=container.id, error=str(e))
            
            await loop.run_in_executor(None, cleanup)
            
        except Exception as e:
            logger.error("error_during_cleanup", error=str(e))

    async def list_active_containers(self) -> list[dict]:
        try:
            loop = asyncio.get_running_loop()
            containers = await loop.run_in_executor(
                None,
                lambda: self.client.containers.list(
                    filters={"label": "app=computer-use-agent"}
                )
            )
            return [
                {
                    "id": c.id,
                    "name": c.name,
                    "status": c.status,
                    "labels": c.labels
                }
                for c in containers
            ]
        except Exception as e:
            logger.error("error_listing_containers", error=str(e))
            return []
    
    async def copy_file_to_container(
        self,
        container_id: str,
        file_data: bytes,
        filename: str,
        destination_dir: str = "/home/computeruse/uploads"
    ) -> str:
        try:
            loop = asyncio.get_running_loop()
            
            def ensure_dir_and_copy():
                container = self.client.containers.get(container_id)
                container.exec_run(f"mkdir -p {destination_dir}")
                
                tar_stream = io.BytesIO()
                with tarfile.open(fileobj=tar_stream, mode='w') as tar:
                    tarinfo = tarfile.TarInfo(name=filename)
                    tarinfo.size = len(file_data)
                    tar.addfile(tarinfo, io.BytesIO(file_data))
                
                tar_stream.seek(0)
                container.put_archive(destination_dir, tar_stream)
                
                return os.path.join(destination_dir, filename)

            path = await loop.run_in_executor(None, ensure_dir_and_copy)
            logger.info("file_uploaded", container_id=container_id, filename=filename, path=path)
            return path

        except Exception as e:
            logger.error("error_copying_file", container_id=container_id, error=str(e))
            raise RuntimeError(f"Failed to copy file to container: {e}")

    def get_container_ports(self, container_id: str) -> Optional[tuple[int, int, int]]:
        import docker
        try:
            container = self.client.containers.get(container_id)
            container.reload()
            
            ports = container.attrs.get('NetworkSettings', {}).get('Ports', {})
            
            vnc_data = ports.get('5900/tcp')
            novnc_data = ports.get('6080/tcp')
            agent_data = ports.get('8080/tcp')
            
            if not all([vnc_data, novnc_data, agent_data]):
                logger.warning(f"Incomplete port mappings for container {container_id}: {ports}")
                return None
            
            vnc_port = int(vnc_data[0]['HostPort']) if vnc_data else None
            novnc_port = int(novnc_data[0]['HostPort']) if novnc_data else None
            agent_port = int(agent_data[0]['HostPort']) if agent_data else None
            
            if not all([vnc_port, novnc_port, agent_port]):
                return None
            
            return (vnc_port, novnc_port, agent_port)
            
        except docker.errors.NotFound:
            logger.warning(f"Container {container_id} not found")
            return None
        except Exception as e:
            logger.error(f"Error getting container ports: {e}", exc_info=True)
            return None


class ECSContainerManager(ContainerManagerBase):
    """AWS ECS EC2-based container manager with capacity provider for production."""
    
    def __init__(self):
        import boto3
        self._ecs_client = boto3.client('ecs', region_name=settings.aws_region)
        self._s3_client = boto3.client('s3', region_name=settings.aws_region)
        self._task_arns: dict[str, str] = {}  # session_id -> task_arn
    
    async def start_container(
        self,
        session_id: str,
        anthropic_api_key: str,
    ) -> ContainerInfo:
        loop = asyncio.get_running_loop()
        
        # Check max agent limit before starting
        active_containers = await self.list_active_containers()
        if len(active_containers) >= settings.max_containers:
            logger.warning("max_agents_exceeded", 
                current=len(active_containers), 
                max=settings.max_containers)
            raise MaxAgentsExceededError(
                f"Maximum of {settings.max_containers} agents already running. "
                "Please wait for an existing session to complete."
            )
        
        logger.info("starting_ecs_task", session_id=session_id)
        
        try:
            def run_task():
                # Use capacity provider strategy instead of direct launch type
                # This allows ECS to use the warm pool via the capacity provider
                response = self._ecs_client.run_task(
                    cluster=settings.ecs_cluster_arn,
                    taskDefinition=settings.agent_task_definition,
                    capacityProviderStrategy=[
                        {
                            'capacityProvider': f'{settings.agent_task_definition}-cp',
                            'weight': 1,
                            'base': 0,
                        }
                    ],

                    networkConfiguration={
                        'awsvpcConfiguration': {
                            'subnets': settings.ecs_subnets.split(','),
                            'securityGroups': settings.ecs_security_groups.split(','),
                            'assignPublicIp': 'DISABLED'  # EC2 instances in private subnets
                        }
                    },
                    overrides={
                        'containerOverrides': [{
                            'name': 'agent',
                            'environment': [
                                {'name': 'ANTHROPIC_API_KEY', 'value': anthropic_api_key},
                                {'name': 'SESSION_ID', 'value': session_id},
                                {'name': 'BACKEND_URL', 'value': settings.backend_url},
                                {'name': 'SERVICE_TOKEN', 'value': settings.service_token},
                            ]
                        }]
                    },
                    tags=[
                        {'key': 'app', 'value': 'computer-use-agent'},
                        {'key': 'session_id', 'value': session_id},
                    ]
                )
                return response
            
            response = await loop.run_in_executor(None, run_task)
            
            if not response.get('tasks'):
                failures = response.get('failures', [])
                raise RuntimeError(f"Failed to run ECS task: {failures}")
            
            task = response['tasks'][0]
            task_arn = task['taskArn']
            self._task_arns[session_id] = task_arn
            
            # Wait for task to be running and get IP
            private_ip = await self._wait_for_task_ip(task_arn)
            
            logger.info("ecs_task_started", task_arn=task_arn, session_id=session_id, private_ip=private_ip)
            
            return ContainerInfo(
                container_id=task_arn,  # Use task ARN as container ID
                vnc_port=5900,
                novnc_port=6080,
                agent_port=8080,
                status="running",
                task_arn=task_arn,
                private_ip=private_ip,
            )
            
        except Exception as e:
            logger.error("error_starting_ecs_task", error=str(e))
            raise RuntimeError(f"Failed to start ECS task: {e}")
    
    async def _wait_for_task_ip(self, task_arn: str, timeout: int = 120) -> Optional[str]:
        """Wait for ECS task to be running and return its public IP.
        
        For EC2 launch type, we query the EC2 instance's public IP.
        """
        import boto3
        ec2_client = boto3.client('ec2', region_name=settings.aws_region)
        loop = asyncio.get_running_loop()
        start_time = asyncio.get_event_loop().time()
        
        while asyncio.get_event_loop().time() - start_time < timeout:
            def describe_task():
                return self._ecs_client.describe_tasks(
                    cluster=settings.ecs_cluster_arn,
                    tasks=[task_arn]
                )
            
            response = await loop.run_in_executor(None, describe_task)
            
            if response.get('tasks'):
                task = response['tasks'][0]
                status = task.get('lastStatus')
                
                if status == 'RUNNING':
                    # For EC2 launch type, get public IP from EC2 instance
                    container_instance_arn = task.get('containerInstanceArn')
                    if container_instance_arn:
                        # Get container instance details
                        def get_container_instance():
                            return self._ecs_client.describe_container_instances(
                                cluster=settings.ecs_cluster_arn,
                                containerInstances=[container_instance_arn]
                            )
                        
                        ci_response = await loop.run_in_executor(None, get_container_instance)
                        if ci_response.get('containerInstances'):
                            ec2_instance_id = ci_response['containerInstances'][0].get('ec2InstanceId')
                            if ec2_instance_id:
                                # Get EC2 instance public IP
                                def get_instance():
                                    return ec2_client.describe_instances(InstanceIds=[ec2_instance_id])
                                
                                ec2_response = await loop.run_in_executor(None, get_instance)
                                if ec2_response.get('Reservations'):
                                    instance = ec2_response['Reservations'][0]['Instances'][0]
                                    public_ip = instance.get('PublicIpAddress')
                                    if public_ip:
                                        logger.info("got_public_ip", task_arn=task_arn, public_ip=public_ip)
                                        return public_ip
                                    # Fallback to private IP if no public
                                    private_ip = instance.get('PrivateIpAddress')
                                    logger.warning("no_public_ip_fallback_private", task_arn=task_arn, private_ip=private_ip)
                                    return private_ip
                    
                    # Fallback: get private IP from ENI (for Fargate tasks)
                    attachments = task.get('attachments', [])
                    for attachment in attachments:
                        if attachment.get('type') == 'ElasticNetworkInterface':
                            for detail in attachment.get('details', []):
                                if detail.get('name') == 'privateIPv4Address':
                                    return detail.get('value')
                
                elif status in ['STOPPED', 'DEACTIVATING']:
                    raise RuntimeError(f"ECS task stopped unexpectedly: {task.get('stoppedReason')}")
            
            await asyncio.sleep(2)
        
        raise RuntimeError(f"Timeout waiting for ECS task {task_arn} to start")
    
    async def stop_container(self, container_id: str, session_id: str):
        loop = asyncio.get_running_loop()
        
        try:
            def stop_task():
                # container_id is task_arn for ECS
                self._ecs_client.stop_task(
                    cluster=settings.ecs_cluster_arn,
                    task=container_id,
                    reason='Session concluded'
                )
            
            await loop.run_in_executor(None, stop_task)
            
            if session_id in self._task_arns:
                del self._task_arns[session_id]
            
            logger.info("ecs_task_stopped", task_arn=container_id)
            
        except Exception as e:
            logger.error("error_stopping_ecs_task", task_arn=container_id, error=str(e))
    
    async def get_container_status(self, container_id: str) -> Optional[str]:
        loop = asyncio.get_running_loop()
        
        try:
            def describe_task():
                return self._ecs_client.describe_tasks(
                    cluster=settings.ecs_cluster_arn,
                    tasks=[container_id]
                )
            
            response = await loop.run_in_executor(None, describe_task)
            
            if response.get('tasks'):
                status = response['tasks'][0].get('lastStatus', '').lower()
                # Map ECS status to Docker-like status
                status_map = {
                    'running': 'running',
                    'pending': 'starting',
                    'provisioning': 'starting',
                    'stopped': 'exited',
                    'deactivating': 'stopping',
                }
                return status_map.get(status, status)
            
            return None
            
        except Exception as e:
            logger.error("error_getting_ecs_task_status", error=str(e))
            return None
    
    async def cleanup_orphaned_containers(self):
        """Clean up orphaned ECS tasks."""
        loop = asyncio.get_running_loop()
        
        try:
            def list_and_stop():
                # List running tasks with our tag
                response = self._ecs_client.list_tasks(
                    cluster=settings.ecs_cluster_arn,
                    desiredStatus='RUNNING'
                )
                
                task_arns = response.get('taskArns', [])
                if not task_arns:
                    return
                
                # Describe to filter by our tags
                describe_response = self._ecs_client.describe_tasks(
                    cluster=settings.ecs_cluster_arn,
                    tasks=task_arns
                )
                
                for task in describe_response.get('tasks', []):
                    tags = {t['key']: t['value'] for t in task.get('tags', [])}
                    if tags.get('app') == 'computer-use-agent':
                        try:
                            self._ecs_client.stop_task(
                                cluster=settings.ecs_cluster_arn,
                                task=task['taskArn'],
                                reason='Orphaned container cleanup'
                            )
                            logger.info("cleaned_up_orphaned_ecs_task", task_arn=task['taskArn'])
                        except Exception as e:
                            logger.warning("failed_cleanup_ecs_task", task_arn=task['taskArn'], error=str(e))
            
            await loop.run_in_executor(None, list_and_stop)
            
        except Exception as e:
            logger.error("error_during_ecs_cleanup", error=str(e))

    async def list_active_containers(self) -> list[dict]:
        loop = asyncio.get_running_loop()
        
        try:
            def list_tasks():
                response = self._ecs_client.list_tasks(
                    cluster=settings.ecs_cluster_arn,
                    desiredStatus='RUNNING'
                )
                
                task_arns = response.get('taskArns', [])
                if not task_arns:
                    return []
                
                describe_response = self._ecs_client.describe_tasks(
                    cluster=settings.ecs_cluster_arn,
                    tasks=task_arns
                )
                
                results = []
                for task in describe_response.get('tasks', []):
                    tags = {t['key']: t['value'] for t in task.get('tags', [])}
                    if tags.get('app') == 'computer-use-agent':
                        results.append({
                            "id": task['taskArn'],
                            "name": f"agent-{tags.get('session_id', 'unknown')[:8]}",
                            "status": task.get('lastStatus', '').lower(),
                            "labels": tags
                        })
                
                return results
            
            return await loop.run_in_executor(None, list_tasks)
            
        except Exception as e:
            logger.error("error_listing_ecs_tasks", error=str(e))
            return []
    
    async def copy_file_to_container(
        self,
        container_id: str,
        file_data: bytes,
        filename: str,
        destination_dir: str = "/home/computeruse/uploads"
    ) -> str:
        """
        Upload file to S3 for ECS task to download.
        Returns S3 path that agent should download from.
        """
        loop = asyncio.get_running_loop()
        
        try:
            # Extract session_id from task ARN or use container_id
            # Task ARN format: arn:aws:ecs:region:account:task/cluster/task-id
            task_id = container_id.split('/')[-1] if '/' in container_id else container_id
            
            s3_key = f"uploads/{task_id}/{filename}"
            
            def upload_to_s3():
                self._s3_client.put_object(
                    Bucket=settings.s3_bucket_name,
                    Key=s3_key,
                    Body=file_data
                )
                return f"s3://{settings.s3_bucket_name}/{s3_key}"
            
            s3_path = await loop.run_in_executor(None, upload_to_s3)
            
            logger.info("file_uploaded_to_s3", task_arn=container_id, filename=filename, s3_path=s3_path)
            
            # Return a special path that indicates S3 location
            # Agent will need to download from this path
            return s3_path

        except Exception as e:
            logger.error("error_uploading_to_s3", container_id=container_id, error=str(e))
            raise RuntimeError(f"Failed to upload file to S3: {e}")

    def get_container_ports(self, container_id: str) -> Optional[tuple[int, int, int]]:
        """
        For ECS, return standard ports. Actual access is via task private IP.
        """
        # ECS tasks use fixed internal ports
        return (5900, 6080, 8080)


def get_container_manager() -> ContainerManagerBase:
    """Factory function to get appropriate container manager based on environment."""
    if settings.environment == "prod" and settings.ecs_cluster_arn:
        logger.info("Using ECS container manager")
        return ECSContainerManager()
    else:
        logger.info("Using Docker container manager")
        return DockerContainerManager()


# Global container manager instance
container_manager = get_container_manager()

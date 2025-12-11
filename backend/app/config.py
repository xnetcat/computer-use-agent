from pydantic_settings import BaseSettings
from pydantic import field_validator
from functools import lru_cache
from typing import Optional
import os


class Settings(BaseSettings):
    # Database
    database_url: str = "postgresql://postgres:postgres@localhost:5432/sessions"
    
    # JWT Authentication
    jwt_secret: str = "your-secret-key-change-in-production"
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 60 * 24 * 7  # 7 days
    
    # Environment
    environment: str = "dev"  # dev, prod
    
    # S3 Storage
    aws_access_key_id: str = ""
    aws_secret_access_key: str = ""
    aws_region: str = "us-east-1"
    s3_bucket_name: str = ""
    
    # Anthropic API
    anthropic_api_key: str = ""
    
    # Container settings
    agent_image: str = "agent:latest"
    vnc_base_port: int = 5900
    novnc_base_port: int = 6080
    agent_base_port: int = 8080
    max_containers: int = 10
    
    # VNC URL configuration
    vnc_host: str = "localhost"  # Override with VNC_HOST env var for Docker/production
    novnc_base_url: Optional[str] = None  # Override with NOVNC_BASE_URL for production
    
    # Internal service token for agent containers
    service_token: str = ""  # Set via SERVICE_TOKEN env var
    
    # ECS settings (for AWS deployment)
    ecs_cluster_arn: str = ""  # Set via ECS_CLUSTER_ARN env var
    agent_task_definition: str = "agent"  # Set via AGENT_TASK_DEFINITION env var
    ecs_subnets: str = ""  # Comma-separated subnet IDs
    ecs_security_groups: str = ""  # Comma-separated security group IDs
    backend_url: str = ""  # Public backend URL for agent callbacks
    
    def get_vnc_host(self) -> str:
        """Get VNC host, auto-detecting Docker environment if not explicitly set."""
        if self.vnc_host != "localhost" or os.environ.get("VNC_HOST"):
            return self.vnc_host
        # Auto-detect: if running in Docker, use host.docker.internal
        if os.path.exists('/.dockerenv'):
            return os.environ.get('VNC_HOST', 'host.docker.internal')
        return self.vnc_host
    
    # CORS
    cors_origins: str | list[str] = ["http://localhost:3000", "http://localhost:5173"]
    
    @field_validator("cors_origins", mode="before")
    @classmethod
    def parse_cors_origins(cls, v):
        if isinstance(v, str) and not v.startswith("["):
            return [i.strip() for i in v.split(",")]
        return v
    
    class Config:
        env_file = ".env"
        env_file_encoding = "utf-8"
        extra = "ignore"


@lru_cache
def get_settings() -> Settings:
    return Settings()

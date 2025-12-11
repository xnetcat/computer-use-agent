import os
import boto3
from botocore.exceptions import ClientError
from pathlib import Path
from uuid import uuid4
import logging
from ..config import get_settings

logger = logging.getLogger(__name__)
settings = get_settings()

class StorageService:
    def __init__(self):
        self.s3_client = None
        if settings.environment == "prod":
            try:
                self.s3_client = boto3.client(
                    "s3",
                    aws_access_key_id=settings.aws_access_key_id,
                    aws_secret_access_key=settings.aws_secret_access_key,
                    region_name=settings.aws_region
                )
            except Exception as e:
                logger.error(f"Failed to initialize S3 client: {e}")

    async def save_screenshot(self, session_id: str, data: bytes) -> str:
        """
        Save screenshot to S3 (prod) or local disk (dev).
        Returns the path or URL of the saved file.
        """
        filename = f"{session_id}/{uuid4().hex}.png"
        
        if settings.environment == "prod" and self.s3_client:
            try:
                self.s3_client.put_object(
                    Bucket=settings.s3_bucket_name,
                    Key=filename,
                    Body=data,
                    ContentType="image/png"
                )
                return f"s3://{settings.s3_bucket_name}/{filename}"
            except ClientError as e:
                logger.error(f"Failed to upload to S3: {e}")
                # Fallback to local storage or raise? For now, raise.
                raise e
        else:
            # Local storage
            static_dir = Path("app/static/screenshots")
            static_dir.mkdir(parents=True, exist_ok=True)
            
            file_path = static_dir / f"{session_id}_{uuid4().hex}.png"
            
            # Write file
            with open(file_path, "wb") as f:
                f.write(data)
                
            # Return relative path for serving
            return str(file_path)

    def get_public_url(self, path: str) -> str:
        """Get public URL for a file (presigned for S3, static for local)."""
        if path.startswith("s3://"):
            if not self.s3_client:
                return path
            
            # Parse bucket and key
            # s3://bucket/key
            try:
                parts = path.replace("s3://", "").split("/", 1)
                if len(parts) != 2:
                    return path
                bucket, key = parts
                
                url = self.s3_client.generate_presigned_url(
                    'get_object',
                    Params={'Bucket': bucket, 'Key': key},
                    ExpiresIn=3600
                )
                return url
            except Exception as e:
                logger.error(f"Failed to generate presigned URL: {e}")
                return path
        
        # Local storage
        # Convert app/static/screenshots/x.png -> /static/screenshots/x.png
        if path.startswith("app/static/"):
            return "/" + path.replace("app/static/", "static/")
            
        return path

storage_service = StorageService()

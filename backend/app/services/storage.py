import boto3
from botocore.exceptions import ClientError
from pathlib import Path
from uuid import uuid4
import logging
import hmac
import hashlib
import time
from ..config import get_settings

logger = logging.getLogger(__name__)
settings = get_settings()

# Signed URL expiration time (1 hour)
SIGNED_URL_EXPIRY_SECONDS = 3600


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
                raise e
        else:
            # Local storage
            static_dir = Path("app/static/screenshots")
            static_dir.mkdir(parents=True, exist_ok=True)
            
            file_path = static_dir / f"{session_id}_{uuid4().hex}.png"
            
            with open(file_path, "wb") as f:
                f.write(data)
                
            return str(file_path)

    def _generate_signature(self, session_id: str, filename: str, user_id: str, expires: int) -> str:
        """Generate HMAC signature for a screenshot URL."""
        message = f"{session_id}:{filename}:{user_id}:{expires}"
        signature = hmac.new(
            settings.jwt_secret.encode(),
            message.encode(),
            hashlib.sha256
        ).hexdigest()
        return signature

    def verify_signature(self, session_id: str, filename: str, user_id: str, expires: int, signature: str) -> bool:
        """Verify the HMAC signature for a screenshot URL."""
        # Check expiration first
        if time.time() > expires:
            return False
        
        expected = self._generate_signature(session_id, filename, user_id, expires)
        return hmac.compare_digest(expected, signature)

    def get_signed_url(self, path: str, user_id: str) -> str:
        """Get signed URL for a file (presigned for S3, signed URL for local)."""
        if path.startswith("s3://"):
            if not self.s3_client:
                return path
            
            try:
                parts = path.replace("s3://", "").split("/", 1)
                if len(parts) != 2:
                    return path
                bucket, key = parts
                
                url = self.s3_client.generate_presigned_url(
                    'get_object',
                    Params={'Bucket': bucket, 'Key': key},
                    ExpiresIn=SIGNED_URL_EXPIRY_SECONDS
                )
                return url
            except Exception as e:
                logger.error(f"Failed to generate presigned URL: {e}")
                return path
        
        # Local storage - generate signed URL
        if path.startswith("app/static/screenshots/"):
            filename = path.replace("app/static/screenshots/", "")
            if "_" in filename:
                session_id = filename.split("_")[0]
                expires = int(time.time()) + SIGNED_URL_EXPIRY_SECONDS
                signature = self._generate_signature(session_id, filename, user_id, expires)
                return f"/api/sessions/{session_id}/screenshots/{filename}?expires={expires}&sig={signature}"
            return "/static/screenshots/" + filename
            
        return path

    def get_public_url(self, path: str) -> str:
        """Get public URL without signature - only for backward compatibility."""
        if path.startswith("app/static/screenshots/"):
            filename = path.replace("app/static/screenshots/", "")
            if "_" in filename:
                session_id = filename.split("_")[0]
                return f"/api/sessions/{session_id}/screenshots/{filename}"
            return "/static/screenshots/" + filename
        return path


storage_service = StorageService()

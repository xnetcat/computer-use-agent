from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from contextlib import asynccontextmanager
from prisma import Prisma

from .config import get_settings
from .api import sessions, messages
from .auth import routes as auth_routes
from .database import db
from .logging_config import setup_logging

# Setup logging
setup_logging()


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manage application lifecycle - connect/disconnect database."""
    await db.connect()
    from .services.container_manager import container_manager
    await container_manager.cleanup_orphaned_containers()
    
    # Sync DB sessions with actual container state
    from .services.cleanup import sync_orphan_sessions
    await sync_orphan_sessions()
    
    # Start background cleanup task
    from .services.cleanup import auto_conclude_expired_sessions
    import asyncio
    
    async def cleanup_loop():
        while True:
            try:
                await asyncio.sleep(60) # check every minute
                await auto_conclude_expired_sessions()
            except asyncio.CancelledError:
                break
            except Exception as e:
                print(f"Error in cleanup loop: {e}")
                await asyncio.sleep(60) # wait before retrying
                
    cleanup_task = asyncio.create_task(cleanup_loop())
    
    yield
    
    # Shutdown
    cleanup_task.cancel()
    try:
        await cleanup_task
    except asyncio.CancelledError:
        pass
        
    await db.disconnect()


def create_app() -> FastAPI:
    """Create and configure the FastAPI application."""
    settings = get_settings()
    
    app = FastAPI(
        title="Computer Use Agent API",
        description="Backend API for Claude Computer Use Agent session management",
        version="1.0.0",
        lifespan=lifespan,
    )
    
    # Configure CORS
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    
    # Include routers
    app.include_router(auth_routes.router, prefix="/auth", tags=["Authentication"])
    app.include_router(sessions.router, prefix="/api/sessions", tags=["Sessions"])
    app.include_router(messages.router, prefix="/api/sessions", tags=["Messages"])
    from .api import ws
    app.include_router(ws.router, prefix="/api/sessions", tags=["WebSocket"])
    from .api import settings
    app.include_router(settings.router, prefix="/api/settings", tags=["Settings"])
    
    @app.get("/health")
    async def health_check():
        """Health check endpoint."""
        return {"status": "healthy"}
    
    # Mount static files for local development
    from fastapi.staticfiles import StaticFiles
    import os
    
    os.makedirs("app/static", exist_ok=True)
    app.mount("/static", StaticFiles(directory="app/static"), name="static")
    
    return app


app = create_app()

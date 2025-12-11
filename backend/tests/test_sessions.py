import pytest
from unittest.mock import MagicMock, AsyncMock
from fastapi import status

from app.services.container_manager import MaxAgentsExceededError


def test_create_session(client, mock_container_manager, mock_db):
    """Test successful session creation."""
    from app.auth.dependencies import get_current_user
    from app.main import app
    
    async def mock_get_current_user():
        return MagicMock(id="test-user", email="test@example.com")
        
    app.dependency_overrides[get_current_user] = mock_get_current_user
    
    try:
        response = client.post(
            "/api/sessions",
            json={"title": "My New Session"}
        )
        
        assert response.status_code == status.HTTP_201_CREATED
        data = response.json()
        assert data["id"] == "test-session"
        assert data["status"] == "PENDING"
        
        mock_db.session.create.assert_called_once()
    finally:
        app.dependency_overrides.clear()


def test_list_sessions(client, mock_db):
    """Test listing sessions."""
    from app.auth.dependencies import get_current_user
    from app.main import app
    
    async def mock_get_current_user():
        return MagicMock(id="test-user", email="test@example.com")
        
    app.dependency_overrides[get_current_user] = mock_get_current_user
    
    # Mock return value
    mock_session = MagicMock(
        id="test-session",
        userId="test-user",
        title="Test Session",
        status="ACTIVE",
        containerId="cid",
        containerPort=6080,
        vncPort=5900,
        containerHost="localhost",
        createdAt="2024-01-01T00:00:00Z",
        updatedAt="2024-01-01T00:00:00Z",
        lastActiveAt="2024-01-01T00:00:00Z",
        isKeepAlive=False,
    )
    mock_db.session.find_many = AsyncMock(return_value=[mock_session])
    mock_db.session.count = AsyncMock(return_value=1)
    
    try:
        response = client.get("/api/sessions")
        assert response.status_code == status.HTTP_200_OK
        data = response.json()
        assert len(data["sessions"]) == 1
        assert data["total"] == 1
    finally:
        app.dependency_overrides.clear()


def test_max_agents_exceeded_error():
    """Test MaxAgentsExceededError exception properties."""
    error = MaxAgentsExceededError("Test message")
    assert str(error) == "Test message"
    assert isinstance(error, Exception)


def test_create_session_max_agents_exceeded(client, mock_db, monkeypatch):
    """Test that 503 is returned when max agents limit is reached."""
    mock_cm = MagicMock()
    mock_cm.start_container = AsyncMock(
        side_effect=MaxAgentsExceededError("Maximum of 10 agents already running")
    )
    monkeypatch.setattr("app.api.sessions.container_manager", mock_cm)
    
    # Mock the auth dependency to return a test user
    async def mock_get_current_user():
        return MagicMock(id="test-user", email="test@example.com")
    
    from app.auth.dependencies import get_current_user
    from app.main import app
    app.dependency_overrides[get_current_user] = mock_get_current_user
    
    try:
        response = client.post(
            "/api/sessions",
            json={"title": "Test Session"}
        )
        
        assert response.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        data = response.json()
        assert data["detail"]["code"] == "MAX_AGENTS_EXCEEDED"
        assert "Maximum of 10 agents" in data["detail"]["message"]
    finally:
        app.dependency_overrides.clear()


def test_restart_session_max_agents_exceeded(client, mock_db, monkeypatch):
    """Test that 503 is returned when max agents limit is reached during restart."""
    mock_cm = MagicMock()
    mock_cm.stop_container = AsyncMock()
    mock_cm.start_container = AsyncMock(
        side_effect=MaxAgentsExceededError("Maximum of 10 agents already running")
    )
    monkeypatch.setattr("app.api.sessions.container_manager", mock_cm)
    
    mock_session = MagicMock(
        id="test-session",
        userId="test-user",
        status="ERROR",
        containerId=None,
        containerPort=None,
        vncPort=None,
        title="Test",
        createdAt="2024-01-01T00:00:00Z",
        updatedAt="2024-01-01T00:00:00Z",
        lastActiveAt="2024-01-01T00:00:00Z",
        isKeepAlive=False,
    )
    mock_db.session.find_first = AsyncMock(return_value=mock_session)
    mock_db.session.update = AsyncMock(return_value=mock_session)
    
    # Mock the auth dependency
    async def mock_get_current_user():
        return MagicMock(id="test-user", email="test@example.com")
    
    from app.auth.dependencies import get_current_user
    from app.main import app
    app.dependency_overrides[get_current_user] = mock_get_current_user
    
    try:
        response = client.post("/api/sessions/test-session/restart")
        
        # Verify response status and error code
        assert response.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        data = response.json()
        assert data["detail"]["code"] == "MAX_AGENTS_EXCEEDED"
    finally:
        app.dependency_overrides.clear()

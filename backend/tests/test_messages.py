import pytest
from unittest.mock import MagicMock, AsyncMock
from fastapi import status

def test_send_message(client, mock_db):
    """Test sending a message to a session."""
    from app.auth.dependencies import get_current_user
    from app.main import app
    
    async def mock_get_current_user():
        return MagicMock(id="test-user", email="test@example.com")
    app.dependency_overrides[get_current_user] = mock_get_current_user
    
    mock_session = MagicMock(
        id="test-session",
        userId="test-user",
        status="ACTIVE",
        containerId="cid",
        createdAt="2024-01-01T00:00:00Z"
    )
    mock_db.session.find_first = AsyncMock(return_value=mock_session)
    mock_db.session.update = AsyncMock()
    
    mock_msg = MagicMock(
        id="msg-1",
        createdAt=MagicMock(isoformat=lambda: "2024-01-01T00:00:00Z")
    )
    mock_db.message.create = AsyncMock(return_value=mock_msg)
    
    # Mock Agent Service
    with pytest.MonkeyPatch.context() as m:
        mock_agent_service = MagicMock()
        mock_agent_service.process_message = AsyncMock()
        m.setattr("app.services.agent_service.agent_service", mock_agent_service)
        
        try:
            response = client.post(
                "/api/sessions/test-session/messages",
                json={"content": "Hello World"}
            )
            
            assert response.status_code == status.HTTP_200_OK
            data = response.json()
            assert data["content"] == "Hello World"
            
            mock_agent_service.process_message.assert_called_once()
            args = mock_agent_service.process_message.call_args
            assert args[0][0] == "test-session"
            assert args[0][1] == {"type": "text", "text": "Hello World"}
            
        finally:
            app.dependency_overrides.clear()

def test_stream_events(client, mock_db):
    """Test connecting to SSE stream."""
    from app.auth.dependencies import get_current_user
    from app.main import app
    
    async def mock_get_current_user():
        return MagicMock(id="test-user")
    app.dependency_overrides[get_current_user] = mock_get_current_user
    
    mock_session = MagicMock(
        id="test-session",
        userId="test-user",
        status="ACTIVE",
        containerId="cid",
        vncPort=5900,
        containerPort=6080
    )
    mock_db.session.find_first = AsyncMock(return_value=mock_session)
    mock_db.message.find_many = AsyncMock(return_value=[])
    
    # Mock Agent Service Subscribe
    async def mock_subscribe(session_id):
        yield {"type": "test", "data": "foo"}
        
    with pytest.MonkeyPatch.context() as m:
        mock_agent_service = MagicMock()
        mock_agent_service.subscribe = mock_subscribe
        mock_agent_service.is_task_running = MagicMock(return_value=False)
        m.setattr("app.services.agent_service.agent_service", mock_agent_service)
        
        try:
            with client.stream("GET", "/api/sessions/test-session/stream") as response:
                assert response.status_code == 200
                lines = list(response.iter_lines())
                assert any("connected" in line for line in lines)
                assert any("test" in line for line in lines)
        finally:
            app.dependency_overrides.clear()

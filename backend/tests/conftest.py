import pytest
from fastapi.testclient import TestClient
from unittest.mock import AsyncMock, MagicMock
from app.main import app
from app.services.container_manager import container_manager
from app.database import db

@pytest.fixture
def client():
    return TestClient(app)

@pytest.fixture
def mock_container_manager(monkeypatch):
    mock = MagicMock()
    mock.start_container = AsyncMock(return_value=MagicMock(
        container_id="test-container",
        vnc_port=5900,
        novnc_port=6080,
        status="running"
    ))
    mock.stop_container = AsyncMock()
    monkeypatch.setattr("app.api.sessions.container_manager", mock)
    return mock

@pytest.fixture(autouse=True)
def mock_db(monkeypatch):
    # Mock Prisma DB interactions
    mock_db = MagicMock()
    mock_db.session.find_many = AsyncMock(return_value=[])
    mock_db.session.create = AsyncMock(return_value=MagicMock(
        id="test-session",
        userId="test-user",
        title="Test Session",
        status="PENDING",
        containerId=None,
        createdAt="2024-01-01T00:00:00Z",
        updatedAt="2024-01-01T00:00:00Z"
    ))
    mock_db.session.update = AsyncMock()
    mock_db.session.find_first = AsyncMock()
    mock_db.session.delete = AsyncMock()
    monkeypatch.setattr("app.api.sessions.db", mock_db)
    return mock_db

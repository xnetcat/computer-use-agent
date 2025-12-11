Author: Jakub Kot (xnetcat)

# Computer Use Agent - Backend Rebuild

FastAPI backend for the Anthropic Computer Use Agent, managed with Docker and Prisma. Decouples agent logic from the UI using a session-based architecture.

## 🏗️ Architecture

The system consists of a central FastAPI backend that manages user sessions and spawns isolated Docker containers for each agent task.

```mermaid
graph TD
    Client[Frontend / Client]

    subgraph "Backend Infrastructure"
        API[FastAPI Backend]
        DB[(PostgreSQL)]
    end

    subgraph "Agent Environment"
        Agent[Agent Container]
        Browser[Firefox / Tools]
        Desktop[X11 / VNC Server]
    end

    Client --REST API / SSE--> API
    Client --VNC (RFB)--> Desktop

    API --CRUD--> DB
    API --Manage Lifecycle--> Agent
    API --Run / Stream--> Agent

    Agent --Execute--> Browser
    Agent --Control--> Desktop
```

## 🚀 Sequence Diagram: Task Execution

This diagram illustrates the flow from creating a session to executing a task.

```mermaid
sequenceDiagram
    participant User
    participant API as FastAPI Backend
    participant DB as Database
    participant Docker as Docker Host
    participant Agent as Agent Container

    Note over User, API: 1. Session Initialization
    User->>API: POST /api/sessions (Create Session)
    API->>DB: Create Session Record
    API->>Docker: Spawn Agent Container
    Docker-->>API: Container Started (IP/Ports)
    API->>DB: Update Session with Container Info
    API-->>User: Session Details (ID, VNC URL)

    Note over User, API: 2. Interaction
    User->>API: GET /api/sessions/{id}/stream (Connect SSE)
    User->>API: POST /api/sessions/{id}/messages (Msg: "Check Weather")

    API->>Agent: POST /run (Prompt)
    activate Agent

    loop Execution Loop
        Agent->>Agent: Think / Tool Use
        Agent-->>API: Stream Events (Thoughts, Tools)
        API-->>User: SSE Events
    end

    Agent-->>API: Task Complete
    deactivate Agent
    API-->>User: SSE Event (Complete)
```

## 🛠️ Setup Instructions

### Prerequisites

- Docker & Docker Compose
- Python 3.11+ (for local backend dev)
- Node.js 18+ (for local frontend dev)
- Anthropic API Key

### Quick Start

Use the included helper script to start the entire stack:

```bash
# 1. Clone the repository
git clone <repo-url>
cd computer-use-agent

# 2. Configure Environment
cp .env.example .env
# Edit .env and add your ANTHROPIC_API_KEY

# 3. Start Services
./scripts/dev.sh --build
```

Access the services:

- **Frontend:** [http://localhost:3000](http://localhost:3000)
- **Backend API Docs:** [http://localhost:8000/docs](http://localhost:8000/docs)
- **VNC View:** Embedded in the frontend

## 📚 API Documentation

### Sessions

| Method | Endpoint             | Description                                  |
| ------ | -------------------- | -------------------------------------------- |
| `POST` | `/api/sessions`      | Create a new session & spawn agent container |
| `GET`  | `/api/sessions`      | List all active/past sessions                |
| `GET`  | `/api/sessions/{id}` | Get session details                          |

### Messages & Streaming

| Method | Endpoint                      | Description                            |
| ------ | ----------------------------- | -------------------------------------- |
| `POST` | `/api/sessions/{id}/messages` | Send a user message/prompt             |
| `GET`  | `/api/sessions/{id}/stream`   | SSE Stream for real-time agent updates |

## 🎥 Demo

_(Demo video pending)_

## 🧪 Testing

Run the backend test suite:

```bash
cd backend
pytest
```

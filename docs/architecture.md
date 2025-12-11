# Computer Use Agent – Architecture & Ops

## Overview

- Three services: `agent` (Claude computer-use runner + VNC), `backend` (FastAPI API/session orchestration), `frontend` (React/Vite UI).
- Infra is provisioned with Pulumi to AWS: VPC + ALB + ECS (Fargate for backend/frontend, EC2 capacity provider + warm pool for agents), RDS Postgres, S3 for screenshots, ECR for images.
- Local helper scripts: `scripts/dev.sh` (dev up), `scripts/deploy.sh` (Pulumi wrapper).

## Runtime flow

1. User logs in on the frontend, gets a JWT (`/auth/login`).
2. Creating a session (`POST /api/sessions`):
   - Auto-concludes any existing active session for the user.
   - `container_manager` starts an agent container (local Docker or ECS EC2). Ports: VNC 5900+n, noVNC 6080+n, agent API 8080+n.
   - Session DB row is marked `ACTIVE` with port info.
3. Frontend opens SSE stream (`/api/sessions/{id}/stream?token=`) to receive history + live agent events; VNC iframe points to `novnc_url`.
4. User messages go to `POST /api/sessions/{id}/messages`; `AgentService` runs the agent loop in the background and broadcasts events to SSE/WS listeners, persisting merged parts to Prisma.
5. Agent container also pushes screenshots to `/api/sessions/internal/{id}/timeline` using `X-Service-Token`. Backend stores locally (`app/static/screenshots/...`) or S3 in prod.
6. Cleanup:
   - Idle auto-conclude after 10m unless `is_keep_alive`.
   - Startup sync marks dead containers as `ERROR`.
   - `DELETE /api/sessions/{id}` stops container and deletes records.

## Agent container (`agent/agent_server.py`, `computer_use_demo/loop.py`)

- FastAPI on port 8080.
- Endpoints:
  - `GET /health` – returns display.
  - `POST /run` – starts `sampling_loop` (Anthropic computer-use tools), streams SSE events, spins a periodic screenshot loop (every 5s) to backend timeline.
  - `WS /ws` – bidirectional agent chat (uses same sampling loop).
- Uses `computer_use_demo` tool collection with `ComputerTool20241022` for screenshots; supports file-transfer events.
- Env needed: `ANTHROPIC_API_KEY`, `SESSION_ID`, `BACKEND_URL` (defaults `http://host.docker.internal:8000`), `SERVICE_TOKEN`, display size envs.

## Backend service (FastAPI, Prisma)

- Entrypoint `backend/app/main.py`; lifespan connects DB, cleans orphans, starts cleanup loop.
- Auth: `/auth/register`, `/auth/login` return JWT; `/auth/me` uses bearer or `token` query param. Passwords hashed with bcrypt (`auth/jwt.py`).
- Sessions API (`api/sessions.py`):
  - Create/restart uses `container_manager` (Docker locally, ECS in prod). Docker path maps ports; ECS path runs task with warm-pool capacity provider.
  - `touch`, `update` (keep-alive/title), `agent-health` (pings agent port, derives from port map or novnc+2000 fallback).
  - Timeline endpoints (public via JWT, internal via `X-Service-Token`), file upload into container via `copy_file_to_container`.
- Messages API (`api/messages.py`): CRUD plus legacy SSE stream (kept for compatibility).
- WebSocket API (`api/ws.py`): `/api/sessions/{id}/ws` for live chat; streams history + agent events from `AgentService`.
- `AgentService` (`services/agent_service.py`): runs agent loop detached, broadcasts to listeners, persists combined message parts (text/tool_use/tool_result/file_transfer) to Prisma.
- Storage (`services/storage.py`): local filesystem in dev, S3 in prod with presigned URLs.
- Cleanup (`services/cleanup.py`): idle timeout 10 minutes; generates brief summary with Anthropic if key present; clears container info.
- Config (`config.py`): key envs
  - `DATABASE_URL`, `JWT_SECRET`, `ANTHROPIC_API_KEY`, `SERVICE_TOKEN`
  - Ports: `vnc_base_port=5900`, `novnc_base_port=6080`, `agent_base_port=8080`, `max_containers`
  - VNC host override: `VNC_HOST`, `NOVNC_BASE_URL`
  - ECS: `ECS_CLUSTER_ARN`, `AGENT_TASK_DEFINITION`, `ECS_SUBNETS`, `ECS_SECURITY_GROUPS`, `BACKEND_URL`

## Frontend (React/Vite, `frontend/src`)

- Routing: protected routes in `main.tsx`; `LoginPage`, `DashboardPage`, `ChatPage`.
- Auth context (`context/AuthContext.tsx`): stores token in localStorage, calls `/auth/*`.
- Sessions hook (`hooks/useSessions.ts`): polls sessions, manages SSE connection (`/api/sessions/{id}/stream?token=...`), tracks connectionStatus, streaming parts, restart/rename/touch/update helpers.
- UI:
  - `SessionList` sidebar for create/delete/rename/keep-alive.
  - `ChatPage` combines `VNCViewer` (iframe to `novnc_url` with health polling) and `ChatPanel`.
  - `ChatPanel` renders structured message parts (text/tool_use/tool_result/file_transfer), filters computer-use tool noise, supports queued sends and uploads (`/api/sessions/{id}/upload`).
- API client (`api/client.ts`): uses `VITE_API_URL`/`VITE_WS_URL`; builds SSE/WS URLs with token; handles `MAX_AGENTS_EXCEEDED` codes.

## Infrastructure (Pulumi TypeScript in `infra/`)

- Config (`config.ts`): stack-based env, AWS region, secrets (`anthropicApiKey`, `jwtSecret`, `dbPassword`, optional `serviceToken`), agent/backends CPU/memory, warm pool sizes, domain/cert optional.
- VPC (`vpc.ts`): `/16`, 2 AZs, public/private subnets.
- RDS (`database.ts`): Postgres 16, private subnets, SG allows 5432 from VPC; exports `databaseUrl` used by backend task env.
- S3 (`storage.ts`): private bucket `${project}-screenshots-<stack>` with public access block.
- ECR (`ecr.ts`): repos for backend/agent/frontend; docker-build pushes with local cache; lifecycle keep last 10.
- ECS (`ecs.ts`):
  - Cluster with container insights toggle.
  - SG opens 8000 (API), 80/443 (frontend), 5900-5910 VNC, 6080-6090 noVNC, 8080-8090 internal agent API (10.0.0.0/16).
  - ALB + listeners: `/api/*` `/health` `/docs` `/openapi.json` `/ws/*` and `/auth/*` -> backend; everything else -> frontend.
  - Backend service: Fargate, env injects DB URL, Anthropic key, JWT secret, ECS info, S3 bucket, `AGENT_TASK_DEFINITION`, `AGENT_IMAGE`, `SERVICE_TOKEN`, `BACKEND_URL` (ALB).
  - Agent task def: EC2 launch type, ports 5900/6080/8080 exposed, Anthropic key env.
  - Capacity provider with ASG in public subnets for VNC reachability; warm pool sized by config; instance userData joins ECS cluster.
  - Frontend service: Fargate, port 80; build args set `VITE_API_URL`/`VITE_WS_URL` to ALB host.
- Exports: ALB DNS, cluster name/ARN, agent task def ARN, capacity provider name, ASG ARN, repo URLs, bucket info.

## Local development (`scripts/dev.sh`)

- Ensures `.env` from `.env.example`, checks `ANTHROPIC_API_KEY` and `DATABASE_URL`.
- Flags: `--build` (force image rebuild), `--clean` (docker-compose down + remove agent containers), `--backend` (run backend only in venv, prisma generate/db push, uvicorn 8000), `--frontend` (npm dev). Default: builds agent image if missing then `docker compose up -d`.
- Frontend in docker-compose uses `nginx.dev.conf` which proxies `/api/*` and `/auth/*` to the backend container, allowing relative URLs without CORS issues.
- Access: frontend http://localhost:3000, backend http://localhost:8000, docs at `/docs`.

## Deployment (`scripts/deploy.sh`)

- Wrapper around Pulumi in `infra/`; stack defaults to `dev`, maps short names to `Pulumi.<stack>.yaml`.
- Options: `--preview`, `--destroy`, `--refresh`.
- Requires `pulumi`, `docker`, running daemon. Installs infra deps if needed, selects/creates stack, runs `pulumi up --yes`. Prints ALB URLs and ECS/ASG info on success.

## Key environment inputs

- Backend: `DATABASE_URL`, `ANTHROPIC_API_KEY`, `JWT_SECRET`, `SERVICE_TOKEN`, `VNC_HOST`, `NOVNC_BASE_URL`, `ECS_*`, `AGENT_TASK_DEFINITION`, `AGENT_IMAGE`, `BACKEND_URL`.
- Agent container: `ANTHROPIC_API_KEY`, `SESSION_ID`, `BACKEND_URL`, `SERVICE_TOKEN`, display vars.
- Frontend build: `VITE_API_URL`, `VITE_WS_URL` (set by Pulumi for prod; set manually for local).

## Handy behaviors / gotchas

- Agent health check derives agent port from container inspection, in-memory allocations, or `novnc_port + 2000` fallback.
- Idle sessions auto-conclude in 10m; keep-alive flag prevents this.
- Max concurrent agents enforced by `max_containers`; returns 503 with code `MAX_AGENTS_EXCEEDED`.
- Timeline screenshots stored locally in `app/static/screenshots` during dev; ensure directory writable.
- Mixed-content: when hosting frontend on HTTPS but noVNC HTTP, `VNCViewer` will show a mixed-content warning and suggests switching to HTTP/opening new tab.

## Diagrams

### Infra overview

```mermaid
flowchart LR
  user["User Browser"] --> alb["ALB"]
  alb --> fe["Frontend (Fargate)"]
  alb --> be["Backend (Fargate)"]
  be --> rds["RDS Postgres"]
  be --> s3["S3 Screenshots"]
  be --> ecs["ECS Cluster"]
  ecs --> cp["Capacity Provider (ASG/EC2)"]
  cp --> agent["Agent Tasks (EC2)"]
  agent --> be
  fe --> be
```

### Session lifecycle

```mermaid
sequenceDiagram
  participant U as User
  participant FE as Frontend
  participant BE as Backend
  participant CM as ContainerManager
  participant AG as Agent Container
  participant DB as DB

  U->>FE: Create session / send message
  FE->>BE: REST /api/sessions or /messages
  BE->>CM: start_container()
  CM-->>BE: ports, container_id
  BE->>DB: save session (ACTIVE)
  FE->>BE: SSE /stream
  BE-->>FE: history + streaming events
  FE->>BE: file upload (optional)
  AG-->>BE: timeline screenshots (internal)
  BE-->>DB: persist messages/parts/timeline
  BE-->>AG: stop on delete/cleanup/idle
```

### Data paths (stream + desktop)

```mermaid
flowchart TD
  chat["ChatPanel (SSE/WS)"] --> be["Backend API"]
  be --> agent["Agent API"]
  agent --> be
  be --> chat
  vnc["VNC iframe (noVNC)"] --> agent
```

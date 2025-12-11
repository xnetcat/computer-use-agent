# Backend (FastAPI)
Session/orchestration API for the computer-use agent. Manages users, sessions, containers (Docker or ECS), messages, SSE/WS streaming, uploads, and timeline screenshots.

## Run locally
```bash
cd backend
python3 -m venv venv && source venv/bin/activate
pip install -r requirements.txt
prisma generate
prisma db push   # initialize schema
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

## Core endpoints
- Auth: `/auth/register`, `/auth/login`, `/auth/me`
- Sessions: `/api/sessions` CRUD, `/api/sessions/{id}/restart`, `/touch`, `/agent-health`
- Streaming: `/api/sessions/{id}/stream` (SSE), `/api/sessions/{id}/ws` (WebSocket)
- Messages: `/api/sessions/{id}/messages`
- Timeline & uploads: `/api/sessions/{id}/timeline`, `/api/sessions/{id}/upload`
- Internal (agent-only, requires `X-Service-Token`): `/api/sessions/internal/{id}/timeline`, `/rename`

## Environment
- Required: `DATABASE_URL`, `ANTHROPIC_API_KEY`, `JWT_SECRET`
- Agent coordination: `SERVICE_TOKEN` (shared with agent), `VNC_HOST`, `NOVNC_BASE_URL`
- Container limits/ports: `max_containers`, `vnc_base_port`, `novnc_base_port`, `agent_base_port`
- ECS (prod): `ECS_CLUSTER_ARN`, `AGENT_TASK_DEFINITION`, `ECS_SUBNETS`, `ECS_SECURITY_GROUPS`, `BACKEND_URL`, `AGENT_IMAGE`
- AWS/S3: `AWS_REGION`, `S3_BUCKET_NAME`, credentials if not using IAM role

## Container management
- Dev: Docker via `DockerContainerManager` (auto port allocation starting 5900/6080/8080).
- Prod: ECS EC2 capacity provider with warm pool; agent tasks run on EC2 for VNC reachability.

## Persistence
- Prisma + Postgres. Messages stored as structured parts (text/tool_use/tool_result/file_transfer). Timeline screenshots stored locally in `app/static/screenshots` (dev) or S3 (prod).

## Maintenance jobs
- Startup: cleans orphaned containers/sessions.
- Idle auto-conclude: ~10 minutes unless `is_keep_alive` true; generates brief summary if Anthropic key set.

## Useful local script
- `../scripts/dev.sh --backend` sets up venv, installs deps, runs prisma generate/db push, and starts uvicorn.


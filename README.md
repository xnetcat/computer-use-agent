# Computer Use Agent

Full stack computer-use agent: VNC-based agent container (Claude computer-use tools), FastAPI backend for sessions/containers/messages, React frontend for chat + desktop view, Pulumi infra for AWS.

## Components

- `agent/` – FastAPI agent API + Anthropic computer-use tools, VNC/noVNC.
- `backend/` – FastAPI, Prisma/Postgres, session + container orchestration (Docker locally, ECS EC2 in prod).
- `frontend/` – React/Vite UI (chat, SSE/WS stream, VNC iframe).
- `infra/` – Pulumi (ECR, ECS, ALB, RDS, S3, VPC).
- `scripts/` – `dev.sh` for local up, `deploy.sh` for Pulumi stacks.

## Local quickstart

```bash
./scripts/dev.sh           # starts db (host 55432), backend, frontend; runs prisma db push
docker compose logs -f     # view logs
docker compose down        # stop
```

Backend: http://localhost:8000 (docs at /docs)  
Frontend: http://localhost:3000  
DB: localhost:55432 (postgres/postgres, db=sessions)

## Environment (local)

Create `.env` (copy from `.env.example` if present):

- `ANTHROPIC_API_KEY` (required for agent runs)
- `JWT_SECRET` (any string for dev)
- `SERVICE_TOKEN` (shared between backend and agent, default in compose is `local-dev-token`)

`dev.sh --backend` runs backend only (venv) and defaults `DATABASE_URL=postgresql://postgres:postgres@localhost:55432/sessions` if unset.

## Useful commands

- Rebuild images: `./scripts/dev.sh --build`
- Clean volumes/containers: `./scripts/dev.sh --clean && docker compose down -v`
- Push schema manually (host):  
  `cd backend && DATABASE_URL=postgresql://postgres:postgres@localhost:55432/sessions python -m prisma db push`
- Push schema in container:  
  `docker compose exec backend python -m prisma db push`

## Deploy (Pulumi/AWS)

```bash
./scripts/deploy.sh dev        # pulumi up for dev
./scripts/deploy.sh prod --preview
```

Pulumi configs in `infra/Pulumi.*.yaml` hold secrets (Anthropic/JWT/db/serviceToken).

## Troubleshooting

- 405 on `/auth/*` from frontend: ensure frontend build uses `VITE_API_URL`/`VITE_WS_URL` pointing at backend (local: http://localhost:8000 / ws://localhost:8000) and rebuild frontend.
- Missing tables: run prisma db push (see commands above) or wipe volume `docker compose down -v` then `./scripts/dev.sh --build`.
- Agent not healthy: check backend logs, ensure `ANTHROPIC_API_KEY` is set, and service token matches.

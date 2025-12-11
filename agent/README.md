# Agent Service
FastAPI service that runs inside the agent container and hosts the Anthropic computer-use tools plus VNC/noVNC.

## Quickstart (local debug)
```bash
cd agent
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn agent_server:app --host 0.0.0.0 --port 8080
```

## Environment
- `ANTHROPIC_API_KEY` (required) – Claude key for tool-calling.
- `SESSION_ID` – session identifier (used for screenshots/timeline).
- `BACKEND_URL` – backend base URL; defaults to `http://host.docker.internal:8000`.
- `SERVICE_TOKEN` – must match backend `SERVICE_TOKEN` for internal timeline/rename calls.
- Display params used by startup scripts: `DISPLAY_NUM`/`DISPLAY`, `WIDTH`, `HEIGHT`.

## Endpoints
- `GET /health` – display/health info.
- `POST /run` – runs sampling loop and streams SSE events.
- `WS /ws` – bidirectional agent chat (messages + tool events).

## Ports (inside container)
- Agent API: `8080`
- VNC: `5900`
- noVNC: `6080`

## Notes
- `start_all.sh`/startup scripts set up Xvfb, x11vnc, noVNC, tint2/mutter for desktop.
- Screenshots are taken every 5s and posted to backend timeline via `X-Service-Token`.


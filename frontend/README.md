# Frontend (React/Vite)
Dashboard + chat UI for the computer-use agent. Uses React, Vite, Tailwind, and shadcn UI.

## Run locally
```bash
cd frontend
npm install
npm run dev
```
Default dev port: `5173` (or 3000 if using Docker compose). Update `VITE_API_URL` as needed.

## Build
```bash
npm run build
npm run preview
```

## Environment
- `VITE_API_URL` – backend base (e.g., `http://localhost:8000` or ALB URL)
- `VITE_WS_URL` – optional explicit WS base; falls back to `VITE_API_URL` with ws://

## Key pieces
- Auth: `context/AuthContext.tsx` (JWT in localStorage; /auth/* endpoints)
- Sessions/data: `hooks/useSessions.ts` (polling + SSE stream `/api/sessions/{id}/stream?token=`; manages message parts and connection status)
- Views: `pages/LoginPage.tsx`, `DashboardPage.tsx`, `ChatPage.tsx`
- UI: `VNCViewer` (iframe to `novnc_url`, health polling, mixed-content guard), `ChatPanel` (structured parts rendering, upload -> `/api/sessions/{id}/upload`), `SessionList`

## Tips
- Mixed content: if backend/noVNC is HTTP and site is HTTPS, browser may block; `VNCViewer` shows a warning and suggests HTTP.
- API errors with code `MAX_AGENTS_EXCEEDED` are surfaced from the API client.


#!/bin/bash
set -e

# Set defaults if not provided
DISPLAY_NUM=${DISPLAY_NUM:-1}
WIDTH=${WIDTH:-1024}
HEIGHT=${HEIGHT:-768}

export DISPLAY=:${DISPLAY_NUM}

# Start all X11 services using the same scripts as computer-use-demo
./start_all.sh

# Start noVNC
./novnc_startup.sh

echo "Starting agent API server..."
python -m uvicorn agent_server:app --host 0.0.0.0 --port 8080 &
AGENT_PID=$!
sleep 2

# Verify agent server is running
if ! ps -p $AGENT_PID > /dev/null 2>&1; then
    echo "WARNING: Agent API server may have failed to start"
fi

echo "✨ Agent container ready!"
echo "➡️  VNC: localhost:5900"
echo "➡️  noVNC: http://localhost:6080"
echo "➡️  API: http://localhost:8080"
echo "➡️  Display: :${DISPLAY_NUM}"

# Keep container running
tail -f /dev/null

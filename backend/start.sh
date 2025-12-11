#!/bin/bash
set -e

echo "Running database migrations..."
python -m prisma db push --accept-data-loss

echo "Starting application..."
exec uvicorn app.main:app --host 0.0.0.0 --port 8000

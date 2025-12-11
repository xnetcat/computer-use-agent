#!/bin/bash
set -e

# ============================================
# Local Development Script
# ============================================
# Starts all services for local development
# Usage: ./scripts/dev.sh [options]
#   --build    Force rebuild of Docker images
#   --clean    Clean up and start fresh
#   --backend  Run backend only (no docker-compose)
#   --frontend Run frontend only
# ============================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

log_info() { echo -e "${BLUE}ℹ️  $1${NC}"; }
log_success() { echo -e "${GREEN}✅ $1${NC}"; }
log_warn() { echo -e "${YELLOW}⚠️  $1${NC}"; }
log_error() { echo -e "${RED}❌ $1${NC}"; }

# Parse options
BUILD=false
CLEAN=false
BACKEND_ONLY=false
FRONTEND_ONLY=false

for arg in "$@"; do
  case $arg in
    --build) BUILD=true ;;
    --clean) CLEAN=true ;;
    --backend) BACKEND_ONLY=true ;;
    --frontend) FRONTEND_ONLY=true ;;
    --help|-h)
      echo "Usage: ./scripts/dev.sh [options]"
      echo "  --build     Force rebuild of Docker images"
      echo "  --clean     Clean up and start fresh"
      echo "  --backend   Run backend only (no docker-compose)"
      echo "  --frontend  Run frontend only"
      exit 0
      ;;
  esac
done

# ============================================
# Environment Variable Checks
# ============================================
check_env() {
  log_info "Checking environment variables..."
  
  ENV_FILE="$PROJECT_DIR/.env"
  
  if [ ! -f "$ENV_FILE" ]; then
    log_warn ".env file not found!"
    log_info "Creating from .env.example..."
    cp "$PROJECT_DIR/.env.example" "$ENV_FILE"
    log_warn "Please edit .env and add your ANTHROPIC_API_KEY"
    exit 1
  fi
  
  # Source .env for checking
  set -a
  source "$ENV_FILE"
  set +a
  
  MISSING=false
  
  # Required variables
  if [ -z "$ANTHROPIC_API_KEY" ] || [ "$ANTHROPIC_API_KEY" = "your-anthropic-api-key" ]; then
    log_error "ANTHROPIC_API_KEY is not set or is placeholder"
    MISSING=true
  fi
  
  if [ -z "$JWT_SECRET" ] || [ "$JWT_SECRET" = "your-secret-key-change-in-production" ]; then
    log_warn "JWT_SECRET is using default value (OK for local dev)"
  fi
  
  if [ -z "$DATABASE_URL" ]; then
    log_error "DATABASE_URL is not set"
    MISSING=true
  fi
  
  if [ "$MISSING" = true ]; then
    log_error "Missing required environment variables. Please check .env"
    exit 1
  fi
  
  log_success "Environment variables OK"
}

# ============================================
# Prerequisites Check
# ============================================
check_prerequisites() {
  log_info "Checking prerequisites..."
  
  # Check Docker
  if ! command -v docker &> /dev/null; then
    log_error "Docker is not installed"
    exit 1
  fi
  
  if ! docker info &> /dev/null; then
    log_error "Docker daemon is not running"
    exit 1
  fi
  
  # Check docker-compose
  if ! command -v docker-compose &> /dev/null && ! docker compose version &> /dev/null; then
    log_error "docker-compose is not installed"
    exit 1
  fi
  
  # Check Node.js (for frontend)
  if ! command -v node &> /dev/null; then
    log_warn "Node.js is not installed (needed for frontend dev)"
  fi
  
  # Check Python (for backend dev without Docker)
  if ! command -v python3 &> /dev/null; then
    log_warn "Python 3 is not installed (needed for backend dev without Docker)"
  fi
  
  log_success "Prerequisites OK"
}

# ============================================
# Build Agent Image
# ============================================
build_agent() {
  log_info "Building agent Docker image..."
  
  cd "$PROJECT_DIR"
  
  if [ ! -f "agent/Dockerfile" ]; then
    log_error "agent/Dockerfile not found"
    exit 1
  fi
  
  docker build -t agent:latest ./agent
  
  log_success "Agent image built"
}

# ============================================
# Clean Up
# ============================================
cleanup() {
  log_info "Cleaning up..."
  
  cd "$PROJECT_DIR"
  
  # Stop all containers
  docker-compose down -v 2>/dev/null || true
  
  # Remove orphaned agent containers
  docker ps -a --filter "label=app=computer-use-agent" -q | xargs -r docker rm -f
  
  # Optionally remove images
  # docker rmi agent:latest 2>/dev/null || true
  
  log_success "Cleanup complete"
}

# ============================================
# Run Backend Only (without Docker)
# ============================================
run_backend() {
  log_info "Starting backend in development mode..."
  
  cd "$PROJECT_DIR/backend"

  # Default DATABASE_URL if not provided (aligns with compose DB host port 55432)
  if [ -z "${DATABASE_URL:-}" ]; then
    export DATABASE_URL="postgresql://postgres:postgres@localhost:55432/sessions"
    log_info "DATABASE_URL not set; defaulting to ${DATABASE_URL}"
  fi
  
  # Create venv if needed
  if [ ! -d "venv" ]; then
    log_info "Creating Python virtual environment..."
    python3 -m venv venv
  fi
  
  source venv/bin/activate
  
  # Install dependencies
  pip install -q -r requirements.txt
  
  # Generate Prisma client
  prisma generate
  
  # Run migrations
  prisma db push
  
  # Start server
  uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
}

# ============================================
# Run Frontend Only
# ============================================
run_frontend() {
  log_info "Starting frontend in development mode..."
  
  cd "$PROJECT_DIR/frontend"
  
  # Set VITE_API_URL if not already set (needed for API calls including screenshots)
  if [ -z "${VITE_API_URL:-}" ]; then
    export VITE_API_URL="http://localhost:8000"
    log_info "VITE_API_URL not set; defaulting to ${VITE_API_URL}"
  fi
  
  # Install dependencies if needed
  if [ ! -d "node_modules" ]; then
    log_info "Installing dependencies..."
    npm install
  fi
  
  npm run dev
}

# ============================================
# Main: Start All Services with Docker Compose
# ============================================
run_all() {
  log_info "Starting all services with Docker Compose..."
  
  cd "$PROJECT_DIR"
  
  # Build agent image if needed or forced
  if [ "$BUILD" = true ] || ! docker image inspect agent:latest &> /dev/null; then
    build_agent
  fi
  
  # Determine docker-compose command
  if docker compose version &> /dev/null; then
    COMPOSE_CMD="docker compose"
  else
    COMPOSE_CMD="docker-compose"
  fi
  
  # Start services
  if [ "$BUILD" = true ]; then
    $COMPOSE_CMD up --build -d
  else
    $COMPOSE_CMD up -d
  fi

  # Ensure database schema exists (inside backend container)
  log_info "Running prisma db push in backend container..."
  if ! $COMPOSE_CMD exec -T backend python -m prisma db push --accept-data-loss; then
    log_warn "Prisma db push failed; check backend container logs"
  fi
  
  log_success "Services started!"
  echo ""
  log_info "Access points:"
  echo "  📱 Frontend: http://localhost:3000"
  echo "  🔧 Backend API: http://localhost:8000"
  echo "  📚 API Docs: http://localhost:8000/docs"
  echo ""
  log_info "View logs with: docker-compose logs -f"
  log_info "Stop with: docker-compose down"
}

# ============================================
# Main Execution
# ============================================
echo ""
echo "╔════════════════════════════════════════╗"
echo "║   Computer Use Agent - Local Dev       ║"
echo "╚════════════════════════════════════════╝"
echo ""

check_env
check_prerequisites

if [ "$CLEAN" = true ]; then
  cleanup
fi

if [ "$BACKEND_ONLY" = true ]; then
  run_backend
elif [ "$FRONTEND_ONLY" = true ]; then
  run_frontend
else
  run_all
fi

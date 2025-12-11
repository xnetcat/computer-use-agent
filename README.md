# Computer Use Agent Session Management

A scalable backend for Claude Computer Use agent sessions with user accounts, real-time streaming, VNC access, and database persistence.

## Features

- 🔐 **User Authentication** - JWT-based auth with registration and login
- 📝 **Session Management** - Create, list, and delete agent sessions
- 🖥️ **VNC Access** - View agent desktop via noVNC in browser
- 💬 **Real-time Streaming** - SSE for live agent progress updates
- 🗄️ **Database Persistence** - PostgreSQL storage for sessions and messages
- 🐳 **Docker-based** - Containerized for easy deployment

## Architecture

```
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│  React Frontend │────▶│  FastAPI Backend│────▶│ Agent Container │
│    (Port 3000)  │     │   (Port 8000)   │     │ VNC + Tools     │
│                 │     │                 │     │                 │
│ Direct access:  │     │ All API calls:  │     │ Ports:          │
│ - VNC only      │     │ - Health checks │     │ - 5900 (VNC)     │
│                 │     │ - Messages      │     │ - 6080 (noVNC)   │
│                 │     │ - Streaming     │     │ - 8080 (API)     │
│                 │     │                 │     │   (backend only)│
└─────────────────┘     └────────┬────────┘     └─────────────────┘
                                 │
                        ┌────────▼────────┐
                        │   PostgreSQL    │
                        │   (Port 5432)   │
                        └─────────────────┘
```

### Security Model

- **Frontend → Backend**: All API communication (auth, sessions, messages, health checks)
- **Frontend → Agent**: Direct connection **only** for VNC/noVNC (ports 5900/6080)
- **Backend → Agent**: Direct communication for agent API (port 8080) - not exposed to frontend
- **Agent API (port 8080)**: Internal use only, no CORS, not accessible from browser

## Quick Start

### Prerequisites

- Docker & Docker Compose
- Node.js 20+ (for frontend development)
- Python 3.11+ (for backend development)
- Anthropic API key

### Setup

1. **Clone and enter the directory:**

   ```bash
   cd computer-use-demo-backend
   ```

2. **Create environment file:**

   ```bash
   cp .env.example .env
   # Edit .env and add your ANTHROPIC_API_KEY
   ```

3. **Build the agent image:**

   ```bash
   docker build -t agent:latest ./agent
   ```

4. **Start all services:**

   ```bash
   docker-compose up --build
   ```

5. **Initialize database:**

   ```bash
   docker-compose exec backend prisma db push
   ```

6. **Open the app:**
   - Frontend: http://localhost:3000
   - API: http://localhost:8000
   - API Docs: http://localhost:8000/docs

## Development

### Backend

```bash
cd backend

# Create virtual environment
python -m venv venv
source venv/bin/activate  # or `venv\Scripts\activate` on Windows

# Install dependencies
pip install -r requirements.txt

# Generate Prisma client
prisma generate

# Run migrations
prisma db push

# Start development server
uvicorn app.main:app --reload
```

### Frontend

```bash
cd frontend

# Install dependencies
npm install

# Start development server
npm run dev
```

## API Endpoints

### Authentication

- `POST /auth/register` - Create account
- `POST /auth/login` - Login
- `GET /auth/me` - Get current user

### Sessions

- `GET /api/sessions` - List sessions
- `POST /api/sessions` - Create session
- `GET /api/sessions/{id}` - Get session
- `DELETE /api/sessions/{id}` - Delete session

### Messages

- `GET /api/sessions/{id}/messages` - List messages
- `POST /api/sessions/{id}/messages` - Send message
- `GET /api/sessions/{id}/stream` - SSE stream

## Environment Variables

| Variable            | Description                  | Default            |
| ------------------- | ---------------------------- | ------------------ |
| `DATABASE_URL`      | PostgreSQL connection string | `postgresql://...` |
| `JWT_SECRET`        | Secret for JWT signing       | Required           |
| `ANTHROPIC_API_KEY` | Anthropic API key            | Required           |
| `AGENT_IMAGE`       | Docker image for agent       | `agent:latest`     |
| `VNC_BASE_PORT`     | Starting VNC port            | `5900`             |
| `NOVNC_BASE_PORT`   | Starting noVNC port          | `6080`             |
| `MAX_CONTAINERS`    | Max concurrent sessions      | `10`               |

## Project Structure

```
computer-use-demo-backend/
├── backend/              # FastAPI backend
│   ├── app/
│   │   ├── api/          # API routes
│   │   ├── auth/         # Authentication
│   │   ├── agent/        # Agent wrapper
│   │   ├── models/       # Pydantic schemas
│   │   └── services/     # Business logic
│   └── prisma/           # Database schema
├── agent/                # Agent container
│   └── computer_use_demo/# Computer use tools
├── frontend/             # React frontend
│   └── src/
│       ├── api/          # API client
│       ├── components/   # React components
│       └── hooks/        # React hooks
├── infra/                # Pulumi AWS infrastructure
│   ├── index.ts          # Main entry point + exports
│   ├── config.ts         # Stack configuration
│   ├── vpc.ts            # VPC, subnets, networking
│   ├── database.ts       # RDS PostgreSQL
│   ├── ecr.ts            # Container registries
│   ├── ecs.ts            # ECS cluster, capacity provider, warm pool
│   └── storage.ts        # S3 buckets
├── scripts/
│   └── deploy.sh         # Deployment script
├── docker-compose.yml
└── .env.example
```

## AWS Deployment (Pulumi)

### Prerequisites

- AWS CLI configured with credentials
- Pulumi CLI installed (`brew install pulumi`)
- Node.js 20+

### Infrastructure Components

- **VPC** - 2 AZ setup with public/private subnets
- **RDS PostgreSQL** - Managed database (t3.micro for dev, t3.small for prod)
- **ECR** - Container registries for backend, agent, frontend
- **ECS Cluster** - Container orchestration with:
  - **Fargate** for backend/frontend (stateless services)
  - **EC2 Capacity Provider** for agents (warm pool for fast startup)
- **Auto Scaling Group** - EC2 instances with warm pool for agent containers
- **ALB** - Application Load Balancer for backend/frontend
- **CloudWatch** - Logging and monitoring

### Agent Warm Pool

Agents run on EC2 instances with a warm pool for fast startup:

- **Warm pool**: 2-5 EC2 instances kept in stopped state
- **Startup time**: ~30 seconds (vs ~90 seconds for cold Fargate)
- **Auto-termination**: Instances terminate after session ends
- **Public IPs**: Agents get public IPs for browser VNC access

### Configuration

```bash
# Stack configuration options
pulumi config set instanceType c6i.large        # EC2 instance type for agents
pulumi config set warmPoolMinSize 2             # Min warm instances
pulumi config set warmPoolMaxSize 5             # Max prepared instances
pulumi config set maxAgentContainers 10         # Max concurrent agents
```

### Deploy to AWS

```bash
cd infra

# Install dependencies
npm install

# Initialize stack
pulumi stack init computer-use-prod

# Configure secrets (required)
pulumi config set --secret anthropicApiKey "sk-ant-..."
pulumi config set --secret jwtSecret "your-jwt-secret"
pulumi config set --secret dbPassword "your-db-password"

# Optional: customize infrastructure
pulumi config set instanceType c6i.large

# Deploy everything (builds images + provisions infrastructure)
pulumi up
```

One command (`pulumi up`) builds Docker images, pushes to ECR, and deploys infrastructure.

### Stack Outputs

After deployment, get your URLs:

```bash
cd infra
pulumi stack output apiUrl        # API endpoint
pulumi stack output albDnsName    # Load balancer DNS
pulumi stack output dbEndpoint    # Database endpoint
```

### Database Migration

After first deployment, run:

```bash
# SSH to backend task or run locally with DATABASE_URL set
prisma db push
```

## License

MIT

# Production Deployment Guide

This guide covers deploying the Computer Use Agent to AWS using Pulumi.

## Prerequisites

| Tool       | Version | Purpose                |
| ---------- | ------- | ---------------------- |
| AWS CLI    | v2+     | AWS authentication     |
| Pulumi CLI | v3+     | Infrastructure as code |
| Docker     | 24+     | Container builds       |
| Node.js    | 18+     | Pulumi runtime         |

Ensure you have:

- AWS credentials configured (`aws configure` or env vars)
- Pulumi account or self-hosted backend
- Docker daemon running

## AWS Resources Created

The Pulumi stack provisions:

| Resource         | Description                                  |
| ---------------- | -------------------------------------------- |
| VPC              | /16 CIDR with 2 AZs, public/private subnets  |
| RDS PostgreSQL   | Postgres 16.3, private subnets, encrypted    |
| S3 Bucket        | Session screenshots, private access          |
| ECR Repositories | Backend, agent, frontend images              |
| ECS Cluster      | Container orchestration                      |
| ALB              | Application Load Balancer with routing rules |
| ASG + Warm Pool  | EC2 capacity provider for agent containers   |
| IAM Roles        | Task execution and task roles                |
| CloudWatch Logs  | Log groups for all services                  |

## Architecture

```mermaid
flowchart TB
  subgraph Internet
    user["User Browser"]
  end

  subgraph AWS["AWS Region"]
    subgraph VPC["VPC (10.0.0.0/16)"]
      subgraph Public["Public Subnets"]
        alb["ALB :80/:443"]
        asg["ASG (EC2 Warm Pool)"]
      end

      subgraph Private["Private Subnets"]
        fe["Frontend (Fargate)"]
        be["Backend (Fargate)"]
        rds["RDS PostgreSQL"]
      end
    end

    ecr["ECR Repositories"]
    s3["S3 Screenshots"]
  end

  user --> alb
  alb -->|"/*"| fe
  alb -->|"/api/*, /auth/*"| be
  be --> rds
  be --> s3
  be -->|"RunTask"| asg
  asg --> agent["Agent Tasks"]
  agent -->|"screenshots"| be
```

## Deployment Flow

```mermaid
sequenceDiagram
  participant Dev as Developer
  participant Pulumi as Pulumi CLI
  participant ECR as ECR
  participant ECS as ECS

  Dev->>Pulumi: ./scripts/deploy.sh prod
  Pulumi->>ECR: Build & push images
  Pulumi->>ECS: Create/update services
  Pulumi->>Dev: Output ALB DNS
  Dev->>ECS: Access via ALB URL
```

## Initial Setup

### 1. Create Stack Configuration

```bash
cd infra

# Create a new stack (e.g., prod)
pulumi stack init prod

# Or select existing stack
pulumi stack select prod
```

### 2. Configure Secrets

Required secrets:

```bash
# Anthropic API key for agent
pulumi config set --secret anthropicApiKey sk-ant-xxxxx

# JWT secret for authentication (generate a strong random string)
pulumi config set --secret jwtSecret $(openssl rand -hex 32)

# Database password
pulumi config set --secret dbPassword $(openssl rand -hex 16)

# Optional: service token for agent-backend auth
pulumi config set --secret serviceToken $(openssl rand -hex 16)
```

### 3. Configure Optional Settings

```bash
# Domain and SSL (if using custom domain)
pulumi config set domainName agent.example.com
pulumi config set certificateArn arn:aws:acm:us-east-1:123456789:certificate/xxx

# Scaling
pulumi config set maxAgentContainers 20
pulumi config set warmPoolMinSize 3
pulumi config set warmPoolMaxSize 10

# Instance type for agent containers
pulumi config set instanceType c6i.xlarge
```

## Configuration Reference

| Config Key           | Default    | Description              |
| -------------------- | ---------- | ------------------------ |
| `anthropicApiKey`    | _required_ | Anthropic API key        |
| `jwtSecret`          | _required_ | JWT signing secret       |
| `dbPassword`         | _required_ | RDS database password    |
| `serviceToken`       | empty      | Agent-backend auth token |
| `dbName`             | sessions   | Database name            |
| `dbUsername`         | postgres   | Database username        |
| `backendCpu`         | 256        | Backend task CPU units   |
| `backendMemory`      | 512        | Backend task memory (MB) |
| `agentCpu`           | 1024       | Agent task CPU units     |
| `agentMemory`        | 2048       | Agent task memory (MB)   |
| `minAgentContainers` | 0          | Min scaling for agents   |
| `maxAgentContainers` | 10         | Max concurrent agents    |
| `instanceType`       | c6i.large  | EC2 instance type        |
| `warmPoolMinSize`    | 2          | Min warm pool instances  |
| `warmPoolMaxSize`    | 5          | Max warm pool capacity   |
| `domainName`         | _none_     | Custom domain            |
| `certificateArn`     | _none_     | ACM certificate ARN      |

## Deploy

```bash
# Preview changes
./scripts/deploy.sh prod --preview

# Deploy
./scripts/deploy.sh prod

# Refresh state (if resources were modified externally)
./scripts/deploy.sh prod --refresh
```

The deploy script will:

1. Install npm dependencies if needed
2. Select/create the Pulumi stack
3. Build Docker images and push to ECR
4. Provision all AWS resources
5. Output the ALB DNS and deployment info

## Post-Deployment

### Access Your Deployment

After successful deployment, you'll see:

```
🌐 URLs:
  Frontend: http://<alb-dns>.elb.amazonaws.com
  Backend:  http://<alb-dns>.elb.amazonaws.com/api
```

### Verify Services

```bash
# Check ECS services
aws ecs list-services --cluster computer-use-agent-prod

# Check service status
aws ecs describe-services \
  --cluster computer-use-agent-prod \
  --services computer-use-agent-backend-service computer-use-agent-frontend-service

# View logs
aws logs tail /ecs/computer-use-agent-backend --follow
```

### Health Checks

- Backend: `GET /health` - Returns 200 if healthy
- Frontend: `GET /` - Returns 200 if healthy

## Scaling

### Agent Warm Pool

The warm pool pre-warms EC2 instances for fast agent startup:

```mermaid
flowchart LR
  cold["Cold (Stopped)"] --> warm["Warm (Running)"]
  warm --> active["Active (In-Service)"]
  active -->|"task complete"| warm
```

Tune with:

- `warmPoolMinSize`: Minimum pre-warmed instances
- `warmPoolMaxSize`: Maximum prepared capacity
- `instanceType`: Larger instances = more concurrent agents

### Backend Scaling

For high traffic, increase backend instances:

```bash
# Via AWS CLI
aws ecs update-service \
  --cluster computer-use-agent-prod \
  --service computer-use-agent-backend-service \
  --desired-count 3
```

## Monitoring

### CloudWatch Logs

Log groups created:

- `/ecs/computer-use-agent-backend`
- `/ecs/computer-use-agent-agent`
- `/ecs/computer-use-agent-frontend`

### Key Metrics

Monitor in CloudWatch:

- ECS: CPU/Memory utilization, running task count
- ALB: Request count, latency, error rates
- RDS: CPU, connections, storage
- ASG: InService/Pending instance count

## Troubleshooting

### Common Issues

| Issue                | Cause                 | Solution                                 |
| -------------------- | --------------------- | ---------------------------------------- |
| 503 on API calls     | Backend unhealthy     | Check backend logs, verify DB connection |
| Agent won't start    | No warm pool capacity | Increase `warmPoolMinSize`, check ASG    |
| 405 on /auth/\*      | Frontend not proxying | Verify ALB rules, rebuild frontend image |
| DB connection errors | Security group issue  | Check ECS SG can reach RDS on 5432       |
| Agent timeout        | Anthropic API issue   | Verify `ANTHROPIC_API_KEY` in task env   |

### Debug Commands

```bash
# Check task definition
aws ecs describe-task-definition --task-definition computer-use-agent-backend

# Check running tasks
aws ecs list-tasks --cluster computer-use-agent-prod --service-name computer-use-agent-backend-service

# Get task details
aws ecs describe-tasks --cluster computer-use-agent-prod --tasks <task-arn>

# Check ASG warm pool
aws autoscaling describe-warm-pool --auto-scaling-group-name computer-use-agent-agent-asg
```

## Tear Down

> [!CAUTION]
> This will permanently delete all resources including the database!

```bash
./scripts/deploy.sh prod --destroy
```

For a safer approach, first backup your RDS database if needed.

## Custom Domain Setup

1. Request/import an ACM certificate in `us-east-1`
2. Configure Pulumi:
   ```bash
   pulumi config set domainName agent.example.com
   pulumi config set certificateArn arn:aws:acm:us-east-1:xxx:certificate/xxx
   ```
3. Deploy: `./scripts/deploy.sh prod`
4. Create a CNAME record pointing your domain to the ALB DNS

## Security Considerations

- RDS is in private subnets, not publicly accessible
- S3 bucket blocks all public access
- Agent API ports (8080-8090) only accessible from VPC
- VNC ports (5900-5910, 6080-6090) open externally for browser access
- Service token authenticates agent-to-backend communication
- All secrets stored encrypted in Pulumi state

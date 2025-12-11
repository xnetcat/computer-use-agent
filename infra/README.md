# AWS Infrastructure (Pulumi)

This directory contains the Infrastructure as Code (IaC) for deploying the Computer Use Agent platform to AWS using Pulumi.

## Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│                              VPC                                      │
│  ┌─────────────────────────┬─────────────────────────────────────┐   │
│  │    Public Subnets        │       Private Subnets                │   │
│  │                          │                                      │   │
│  │  ┌──────────────────┐   │   ┌─────────────────────────────┐   │   │
│  │  │  ALB             │   │   │  Backend (Fargate)           │   │   │
│  │  │  - Frontend :80  │   │   │  - API :8000                 │   │   │
│  │  │  - Backend :8000 │   │   └─────────────────────────────┘   │   │
│  │  └──────────────────┘   │                                      │   │
│  │                          │   ┌─────────────────────────────┐   │   │
│  │  ┌──────────────────┐   │   │  RDS PostgreSQL              │   │   │
│  │  │  Agent EC2       │   │   │  - Port :5432                │   │   │
│  │  │  - VNC :5900     │───┼──▶└─────────────────────────────┘   │   │
│  │  │  - noVNC :6080   │   │                                      │   │
│  │  │  - Agent :8080   │   │                                      │   │
│  │  │  (via ASG w/ warm│   │                                      │   │
│  │  │   pool)          │   │                                      │   │
│  │  └──────────────────┘   │                                      │   │
│  └─────────────────────────┴─────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────────┘
```

## Components

### ECS Cluster with Mixed Launch Types

- **Backend/Frontend**: Run on **Fargate** (serverless, stateless)
- **Agents**: Run on **EC2** with Capacity Provider for warm pool support

### Auto Scaling Group with Warm Pool

Agents run on EC2 instances managed by an Auto Scaling Group with warm pool:

| Setting              | Description                            | Default     |
| -------------------- | -------------------------------------- | ----------- |
| `instanceType`       | EC2 instance type                      | `c6i.large` |
| `warmPoolMinSize`    | Minimum stopped instances always ready | `2`         |
| `warmPoolMaxSize`    | Maximum prepared instances             | `5`         |
| `maxAgentContainers` | Maximum concurrent agents              | `10`        |

**Benefits:**

- **Fast startup**: ~30s from warm pool vs ~90s cold Fargate
- **Cost efficient**: Only pay for EBS while instances are stopped
- **Auto-scaling**: Capacity provider scales based on demand

### Security Groups

| Service     | Ports   | Access                   |
| ----------- | ------- | ------------------------ |
| ALB         | 80, 443 | Public                   |
| Backend     | 8000    | Internal (from ALB)      |
| Agent VNC   | 5900    | Public (for VNC clients) |
| Agent noVNC | 6080    | Public (for browser VNC) |
| Agent API   | 8080    | Internal only (VPC)      |
| RDS         | 5432    | Internal (from ECS)      |

## Files

| File          | Description                                                         |
| ------------- | ------------------------------------------------------------------- |
| `index.ts`    | Main entry point, exports stack outputs                             |
| `config.ts`   | Pulumi stack configuration                                          |
| `vpc.ts`      | VPC, subnets, internet gateway                                      |
| `database.ts` | RDS PostgreSQL instance                                             |
| `ecr.ts`      | ECR repositories + Docker image builds (auto-builds on `pulumi up`) |
| `ecs.ts`      | ECS cluster, capacity provider, task definitions, services          |
| `storage.ts`  | S3 buckets for screenshots/files                                    |

## Configuration

```bash
# Required secrets
pulumi config set --secret anthropicApiKey "sk-ant-..."
pulumi config set --secret jwtSecret "your-jwt-secret"
pulumi config set --secret dbPassword "your-db-password"

# Optional: Customize infrastructure
pulumi config set instanceType c6i.large        # Agent EC2 type
pulumi config set warmPoolMinSize 2             # Min warm instances
pulumi config set warmPoolMaxSize 5             # Max prepared instances
pulumi config set maxAgentContainers 10         # Max concurrent agents
pulumi config set backendCpu 256                # Backend task CPU
pulumi config set backendMemory 512             # Backend task memory
pulumi config set agentCpu 1024                 # Agent task CPU
pulumi config set agentMemory 2048              # Agent task memory
```

## Deployment

```bash
# First-time setup
npm install
pulumi stack init dev

# Configure secrets (see above)

# Deploy
pulumi up

# View outputs
pulumi stack output
```

## Outputs

| Output                      | Description                  |
| --------------------------- | ---------------------------- |
| `apiUrl`                    | Backend API URL              |
| `albDnsName`                | ALB DNS name                 |
| `clusterArn`                | ECS cluster ARN              |
| `agentTaskDefArn`           | Agent task definition ARN    |
| `dbEndpoint`                | RDS endpoint                 |
| `agentCapacityProviderName` | Capacity provider for agents |

## Cost Optimization

1. **Warm pool instances**: Only pay for EBS storage (~$0.10/GB/month) while stopped
2. **Fargate for backend**: Pay only when processing requests
3. **RDS**: Use `t3.micro` for dev, scale up for production
4. **Auto-termination**: Agent instances terminate after session ends

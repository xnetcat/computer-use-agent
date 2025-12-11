#!/bin/bash
set -e

# ============================================
# AWS Deployment Script (Pulumi wrapper)
# ============================================
# Simple wrapper for Pulumi deployment.
# All builds and deployments are handled by Pulumi.
#
# Usage: ./scripts/deploy.sh [stack-name] [options]
#   stack-name: Pulumi stack name (default: dev)
#   options:
#     --preview  Run pulumi preview instead of up
#     --destroy  Destroy the stack
#     --refresh  Refresh state before deployment
# ============================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
INFRA_DIR="$PROJECT_DIR/infra"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

log_info() { echo -e "${BLUE}ℹ️  $1${NC}"; }
log_success() { echo -e "${GREEN}✅ $1${NC}"; }
log_warn() { echo -e "${YELLOW}⚠️  $1${NC}"; }
log_error() { echo -e "${RED}❌ $1${NC}"; }

# Parse stack name
STACK=${1:-dev}
shift || true

# Map environment aliases to full stack names
get_stack_name() {
  local env=$1
  # Check for Pulumi.<name>.yaml file
  if [ -f "$INFRA_DIR/Pulumi.$env.yaml" ]; then
    echo "$env"
  elif [ -f "$INFRA_DIR/Pulumi.computer-use-$env.yaml" ]; then
    echo "computer-use-$env"
  else
    echo "$env"
  fi
}

STACK_NAME=$(get_stack_name "$STACK")

# Parse options
PREVIEW=false
DESTROY=false
REFRESH=false

for arg in "$@"; do
  case $arg in
    --preview) PREVIEW=true ;;
    --destroy) DESTROY=true ;;
    --refresh) REFRESH=true ;;
    --help|-h)
      echo "Usage: ./scripts/deploy.sh [stack-name] [options]"
      echo ""
      echo "Stack names: dev, prod, or full Pulumi stack name"
      echo ""
      echo "Options:"
      echo "  --preview  Run pulumi preview (dry-run)"
      echo "  --destroy  Destroy all resources"
      echo "  --refresh  Refresh state before deploying"
      echo ""
      echo "Examples:"
      echo "  ./scripts/deploy.sh prod              # Deploy prod"
      echo "  ./scripts/deploy.sh prod --preview   # Preview prod changes"
      echo "  ./scripts/deploy.sh dev --destroy    # Tear down dev"
      exit 0
      ;;
  esac
done

# Header
echo ""
echo "╔════════════════════════════════════════╗"
echo "║   Computer Use Agent - AWS Deploy      ║"
echo "╚════════════════════════════════════════╝"
echo ""
log_info "Stack: $STACK_NAME"
echo ""

# Check prerequisites
command -v pulumi &>/dev/null || { log_error "Pulumi not installed"; exit 1; }
command -v docker &>/dev/null || { log_error "Docker not installed"; exit 1; }
docker info &>/dev/null || { log_error "Docker not running"; exit 1; }

cd "$INFRA_DIR"

# Install dependencies if needed
if [ ! -d "node_modules" ]; then
  log_info "Installing dependencies..."
  npm install
fi

# Select stack
log_info "Selecting stack $STACK_NAME..."
pulumi stack select "$STACK_NAME" 2>/dev/null || {
  log_warn "Stack not found, creating..."
  pulumi stack init "$STACK_NAME"
}

# Refresh if requested
if [ "$REFRESH" = true ]; then
  log_info "Refreshing state..."
  pulumi refresh --yes
fi

# Execute Pulumi command
if [ "$DESTROY" = true ]; then
  log_warn "Destroying stack $STACK_NAME..."
  pulumi destroy --yes
elif [ "$PREVIEW" = true ]; then
  log_info "Previewing changes..."
  pulumi preview
else
  log_info "Deploying (building images, provisioning infrastructure)..."
  pulumi up --yes
  
  echo ""
  log_success "Deployment complete!"
  echo ""
  log_info "Stack outputs:"
  pulumi stack output
  
  # Fetch outputs
  ALB_DNS=$(pulumi stack output albDnsName 2>/dev/null || echo "")
  CLUSTER_NAME=$(pulumi stack output clusterName 2>/dev/null || echo "")
  ASG_ARN=$(pulumi stack output agentAsgArn 2>/dev/null || echo "")
  
  if [ -n "$ALB_DNS" ]; then
    echo ""
    log_info "🌐 URLs:"
    echo "  Frontend: http://$ALB_DNS"
    echo "  Backend:  http://$ALB_DNS/api"
  fi

  echo ""
  log_info "Running Instances:"
  
  if [ -n "$CLUSTER_NAME" ]; then
    echo "ECS Cluster: $CLUSTER_NAME"
    TASKS=$(aws ecs list-tasks --cluster "$CLUSTER_NAME" --output text --query "taskArns[]" 2>/dev/null || echo "")
    if [ -n "$TASKS" ]; then
       aws ecs describe-tasks --cluster "$CLUSTER_NAME" --tasks $TASKS --query "tasks[*].{Group:group, Status:lastStatus, Health:healthStatus, IP:containers[0].networkInterfaces[0].privateIpv4Address}" --output table
    else
       echo "  No ECS tasks found."
    fi
  fi
  
  if [ -n "$ASG_ARN" ]; then
     ASG_NAME=$(echo "$ASG_ARN" | sed 's/.*autoScalingGroupName\///')
     if [ -n "$ASG_NAME" ]; then
         echo ""
         echo "ASG: $ASG_NAME"
         INSTANCES=$(aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names "$ASG_NAME" --query "AutoScalingGroups[0].Instances" --output text)
         if [ "$INSTANCES" != "None" ] && [ -n "$INSTANCES" ]; then
             aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names "$ASG_NAME" --query "AutoScalingGroups[0].Instances[*].{ID:InstanceId, State:LifecycleState, Health:HealthStatus}" --output table
         else
             echo "  Active Instances: 0"
         fi
         
         echo "  Warm Pool Config:"
         aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names "$ASG_NAME" --query "AutoScalingGroups[0].WarmPoolConfiguration.{State:PoolState, Min:MinSize, Prepared:MaxGroupPreparedCapacity}" --output json
     fi
  fi
fi

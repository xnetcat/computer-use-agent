import * as pulumi from "@pulumi/pulumi";
import * as aws from "@pulumi/aws";
import * as awsx from "@pulumi/awsx";
import * as config from "./config";
import { vpcId, publicSubnetIds, privateSubnetIds } from "./vpc";
import { databaseUrl, dbSecurityGroupId } from "./database";
import {
  backendRepoUrl,
  agentRepoUrl,
  frontendRepoUrl,
  backendImageDigest,
  authToken,
} from "./ecr";
import { bucketArn, bucketName } from "./storage";
import * as dockerBuild from "@pulumi/docker-build";
import * as path from "path";

// Project root directory (parent of infra/)
const projectRoot = path.resolve(__dirname, "..");

// ECS Cluster
const cluster = new aws.ecs.Cluster(`${config.projectName}-cluster`, {
  name: `${config.projectName}-${config.environment}`,
  settings: [
    {
      name: "containerInsights",
      value: config.environment === "prod" ? "enabled" : "disabled",
    },
  ],
  tags: {
    Environment: config.environment,
  },
});

// Security group for ECS tasks
const ecsSecurityGroup = new aws.ec2.SecurityGroup(
  `${config.projectName}-ecs-sg`,
  {
    vpcId: vpcId,
    description: "Security group for ECS tasks",
    ingress: [
      {
        protocol: "tcp",
        fromPort: 8000,
        toPort: 8000,
        cidrBlocks: ["0.0.0.0/0"],
        description: "Backend API",
      },
      {
        protocol: "tcp",
        fromPort: 80,
        toPort: 80,
        cidrBlocks: ["0.0.0.0/0"],
        description: "Frontend",
      },
      {
        protocol: "tcp",
        fromPort: 443,
        toPort: 443,
        cidrBlocks: ["0.0.0.0/0"],
        description: "HTTPS",
      },
      {
        protocol: "tcp",
        fromPort: 5900,
        toPort: 5910,
        cidrBlocks: ["0.0.0.0/0"],
        description: "VNC direct",
      },
      {
        protocol: "tcp",
        fromPort: 6080,
        toPort: 6090,
        cidrBlocks: ["0.0.0.0/0"],
        description: "noVNC (browser VNC)",
      },
      {
        protocol: "tcp",
        fromPort: 8080,
        toPort: 8090,
        cidrBlocks: ["10.0.0.0/16"],
        description: "Agent API (internal only)",
      },
    ],
    egress: [
      {
        protocol: "-1",
        fromPort: 0,
        toPort: 0,
        cidrBlocks: ["0.0.0.0/0"],
      },
    ],
    tags: {
      Name: `${config.projectName}-ecs-sg`,
      Environment: config.environment,
    },
  }
);

// Allow ECS to access RDS
new aws.ec2.SecurityGroupRule(`${config.projectName}-ecs-to-rds`, {
  type: "ingress",
  fromPort: 5432,
  toPort: 5432,
  protocol: "tcp",
  securityGroupId: dbSecurityGroupId,
  sourceSecurityGroupId: ecsSecurityGroup.id,
  description: "Allow ECS to access RDS",
});

// ALB for backend and frontend
const alb = new aws.lb.LoadBalancer(`${config.projectName}-alb`, {
  subnets: publicSubnetIds,
  securityGroups: [ecsSecurityGroup.id],
  loadBalancerType: "application",
  tags: {
    Environment: config.environment,
  },
});

// Build frontend image with ALB URL injected
const frontendImage = new dockerBuild.Image(
  `${config.projectName}-frontend-image`,
  {
    tags: [pulumi.interpolate`${frontendRepoUrl}:latest`],
    context: {
      location: path.join(projectRoot, "frontend"),
    },
    platforms: [dockerBuild.Platform.Linux_amd64],
    push: true,
    registries: [
      {
        address: frontendRepoUrl,
        username: authToken.userName,
        password: authToken.password,
      },
    ],
    // Pass ALB URL as build argument
    buildArgs: {
      VITE_API_URL: pulumi.interpolate`http://${alb.dnsName}`,
      VITE_WS_URL: pulumi.interpolate`ws://${alb.dnsName}`,
    },
    cacheFrom: [{ local: { src: "/tmp/buildx-cache/frontend" } }],
    cacheTo: [
      {
        local: {
          dest: "/tmp/buildx-cache/frontend",
          mode: dockerBuild.CacheMode.Max,
        },
      },
    ],
  }
);

// Backend target group
const backendTargetGroup = new aws.lb.TargetGroup("cua-backend-tg-v2", {
  name: "cua-backend-tg-v2",
  port: 8000,
  protocol: "HTTP",
  targetType: "ip",
  vpcId: vpcId,
  healthCheck: {
    path: "/health",
    interval: 30,
    timeout: 5,
    healthyThreshold: 2,
    unhealthyThreshold: 3,
  },
  tags: {
    Environment: config.environment,
  },
});

// Main listener on port 80 with default action to backend
const mainListener = new aws.lb.Listener(`${config.projectName}-listener`, {
  loadBalancerArn: alb.arn,
  port: 80,
  protocol: "HTTP",
  defaultActions: [
    {
      type: "forward",
      targetGroupArn: backendTargetGroup.arn,
    },
  ],
});

// Task execution role
const taskExecutionRole = new aws.iam.Role(
  `${config.projectName}-task-exec-role`,
  {
    assumeRolePolicy: JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Action: "sts:AssumeRole",
          Principal: { Service: "ecs-tasks.amazonaws.com" },
          Effect: "Allow",
        },
      ],
    }),
  }
);

new aws.iam.RolePolicyAttachment(`${config.projectName}-task-exec-policy`, {
  role: taskExecutionRole.name,
  policyArn:
    "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy",
});

// Task role for application
const taskRole = new aws.iam.Role(`${config.projectName}-task-role`, {
  assumeRolePolicy: JSON.stringify({
    Version: "2012-10-17",
    Statement: [
      {
        Action: "sts:AssumeRole",
        Principal: { Service: "ecs-tasks.amazonaws.com" },
        Effect: "Allow",
      },
    ],
  }),
});

// Allow task to access S3
new aws.iam.RolePolicy(`${config.projectName}-task-s3-policy`, {
  role: taskRole.name,
  policy: pulumi.output(bucketArn).apply((arn) =>
    JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Action: ["s3:PutObject", "s3:GetObject", "s3:ListBucket"],
          Resource: [arn, `${arn}/*`],
        },
      ],
    })
  ),
});

// Allow task to run ECS tasks (for dynamic agent spawning)
new aws.iam.RolePolicy(`${config.projectName}-task-ecs-policy`, {
  role: taskRole.name,
  policy: pulumi.output(cluster.arn).apply((clusterArn) =>
    JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Action: [
            "ecs:RunTask",
            "ecs:StopTask",
            "ecs:DescribeTasks",
            "ecs:ListTasks",
            "ecs:TagResource",
            "ecs:DescribeContainerInstances",
          ],
          Resource: "*",
          Condition: {
            ArnEquals: {
              "ecs:cluster": clusterArn,
            },
          },
        },
        {
          Effect: "Allow",
          Action: "iam:PassRole",
          Resource: "*",
        },
        {
          Effect: "Allow",
          Action: "ec2:DescribeInstances",
          Resource: "*",
        },
      ],
    })
  ),
});

// CloudWatch log groups
const backendLogGroup = new aws.cloudwatch.LogGroup(
  `${config.projectName}-backend-logs`,
  {
    name: `/ecs/${config.projectName}-backend`,
    retentionInDays: config.environment === "prod" ? 30 : 7,
  }
);

const agentLogGroup = new aws.cloudwatch.LogGroup(
  `${config.projectName}-agent-logs`,
  {
    name: `/ecs/${config.projectName}-agent`,
    retentionInDays: config.environment === "prod" ? 30 : 7,
  }
);

// =============================================================================
// EC2 CAPACITY PROVIDER WITH WARM POOL (for fast agent startup)
// =============================================================================

// Get the latest ECS-optimized AMI
const ecsAmi = aws.ssm.getParameter({
  name: "/aws/service/ecs/optimized-ami/amazon-linux-2/recommended/image_id",
});

// IAM role for EC2 instances in the ASG
const ec2InstanceRole = new aws.iam.Role(
  `${config.projectName}-ec2-instance-role`,
  {
    assumeRolePolicy: JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Action: "sts:AssumeRole",
          Principal: { Service: "ec2.amazonaws.com" },
          Effect: "Allow",
        },
      ],
    }),
  }
);

// Attach required policies for ECS container instances
new aws.iam.RolePolicyAttachment(`${config.projectName}-ec2-ecs-policy`, {
  role: ec2InstanceRole.name,
  policyArn:
    "arn:aws:iam::aws:policy/service-role/AmazonEC2ContainerServiceforEC2Role",
});

new aws.iam.RolePolicyAttachment(`${config.projectName}-ec2-ssm-policy`, {
  role: ec2InstanceRole.name,
  policyArn: "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore",
});

// Instance profile for EC2 instances
const instanceProfile = new aws.iam.InstanceProfile(
  `${config.projectName}-instance-profile`,
  {
    role: ec2InstanceRole.name,
  }
);

// Launch template for agent EC2 instances
const agentLaunchTemplate = new aws.ec2.LaunchTemplate(
  `${config.projectName}-agent-launch-template`,
  {
    namePrefix: `${config.projectName}-agent-`,
    imageId: ecsAmi.then((param) => param.value),
    instanceType: config.instanceType,
    iamInstanceProfile: {
      arn: instanceProfile.arn,
    },
    // Network interfaces for public IP assignment
    networkInterfaces: [
      {
        deviceIndex: 0,
        associatePublicIpAddress: "true", // Required for VNC access
        securityGroups: [ecsSecurityGroup.id],
      },
    ],
    // Ensure EBS volumes are deleted when instance terminates
    blockDeviceMappings: [
      {
        deviceName: "/dev/xvda",
        ebs: {
          volumeSize: 30, // GB
          volumeType: "gp3",
          deleteOnTermination: "true", // Clean up storage on termination
        },
      },
    ],
    userData: cluster.name.apply((clusterName) =>
      Buffer.from(
        `#!/bin/bash
echo ECS_CLUSTER=${clusterName} >> /etc/ecs/ecs.config
echo ECS_ENABLE_CONTAINER_METADATA=true >> /etc/ecs/ecs.config
echo ECS_IMAGE_PULL_BEHAVIOR=always >> /etc/ecs/ecs.config
`
      ).toString("base64")
    ),
    tagSpecifications: [
      {
        resourceType: "instance",
        tags: {
          Name: `${config.projectName}-agent`,
          Environment: config.environment,
        },
      },
    ],
    tags: {
      Environment: config.environment,
    },
  }
);

// Auto Scaling Group for agent instances with warm pool
// Uses PUBLIC subnets so agents get public IPs for VNC access
const agentAsg = new aws.autoscaling.Group(
  `${config.projectName}-agent-asg`,
  {
    name: `${config.projectName}-agent-asg`,
    vpcZoneIdentifiers: publicSubnetIds, // PUBLIC subnets for VNC access
    minSize: 1, // Always keep 1 instance running
    maxSize: config.maxAgentContainers,
    desiredCapacity: 1, // Start with 1 ready for connection
    launchTemplate: {
      id: agentLaunchTemplate.id,
      version: "$Latest",
    },
    // Protect running instances from scale-in
    protectFromScaleIn: true,
    // Health check
    healthCheckType: "EC2",
    healthCheckGracePeriod: 300,
    // Instance refresh for updates - replaces instances when launch template changes
    instanceRefresh: {
      strategy: "Rolling",
      preferences: {
        minHealthyPercentage: 0, // Allow all instances to be replaced (warm pool)
        instanceWarmup: "60", // Faster warmup
        skipMatching: false, // Always refresh all instances
      },
      triggers: ["launch_template"], // Trigger refresh when launch template changes
    },
    tags: [
      {
        key: "Name",
        value: `${config.projectName}-agent`,
        propagateAtLaunch: true,
      },
      {
        key: "Environment",
        value: config.environment,
        propagateAtLaunch: true,
      },
      {
        key: "AmazonECSManaged",
        value: "true",
        propagateAtLaunch: true,
      },
    ],
    // Warm pool configuration
    warmPool: {
      poolState: "Running",
      minSize: config.warmPoolMinSize,
      maxGroupPreparedCapacity: config.warmPoolMaxSize,
      instanceReusePolicy: {
        reuseOnScaleIn: false, // Terminate instances when agents finish
      },
    },
  },
  {
    ignoreChanges: ["desiredCapacity"],
  }
);

// ECS Capacity Provider linked to the ASG
const agentCapacityProvider = new aws.ecs.CapacityProvider(
  `${config.projectName}-agent-capacity-provider`,
  {
    name: `${config.projectName}-agent-cp`,
    autoScalingGroupProvider: {
      autoScalingGroupArn: agentAsg.arn,
      managedScaling: {
        status: "ENABLED",
        targetCapacity: 100,
        minimumScalingStepSize: 1,
        maximumScalingStepSize: 2,
        instanceWarmupPeriod: 60, // Warm instances are fast
      },
      managedTerminationProtection: "ENABLED",
    },
    tags: {
      Environment: config.environment,
    },
  }
);

// Associate capacity provider with cluster
const clusterCapacityProviders = new aws.ecs.ClusterCapacityProviders(
  `${config.projectName}-cluster-capacity-providers`,
  {
    clusterName: cluster.name,
    capacityProviders: [agentCapacityProvider.name, "FARGATE"],
    defaultCapacityProviderStrategies: [
      {
        capacityProvider: "FARGATE",
        weight: 1,
        base: 1, // Backend service uses Fargate
      },
    ],
  }
);

// Backend task definition
const backendTaskDef = new aws.ecs.TaskDefinition(
  `${config.projectName}-backend-task`,
  {
    family: `${config.projectName}-backend`,
    cpu: config.backendCpu.toString(),
    memory: config.backendMemory.toString(),
    networkMode: "awsvpc",
    requiresCompatibilities: ["FARGATE"],
    executionRoleArn: taskExecutionRole.arn,
    taskRoleArn: taskRole.arn,
    containerDefinitions: pulumi
      .all([
        backendRepoUrl,
        databaseUrl,
        config.anthropicApiKey,
        config.jwtSecret,
        cluster.arn,
        agentRepoUrl,
        bucketName,
        pulumi.output(privateSubnetIds).apply((ids) => ids.join(",")),
        ecsSecurityGroup.id,
        alb.dnsName,
        config.serviceToken || pulumi.output(""),
      ])
      .apply(
        ([
          repo,
          dbUrl,
          apiKey,
          jwtSec,
          clusterArn,
          agentRepo,
          bucket,
          subnetsStr,
          securityGroup,
          albDns,
          serviceToken,
        ]) =>
          JSON.stringify([
            {
              name: "backend",
              image: `${repo}:latest`,
              essential: true,
              portMappings: [{ containerPort: 8000, protocol: "tcp" }],
              environment: [
                { name: "DATABASE_URL", value: dbUrl },
                { name: "ANTHROPIC_API_KEY", value: apiKey },
                { name: "JWT_SECRET", value: jwtSec },
                { name: "ECS_CLUSTER_ARN", value: clusterArn },
                { name: "S3_BUCKET_NAME", value: bucket },
                { name: "AWS_REGION", value: config.awsRegion },
                {
                  name: "AGENT_TASK_DEFINITION",
                  value: `${config.projectName}-agent`,
                },
                { name: "AGENT_IMAGE", value: `${agentRepo}:latest` },
                { name: "ENVIRONMENT", value: "prod" },
                { name: "ECS_SUBNETS", value: subnetsStr },
                { name: "ECS_SECURITY_GROUPS", value: securityGroup },
                { name: "BACKEND_URL", value: `http://${albDns}` },
                { name: "SERVICE_TOKEN", value: serviceToken || "" },
              ],
              logConfiguration: {
                logDriver: "awslogs",
                options: {
                  "awslogs-group": `/ecs/${config.projectName}-backend`,
                  "awslogs-region": config.awsRegion,
                  "awslogs-stream-prefix": "backend",
                },
              },
            },
          ])
      ),
  }
);

// Agent task definition (for dynamic spawning on EC2 with warm pool)
const agentTaskDef = new aws.ecs.TaskDefinition(
  `${config.projectName}-agent-task`,
  {
    family: `${config.projectName}-agent`,
    cpu: config.agentCpu.toString(),
    memory: config.agentMemory.toString(),
    networkMode: "awsvpc",
    requiresCompatibilities: ["EC2"], // Use EC2 for warm pool support
    executionRoleArn: taskExecutionRole.arn,
    taskRoleArn: taskRole.arn,
    containerDefinitions: pulumi
      .all([agentRepoUrl, config.anthropicApiKey])
      .apply(([repo, apiKey]) =>
        JSON.stringify([
          {
            name: "agent",
            image: `${repo}:latest`,
            essential: true,
            portMappings: [
              { containerPort: 5900, protocol: "tcp" },
              { containerPort: 6080, protocol: "tcp" },
              { containerPort: 8080, protocol: "tcp" },
            ],
            environment: [
              { name: "ANTHROPIC_API_KEY", value: apiKey },
              { name: "DISPLAY_NUM", value: "1" },
              { name: "WIDTH", value: "1024" },
              { name: "HEIGHT", value: "768" },
            ],
            logConfiguration: {
              logDriver: "awslogs",
              options: {
                "awslogs-group": `/ecs/${config.projectName}-agent`,
                "awslogs-region": config.awsRegion,
                "awslogs-stream-prefix": "agent",
              },
            },
          },
        ])
      ),
  }
);

// Backend service
const backendService = new aws.ecs.Service(
  `${config.projectName}-backend-service`,
  {
    cluster: cluster.arn,
    taskDefinition: backendTaskDef.arn,
    desiredCount: 1,
    launchType: "FARGATE",
    // Force new deployment when image changes
    forceNewDeployment: true,
    // Ensure deployment waits for new tasks to be healthy
    deploymentCircuitBreaker: {
      enable: true,
      rollback: true,
    },
    networkConfiguration: {
      subnets: privateSubnetIds,
      securityGroups: [ecsSecurityGroup.id],
      assignPublicIp: false,
    },
    loadBalancers: [
      {
        targetGroupArn: backendTargetGroup.arn,
        containerName: "backend",
        containerPort: 8000,
      },
    ],
    tags: {
      Environment: config.environment,
      // Include image digest to trigger updates when images change
      ImageDigest: backendImageDigest,
    },
  }
);

// Frontend target group
const frontendTargetGroup = new aws.lb.TargetGroup("cua-frontend-tg-v2", {
  name: "cua-frontend-tg-v2",
  port: 80,
  protocol: "HTTP",
  targetType: "ip",
  vpcId: vpcId,
  healthCheck: {
    path: "/",
    interval: 30,
    timeout: 5,
    healthyThreshold: 2,
    unhealthyThreshold: 3,
  },
  tags: {
    Environment: config.environment,
  },
});

// Listener rules: /api/* -> backend, everything else -> frontend
const apiListenerRule = new aws.lb.ListenerRule(
  `${config.projectName}-api-rule`,
  {
    listenerArn: mainListener.arn,
    priority: 100,
    actions: [
      {
        type: "forward",
        targetGroupArn: backendTargetGroup.arn,
      },
    ],
    conditions: [
      {
        pathPattern: {
          values: ["/api/*", "/health", "/docs", "/openapi.json", "/ws/*"],
        },
      },
    ],
  }
);

const authListenerRule = new aws.lb.ListenerRule("authListenerRule", {
  listenerArn: mainListener.arn,
  priority: 11,
  actions: [
    {
      type: "forward",
      targetGroupArn: backendTargetGroup.arn,
    },
  ],
  conditions: [
    {
      pathPattern: {
        values: ["/auth/*"],
      },
    },
  ],
});

const frontendListenerRule = new aws.lb.ListenerRule(
  `${config.projectName}-frontend-rule`,
  {
    listenerArn: mainListener.arn,
    priority: 200,
    actions: [
      {
        type: "forward",
        targetGroupArn: frontendTargetGroup.arn,
      },
    ],
    conditions: [
      {
        pathPattern: {
          values: ["/*"],
        },
      },
    ],
  }
);

// Frontend log group
const frontendLogGroup = new aws.cloudwatch.LogGroup(
  `${config.projectName}-frontend-logs`,
  {
    name: `/ecs/${config.projectName}-frontend`,
    retentionInDays: 7,
    tags: {
      Environment: config.environment,
    },
  }
);

// Frontend task definition
const frontendTaskDef = new aws.ecs.TaskDefinition(
  `${config.projectName}-frontend-task`,
  {
    family: `${config.projectName}-frontend`,
    cpu: "256",
    memory: "512",
    networkMode: "awsvpc",
    requiresCompatibilities: ["FARGATE"],
    executionRoleArn: taskExecutionRole.arn,
    containerDefinitions: pulumi
      .all([frontendImage.ref, frontendLogGroup.name])
      .apply(([imageRef, logGroupName]) =>
        JSON.stringify([
          {
            name: "frontend",
            image: imageRef,
            essential: true,
            portMappings: [
              {
                containerPort: 80,
                hostPort: 80,
                protocol: "tcp",
              },
            ],
            environment: [
              {
                name: "VITE_API_URL",
                value: "",
              },
            ],
            logConfiguration: {
              logDriver: "awslogs",
              options: {
                "awslogs-group": logGroupName,
                "awslogs-region": config.awsRegion,
                "awslogs-stream-prefix": "frontend",
              },
            },
          },
        ])
      ),
    tags: {
      Environment: config.environment,
    },
  }
);

// Frontend service
const frontendService = new aws.ecs.Service(
  `${config.projectName}-frontend-service`,
  {
    cluster: cluster.arn,
    taskDefinition: frontendTaskDef.arn,
    desiredCount: 1,
    launchType: "FARGATE",
    forceNewDeployment: true,
    deploymentCircuitBreaker: {
      enable: true,
      rollback: true,
    },
    networkConfiguration: {
      subnets: privateSubnetIds,
      securityGroups: [ecsSecurityGroup.id],
      assignPublicIp: false,
    },
    loadBalancers: [
      {
        targetGroupArn: frontendTargetGroup.arn,
        containerName: "frontend",
        containerPort: 80,
      },
    ],
    tags: {
      Environment: config.environment,
      ImageDigest: frontendImage.digest,
    },
  }
);

export const clusterArn = cluster.arn;
export const clusterName = cluster.name;
export const albDnsName = alb.dnsName;
export const backendServiceArn = backendService.id;
export const frontendServiceArn = frontendService.id;
export const agentTaskDefArn = agentTaskDef.arn;
export const ecsSecurityGroupId = ecsSecurityGroup.id;
export const agentCapacityProviderName = agentCapacityProvider.name;
export const agentAsgArn = agentAsg.arn;

import * as aws from "@pulumi/aws";
import * as dockerBuild from "@pulumi/docker-build";
import * as pulumi from "@pulumi/pulumi";
import * as config from "./config";
import * as path from "path";

// Project root directory (parent of infra/)
const projectRoot = path.resolve(__dirname, "..");

// ECR repositories for our images
const backendRepo = new aws.ecr.Repository(`${config.projectName}-backend`, {
  name: `${config.projectName}-backend`,
  imageTagMutability: "MUTABLE",
  imageScanningConfiguration: {
    scanOnPush: true,
  },
  forceDelete: config.environment !== "prod",
  tags: {
    Environment: config.environment,
  },
});

const agentRepo = new aws.ecr.Repository(`${config.projectName}-agent`, {
  name: `${config.projectName}-agent`,
  imageTagMutability: "MUTABLE",
  imageScanningConfiguration: {
    scanOnPush: true,
  },
  forceDelete: config.environment !== "prod",
  tags: {
    Environment: config.environment,
  },
});

const frontendRepo = new aws.ecr.Repository(`${config.projectName}-frontend`, {
  name: `${config.projectName}-frontend`,
  imageTagMutability: "MUTABLE",
  imageScanningConfiguration: {
    scanOnPush: true,
  },
  forceDelete: config.environment !== "prod",
  tags: {
    Environment: config.environment,
  },
});

// Lifecycle policies to keep images manageable
const lifecyclePolicy = JSON.stringify({
  rules: [
    {
      rulePriority: 1,
      description: "Keep only last 10 images",
      selection: {
        tagStatus: "any",
        countType: "imageCountMoreThan",
        countNumber: 10,
      },
      action: {
        type: "expire",
      },
    },
  ],
});

new aws.ecr.LifecyclePolicy(`${config.projectName}-backend-lifecycle`, {
  repository: backendRepo.name,
  policy: lifecyclePolicy,
});

new aws.ecr.LifecyclePolicy(`${config.projectName}-agent-lifecycle`, {
  repository: agentRepo.name,
  policy: lifecyclePolicy,
});

new aws.ecr.LifecyclePolicy(`${config.projectName}-frontend-lifecycle`, {
  repository: frontendRepo.name,
  policy: lifecyclePolicy,
});

// Get ECR authorization token for Docker builds
// Get ECR authorization token for Docker builds
export const authToken = aws.ecr.getAuthorizationTokenOutput({});

// Build and push Docker images to ECR
// Images are rebuilt when source files change

export const backendImage = new dockerBuild.Image(
  `${config.projectName}-backend-image`,
  {
    tags: [pulumi.interpolate`${backendRepo.repositoryUrl}:latest`],
    context: {
      location: path.join(projectRoot, "backend"),
    },
    platforms: [dockerBuild.Platform.Linux_amd64],
    push: true,
    registries: [
      {
        address: backendRepo.repositoryUrl,
        username: authToken.userName,
        password: authToken.password,
      },
    ],
    // Use local buildkit cache (inline mode doesn't require pre-existing images)
    cacheFrom: [{ local: { src: "/tmp/buildx-cache/backend" } }],
    cacheTo: [
      {
        local: {
          dest: "/tmp/buildx-cache/backend",
          mode: dockerBuild.CacheMode.Max,
        },
      },
    ],
  }
);

export const agentImage = new dockerBuild.Image(
  `${config.projectName}-agent-image`,
  {
    tags: [pulumi.interpolate`${agentRepo.repositoryUrl}:latest`],
    context: {
      location: path.join(projectRoot, "agent"),
    },
    platforms: [dockerBuild.Platform.Linux_amd64],
    push: true,
    registries: [
      {
        address: agentRepo.repositoryUrl,
        username: authToken.userName,
        password: authToken.password,
      },
    ],
    cacheFrom: [{ local: { src: "/tmp/buildx-cache/agent" } }],
    cacheTo: [
      {
        local: {
          dest: "/tmp/buildx-cache/agent",
          mode: dockerBuild.CacheMode.Max,
        },
      },
    ],
  }
);

// Export repository URLs
export const backendRepoUrl = backendRepo.repositoryUrl;
export const agentRepoUrl = agentRepo.repositoryUrl;
export const frontendRepoUrl = frontendRepo.repositoryUrl;

// Export image digests (useful for triggering ECS updates)
export const backendImageDigest = backendImage.digest;
export const agentImageDigest = agentImage.digest;

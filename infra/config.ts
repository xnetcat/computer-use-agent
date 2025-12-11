import * as pulumi from "@pulumi/pulumi";

const config = new pulumi.Config();

// Environment settings
export const environment = pulumi.getStack(); // dev, staging, prod
export const projectName = "computer-use-agent";

// AWS settings
export const awsRegion = config.get("aws:region") || "us-east-1";

// Application settings
export const anthropicApiKey = config.requireSecret("anthropicApiKey");
export const jwtSecret = config.requireSecret("jwtSecret");

// Database settings
export const dbName = config.get("dbName") || "sessions";
export const dbUsername = config.get("dbUsername") || "postgres";
export const dbPassword = config.requireSecret("dbPassword");

// Container settings
export const backendCpu = config.getNumber("backendCpu") || 256;
export const backendMemory = config.getNumber("backendMemory") || 512;
export const agentCpu = config.getNumber("agentCpu") || 1024;
export const agentMemory = config.getNumber("agentMemory") || 2048;

// Scaling settings
export const minAgentContainers = config.getNumber("minAgentContainers") || 0;
export const maxAgentContainers = config.getNumber("maxAgentContainers") || 10;

// Domain settings (optional)
export const domainName = config.get("domainName");
export const certificateArn = config.get("certificateArn");

// Service token for agent authentication
export const serviceToken = config.getSecret("serviceToken");

// EC2 Capacity Provider settings (for warm pool)
export const instanceType = config.get("instanceType") || "c6i.large";
export const warmPoolMinSize = config.getNumber("warmPoolMinSize") || 2;
export const warmPoolMaxSize = config.getNumber("warmPoolMaxSize") || 5;
export const warmPoolScaleThreshold =
  config.getNumber("warmPoolScaleThreshold") || 50; // Scale up when utilization > 50%

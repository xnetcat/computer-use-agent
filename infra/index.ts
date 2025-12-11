import * as pulumi from "@pulumi/pulumi";

// Import all infrastructure modules
import * as config from "./config";
import * as vpc from "./vpc";
import * as database from "./database";
import * as ecr from "./ecr";
import * as ecs from "./ecs";
import * as storage from "./storage";

// Export configuration
export const environment = config.environment;
export const projectName = config.projectName;

// Export VPC outputs
export const vpcId = vpc.vpcId;
export const publicSubnetIds = vpc.publicSubnetIds;
export const privateSubnetIds = vpc.privateSubnetIds;

// Export database outputs
export const dbEndpoint = database.dbEndpoint;
export const dbAddress = database.dbAddress;

// Export ECR outputs
export const backendRepoUrl = ecr.backendRepoUrl;
export const agentRepoUrl = ecr.agentRepoUrl;
export const frontendRepoUrl = ecr.frontendRepoUrl;

// Export ECS outputs
export const clusterArn = ecs.clusterArn;
export const clusterName = ecs.clusterName;
export const albDnsName = ecs.albDnsName;
export const agentTaskDefArn = ecs.agentTaskDefArn;
export const agentCapacityProviderName = ecs.agentCapacityProviderName;
export const agentAsgArn = ecs.agentAsgArn;

// Export storage outputs
export const bucketName = storage.bucketName;
export const bucketArn = storage.bucketArn;

// Construct API URL
export const apiUrl = pulumi.interpolate`http://${ecs.albDnsName}`;

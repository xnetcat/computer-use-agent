import * as pulumi from "@pulumi/pulumi";
import * as aws from "@pulumi/aws";
import * as config from "./config";
import { vpcId, privateSubnetIds } from "./vpc";

// Security group for RDS
const dbSecurityGroup = new aws.ec2.SecurityGroup(
  `${config.projectName}-db-sg`,
  {
    vpcId: vpcId,
    description: "Security group for RDS PostgreSQL",
    ingress: [
      {
        protocol: "tcp",
        fromPort: 5432,
        toPort: 5432,
        cidrBlocks: ["10.0.0.0/16"], // Allow from VPC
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
      Name: `${config.projectName}-db-sg`,
      Environment: config.environment,
    },
  }
);

// RDS subnet group
const dbSubnetGroup = new aws.rds.SubnetGroup(
  `${config.projectName}-db-subnet`,
  {
    subnetIds: privateSubnetIds,
    tags: {
      Name: `${config.projectName}-db-subnet`,
      Environment: config.environment,
    },
  }
);

// RDS PostgreSQL instance
const database = new aws.rds.Instance(`${config.projectName}-db`, {
  engine: "postgres",
  engineVersion: "16.3",
  instanceClass: config.environment === "prod" ? "db.t3.small" : "db.t3.micro",
  allocatedStorage: 20,
  dbName: config.dbName,
  username: config.dbUsername,
  password: config.dbPassword,
  dbSubnetGroupName: dbSubnetGroup.name,
  vpcSecurityGroupIds: [dbSecurityGroup.id],
  skipFinalSnapshot: config.environment !== "prod",
  publiclyAccessible: false,
  multiAz: config.environment === "prod",
  storageEncrypted: true,
  tags: {
    Name: `${config.projectName}-db`,
    Environment: config.environment,
  },
});

export const dbEndpoint = database.endpoint;
export const dbAddress = database.address;
export const dbPort = database.port;
export const dbSecurityGroupId = dbSecurityGroup.id;

// Construct DATABASE_URL with connection pooling
export const databaseUrl = pulumi.interpolate`postgresql://${config.dbUsername}:${config.dbPassword}@${database.address}:${database.port}/${config.dbName}?connection_limit=5&pool_timeout=10`;

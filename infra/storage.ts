import * as pulumi from "@pulumi/pulumi";
import * as aws from "@pulumi/aws";
import * as config from "./config";

// S3 Bucket for session screenshots
export const bucket = new aws.s3.Bucket(`${config.projectName}-screenshots`, {
  bucket: `${config.projectName}-screenshots-${config.environment}`,
  acl: "private",
  tags: {
    Environment: config.environment,
    Project: config.projectName,
  },
});

// Block public access
new aws.s3.BucketPublicAccessBlock(`${config.projectName}-screenshots-block`, {
  bucket: bucket.id,
  blockPublicAcls: true,
  blockPublicPolicy: true,
  ignorePublicAcls: true,
  restrictPublicBuckets: true,
});

export const bucketName = bucket.id;
export const bucketArn = bucket.arn;

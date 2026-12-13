import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { requiredReleaseArtifacts, requiredReleaseFiles } from "../src/update-manifest.ts";
import {
  createS3R2Transport,
  DEFAULT_R2_BUCKET,
  resolveS3R2ConfigFromEnv,
  type R2GetObjectResult,
  type R2ObjectMetadata,
  type R2PutObjectInput,
  type R2Transport,
  type S3R2Config,
} from "./r2-s3-transport.ts";
import { runCli } from "./r2-updates-cli.ts";

export type { CliDeps } from "./r2-updates-cli.ts";
export { runCli } from "./r2-updates-cli.ts";
export {
  pauseChannel,
  publishRelease,
  rollbackChannel,
  type PauseChannelOptions,
  type PauseChannelResult,
  type PublishReleaseOptions,
  type PublishReleaseResult,
  type RollbackChannelOptions,
  type RollbackChannelResult,
} from "./r2-updates-publish.ts";
export { contentTypeForKey } from "./r2-updates-manifest.ts";
export {
  createS3R2Transport,
  DEFAULT_R2_BUCKET,
  requiredReleaseArtifacts,
  requiredReleaseFiles,
  resolveS3R2ConfigFromEnv,
  type R2GetObjectResult,
  type R2ObjectMetadata,
  type R2PutObjectInput,
  type R2Transport,
  type S3R2Config,
};

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  const code = await runCli(process.argv.slice(2));
  process.exit(code);
}

import { createHash, sign } from "node:crypto";

import {
  CLOUD_ADMIN_SECRET_HEADER,
  type CloudPlanTier,
} from "@sigo/cloud-environments/contract";

import type { TestEnvironment } from "./environments.ts";
import { TEST_CLOUD_ADMIN_SECRET, type TestService } from "./service.ts";

// Shared request signing, polling, and Cloud plan helpers for the Cloud environment test files.

export function signEnvRequest(
  environment: TestEnvironment,
  method: string,
  path: string,
  body: string,
  timestamp = Date.now(),
): string {
  const bodyDigest = createHash("sha256").update(body).digest("base64url");
  const message = `Sigo environment request v1\0${method}\0${path}\0${timestamp}\0${bodyDigest}`;
  const signature = sign("sha256", Buffer.from(message), {
    key: environment.signingKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `Sigo-Environment ${timestamp}.${signature}`;
}

export async function waitFor<T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  timeoutMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let value = await read();
  while (!accept(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 40));
    value = await read();
  }
  return value;
}

export async function setCloudPlan(
  service: TestService,
  sessionToken: string,
  body: { plan: CloudPlanTier; dailyLimitSeconds?: number },
): Promise<Response> {
  return service.fetch("/v1/cloud/plan", {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${sessionToken}`,
      "Content-Type": "application/json",
      [CLOUD_ADMIN_SECRET_HEADER]: TEST_CLOUD_ADMIN_SECRET,
    },
    body: JSON.stringify(body),
  });
}

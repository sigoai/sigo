import { createDecipheriv } from "node:crypto";

import {
  pushAssociatedData,
  pushContentSchema,
  pushEnvelopeSchema,
} from "@sigo/notifications/contract";
import { expect } from "vitest";

import type { TestService } from "./service.ts";

/** Inspect clear fields only. Random base64 can coincidentally contain short names. */
export function visiblePush(message: unknown) {
  return JSON.stringify(message, (field, value: unknown) =>
    field === "sealed" ? undefined : value,
  );
}

export function openNotification(message: unknown, key: Buffer) {
  const envelope = pushEnvelopeSchema.parse(Reflect.get(Object(message), "data"));
  const bytes = Buffer.from(envelope.sealed, "base64");
  const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(pushAssociatedData(envelope.registration)));
  cipher.setAuthTag(bytes.subarray(-16));
  const plaintext = Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]);
  return pushContentSchema.parse(JSON.parse(plaintext.toString()));
}

/** How long an alert waits to be answered elsewhere, and how long after a failed send it goes out again. */
export const ALERT_DELAY = 10_000;
export const ALERT_RETRY = 30_000;

/** Skips the wait before the alerts of a Workspace are sent, or before failed ones are sent again. */
export async function alertAfter(
  service: TestService,
  workspaceId: string,
  ms: number,
  alerts = 1,
) {
  await expect.poll(() => service.elapse(workspaceId, ms)).toBe(alerts);
}

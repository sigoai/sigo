import { createDecipheriv } from "node:crypto";

import {
  pushAssociatedData,
  pushContentSchema,
  pushEnvelopeSchema,
} from "@sigo/notifications/contract";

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

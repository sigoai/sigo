import { z } from "zod";

// Channel enrollment challenge and device labels.

export const token: z.ZodString = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const challengeResponseSchema: z.ZodObject<{
  challenge: z.ZodString;
}> = z.object({ challenge: token });

/** Device kind: determines the icon and "Phone / Tablet / Computer / Browser" label in the list. */
export const deviceKindSchema: z.ZodEnum<{
  phone: "phone";
  tablet: "tablet";
  computer: "computer";
  browser: "browser";
}> = z.enum(["phone", "tablet", "computer", "browser"]);
export type DeviceKind = z.infer<typeof deviceKindSchema>;

/** Self-reported device name and kind, used only for identification in the device list and "New device connected", not for trust decisions. */
export const deviceLabelSchema: z.ZodObject<{
  name: z.ZodString;
  kind: z.ZodEnum<{
    phone: "phone";
    tablet: "tablet";
    computer: "computer";
    browser: "browser";
  }>;
}> = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u),
  kind: deviceKindSchema,
});
export type DeviceLabel = z.infer<typeof deviceLabelSchema>;

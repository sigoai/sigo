import { z } from "zod";

/**
 * `POST /v1/notifications/email-test`: an operator sends one test email through the configured `EmailSender` to prove
 * delivery end to end (development and staging). Requires an Account session plus the Cloud admin secret header.
 */
export const EMAIL_TEST_PATH = "/v1/notifications/email-test";

export const emailTestRequestSchema: z.ZodObject<{ to: z.ZodEmail }> = z.object({
  to: z.email(),
});
export type EmailTestRequest = z.infer<typeof emailTestRequestSchema>;

export const emailTestResponseSchema: z.ZodObject<{
  status: z.ZodEnum<{
    sent: "sent";
    skipped: "skipped";
    rate_limited: "rate_limited";
    failed: "failed";
  }>;
  messageId: z.ZodOptional<z.ZodString>;
}> = z.object({
  status: z.enum(["sent", "skipped", "rate_limited", "failed"]),
  messageId: z.string().optional(),
});
export type EmailTestResponse = z.infer<typeof emailTestResponseSchema>;

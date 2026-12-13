import { z } from "zod";

export const previewProxyRequestSchema: z.ZodObject<{
  requestId: z.ZodString;
  method: z.ZodEnum<{ GET: "GET"; HEAD: "HEAD" }>;
  path: z.ZodString;
  cookie: z.ZodOptional<z.ZodString>;
  accept: z.ZodOptional<z.ZodString>;
}> = z.object({
  requestId: z.string().min(1).max(128),
  method: z.enum(["GET", "HEAD"]),
  path: z.string().min(1).max(2048),
  cookie: z.string().max(8192).optional(),
  accept: z.string().max(1024).optional(),
});
export type PreviewProxyRequest = z.infer<typeof previewProxyRequestSchema>;

export const previewProxyResponseSchema: z.ZodObject<{
  requestId: z.ZodString;
  status: z.ZodNumber;
  headers: z.ZodRecord<z.ZodString, z.ZodString>;
  bodyBase64: z.ZodString;
}> = z.object({
  requestId: z.string().min(1).max(128),
  status: z.number().int().min(100).max(599),
  headers: z.record(z.string(), z.string()),
  bodyBase64: z.string(),
});
export type PreviewProxyResponse = z.infer<typeof previewProxyResponseSchema>;

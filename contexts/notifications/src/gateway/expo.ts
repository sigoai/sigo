import { z } from "zod";

import type { PushGatewayError } from "../contract.ts";

// Shared Expo Push forwarding and JSON response helpers used by the environment-signed gateway (handler.ts), push credentials (credentials.ts), and Live Activity (live-activity.ts).

const EXPO_PUSH = "https://exp.host/--/api/v2/push/";
const EXPO_TIMEOUT_MS = 5000;

/** Expo Push ticket / receipt. */
export interface ExpoTicket {
  status: "ok" | "error";
  id?: string | undefined;
  details?: { error?: string | undefined } | undefined;
}

const ticketSchema: z.ZodType<ExpoTicket> = z.object({
  status: z.enum(["ok", "error"]),
  id: z.string().optional(),
  details: z.object({ error: z.string().optional() }).optional(),
});
export const sendResponseSchema: z.ZodType<{ data: ExpoTicket }> = z.object({ data: ticketSchema });
export const receiptsResponseSchema: z.ZodType<{ data: Record<string, ExpoTicket> }> = z.object({
  data: z.record(z.string(), ticketSchema),
});

export function json(body: object, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export function failure(error: PushGatewayError["error"], status: number): Response {
  return json({ error }, status);
}

export function parse<T>(schema: z.ZodType<T>, body: string): T | undefined {
  try {
    const parsed = schema.safeParse(JSON.parse(body));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export async function expo(
  path: "send" | "getReceipts",
  body: object,
  accessToken?: string,
): Promise<unknown> {
  const response = await fetch(EXPO_PUSH + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
    },
    body: JSON.stringify(body),
    // Workers do not support redirect: "error"; with "manual", 3xx is not ok and fails below.
    redirect: "manual",
    signal: AbortSignal.timeout(EXPO_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Expo Push request failed.");
  }
  return response.json();
}

import {
  LARK_LOGIN_PATH,
  LARK_DECISION_PATH,
  larkProofSchema,
  larkLaunchSchema,
} from "@sigo/accounts/contract";
import { z } from "zod";

import { readAccountBearerToken } from "./account-api.ts";

const decision = z.union([
  z.object({ handoff: z.string() }),
  z.object({ linked: z.literal(true) }),
  z.object({ conflict: z.string(), pending: larkProofSchema }),
]);
const result = z.discriminatedUnion("lark", [
  z.object({ lark: z.literal("choice"), pending: larkProofSchema, company: z.string() }),
  z.object({ lark: z.literal("mismatch"), company: z.string() }),
  z.object({ lark: z.enum(["cancelled", "failed", "verified", "identity_taken"]) }),
]);
const flow = z.object({
  browser: larkProofSchema,
  path: z.string(),
  result: z
    .union([
      result,
      z.object({ lark: z.literal("conflict"), name: z.string(), pending: larkProofSchema }),
      z.object({ lark: z.literal("expired") }),
    ])
    .optional(),
  linking: z.boolean().optional(),
});
export type LarkResult =
  | z.infer<typeof result>
  | { lark: "conflict"; name: string; pending: string }
  | { lark: "expired" };

function key(service: URL) {
  return "sigo-lark:" + service.origin;
}

function read(service: URL) {
  try {
    return flow.safeParse(JSON.parse(sessionStorage.getItem(key(service)) ?? "null")).data;
  } catch {
    return;
  }
}

export function clearLark(service: URL) {
  try {
    sessionStorage.removeItem(key(service));
  } catch {
    // A browser without tab storage cannot retain a pending login.
  }
}

async function post(service: URL, path: string, body: object, bearer?: string) {
  const response = await fetch(new URL(path, service), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(bearer && { Authorization: "Bearer " + bearer }),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw new Error(
      response.status === 409 ? "expired" : response.status === 429 ? "limited" : "failed",
    );
  return response.json();
}

export async function availableLark(service: URL, token: string) {
  const response = await post(service, LARK_LOGIN_PATH, { token });
  return z.object({ available: z.boolean() }).parse(response).available;
}

export function startLark(service: URL, token: string, path: string) {
  return launchLark(service, { token }, path);
}

export function startVerification(service: URL, workspaceId: string, path: string) {
  return launchLark(service, { workspaceId }, path, readAccountBearerToken(service));
}

async function launchLark(
  service: URL,
  target: { token: string } | { workspaceId: string },
  path: string,
  bearer?: string,
) {
  const browser = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  const response = await post(service, LARK_LOGIN_PATH, { ...target, browser }, bearer);
  const { launch } = larkLaunchSchema.parse(response);
  const url = new URL(launch);
  if (url.origin !== service.origin) throw new Error("failed");
  sessionStorage.setItem(key(service), JSON.stringify({ browser, path }));
  return url.href;
}

export function saveLarkResult(service: URL, hash: string) {
  const saved = read(service);
  const params = new URLSearchParams(hash);
  if (!saved || !params.has("lark") || saved.result) return;
  const parsed = result.safeParse(Object.fromEntries(params));
  sessionStorage.setItem(
    key(service),
    JSON.stringify({ ...saved, result: parsed.data ?? { lark: "failed" } }),
  );
  return saved.path;
}

export function larkResult(service: URL, path: string) {
  const saved = read(service);
  return saved?.path === path ? saved.result : undefined;
}

export function linkLark(service: URL) {
  const saved = read(service);
  if (saved?.result?.lark === "choice")
    sessionStorage.setItem(key(service), JSON.stringify({ ...saved, linking: true }));
}

export async function completeLarkLink(service: URL) {
  const saved = read(service);
  if (!saved?.linking || saved.result?.lark !== "choice") {
    clearLark(service);
    return;
  }
  let next: LarkResult;
  try {
    const response = await decideLark(service, saved.result.pending, "link");
    if ("linked" in response) {
      clearLark(service);
      return;
    }
    next =
      "conflict" in response
        ? { lark: "conflict", name: response.conflict, pending: response.pending }
        : { lark: "failed" };
  } catch {
    next = { lark: "expired" };
  }
  sessionStorage.setItem(key(service), JSON.stringify({ ...saved, linking: false, result: next }));
}

export async function decideLark(
  service: URL,
  pending: string,
  action: "create" | "link" | "switch",
) {
  const saved = read(service);
  if (!saved) throw new Error("expired");
  const response = await post(
    service,
    LARK_DECISION_PATH,
    { pending, browser: saved.browser, action },
    action === "link" ? readAccountBearerToken(service) : undefined,
  );
  return decision.parse(response);
}

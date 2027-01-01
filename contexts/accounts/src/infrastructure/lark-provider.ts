import { z } from "zod";

import { larkCompanySchema, type LarkFailure } from "../contract/lark.ts";

const open = "https://open.larksuite.com/open-apis";
const oauth = "https://accounts.larksuite.com/oauth/v3";
const problem = z.object({
  code: z.number().optional(),
  error: z.string().optional(),
  msg: z.string().optional(),
});
const user = z.object({
  code: z.literal(0),
  data: z.object({
    open_id: z.string().min(1).max(256),
    tenant_key: z.string().min(1).max(256),
    tenant_name: larkCompanySchema.optional(),
    // Only labels the Account, so an unusable name never stops a sign-in.
    name: z.string().trim().min(1).max(256).optional().catch(undefined),
  }),
});

export function authorizeLark(
  appId: string,
  callback: string,
  state: string,
  challenge: string,
): string {
  const url = new URL(oauth + "/authorize");
  url.search = new URLSearchParams({
    client_id: appId,
    redirect_uri: callback,
    response_type: "code",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.href;
}

// Provider errors can include credentials. Only fixed codes cross this boundary.
export function larkProblem(value: unknown): LarkFailure {
  const result = problem.safeParse(value);
  if (!result.success) return "failed";
  const { code, msg, error } = result.data;
  if (code === 10014)
    return /app[_ ]?id/i.test(msg ?? "") && !/secret/i.test(msg ?? "") ? "bad_id" : "bad_secret";
  if (code === 20028) return "bad_id";
  if (code === 20002 || error === "invalid_client") return "bad_secret";
  if (code === 20029) return "callback";
  if (error === "access_denied") return "cancelled";
  if (
    error === "app_disabled" ||
    code === 99991662 ||
    code === 99991673 ||
    /disabled|not enabled/i.test(msg ?? "")
  )
    return "disabled";
  if (/unpublished|not published/i.test(msg ?? "")) return "unpublished";
  return "failed";
}

async function post(url: string, body: object): Promise<unknown> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
  });
  return response.json();
}

export async function checkLarkApp(
  appId: string,
  secret: string,
): Promise<LarkFailure | undefined> {
  try {
    const value = await post(open + "/auth/v3/app_access_token/internal", {
      app_id: appId,
      app_secret: secret,
    });
    if (
      z.object({ code: z.literal(0), app_access_token: z.string().min(1) }).safeParse(value).success
    )
      return;
    return larkProblem(value);
  } catch {
    return "failed";
  }
}

export interface LarkUser {
  openId: string;
  tenantKey: string;
  company: string | null;
  name: string | null;
}

export async function readLarkUser(
  appId: string,
  secret: string,
  callback: string,
  code: string,
  verifier: string,
): Promise<LarkFailure | LarkUser> {
  try {
    const value = await post(oauth + "/token", {
      grant_type: "authorization_code",
      client_id: appId,
      client_secret: secret,
      redirect_uri: callback,
      code,
      code_verifier: verifier,
    });
    const token = z
      .object({ code: z.literal(0).optional(), access_token: z.string().min(1) })
      .safeParse(value);
    if (!token.success) return larkProblem(value);
    const response = await fetch(open + "/authen/v1/user_info", {
      headers: { Authorization: "Bearer " + token.data.access_token },
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    const profile: unknown = await response.json();
    const parsed = user.safeParse(profile);
    if (!parsed.success) return larkProblem(profile);
    const { open_id, tenant_key, tenant_name, name } = parsed.data.data;
    return {
      openId: open_id,
      tenantKey: tenant_key,
      company: tenant_name ?? null,
      name: name ?? null,
    };
  } catch {
    return "failed";
  }
}

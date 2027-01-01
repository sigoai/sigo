import {
  LARK_LOGIN_PATH,
  LARK_DECISION_PATH,
  larkProofSchema,
  larkCallbackSchema as result,
  LARK_AUTHORIZE_PATH,
  larkLaunchSchema,
} from "@sigo/accounts/contract";
import {
  workspaceIdSchema,
  larkAddressSchema,
  larkDecisionResultSchema,
  type LarkTarget,
} from "@sigo/workspaces/contract";
import { z } from "zod";

import { readAccountBearerToken } from "./account-api.ts";
import { rememberLarkAddress, rememberedAddressSchema } from "./lark-address.ts";
import { leaveApp, pageOrigin } from "./page-location.ts";
import { signOut } from "./sign-out.ts";

export type LarkProblemCode = "expired" | "unavailable" | "sign_in_again" | "limited" | "failed";

export class LarkProblem extends Error {
  readonly code: LarkProblemCode;
  constructor(code: LarkProblemCode) {
    super(code);
    this.code = code;
  }
}

const flow = z.object({
  browser: larkProofSchema,
  mobile: z.uuid().optional(),
  path: z.string(),
  address: rememberedAddressSchema.optional(),
  result: z.union([result, z.object({ lark: z.literal("expired") })]).optional(),
  linkAttempt: larkProofSchema.optional(),
  existingLark: z.boolean().optional(),
  /** Someone signed in went to Lark to link it to their Account. */
  linking: z.boolean().optional(),
});
export type LarkResult = z.infer<typeof result> | { lark: "expired" };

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
    throw new LarkProblem(
      response.status === 404 && "address" in body
        ? "unavailable"
        : response.status === 401 || response.status === 403
          ? "sign_in_again"
          : response.status === 409
            ? "expired"
            : response.status === 429
              ? "limited"
              : "failed",
    );
  return response.json();
}

export async function availableLark(service: URL, token: string) {
  const response = await post(service, LARK_LOGIN_PATH, { token });
  return z.object({ available: z.boolean() }).parse(response).available;
}

/** What a sign-in link leads to. Only a signed-in person learns which Workspace it is. */
export async function findLark(service: URL, address: string) {
  const bearer = readAccountBearerToken(service);
  return larkAddressSchema.parse(await post(service, LARK_LOGIN_PATH, { address }, bearer));
}

function randomProof() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

export function startLark(service: URL, token: string, path: string) {
  return launchLark(service, { token }, path);
}

export async function linkVerification(service: URL, pending: string) {
  const saved = read(service);
  const bearer = readAccountBearerToken(service);
  if (!saved || !bearer) throw new LarkProblem("expired");
  const response = await submitDecision(service, saved.browser, pending, "link", bearer);
  return "conflict" in response ? saveConflict(service, saved, response) : response;
}

export async function launchLark(service: URL, target: LarkTarget, path: string, bearer?: string) {
  const browser = randomProof();
  const response = await post(service, LARK_LOGIN_PATH, { ...target, browser }, bearer);
  const { launch } = larkLaunchSchema.parse(response);
  const url = new URL(launch);
  if (url.origin !== service.origin || url.pathname !== LARK_AUTHORIZE_PATH)
    throw new LarkProblem("failed");
  const address =
    "address" in target && !target.link
      ? rememberedAddressSchema.parse({
          address: target.address,
          name: z.object({ name: z.string() }).parse(response).name,
        })
      : undefined;
  sessionStorage.setItem(
    key(service),
    JSON.stringify({ browser, path, address, linking: !!bearer }),
  );
  return url.href;
}

export function saveLarkResult(service: URL, hash: string) {
  const saved = read(service);
  const params = new URLSearchParams(hash);
  const mobile = z
    .object({ mobile: z.uuid(), browser: larkProofSchema })
    .safeParse(Object.fromEntries(params));
  if (mobile.success) {
    const choice = result.safeParse(Object.fromEntries(params));
    if (choice.data?.lark !== "choice") return;
    const path = "/login";
    sessionStorage.setItem(
      key(service),
      JSON.stringify({ ...mobile.data, path, result: choice.data }),
    );
    return path;
  }
  if (!saved || !params.has("lark")) return;
  if (saved.existingLark) {
    sessionStorage.setItem(
      key(service),
      JSON.stringify({ ...saved, existingLark: false, result: { lark: "failed" } }),
    );
    return saved.path;
  }
  if (saved.result) return;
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

export function larkAddressFlow(service: URL, path?: string) {
  const saved = read(service);
  if (path && saved?.path !== path) return;
  return (saved?.address || saved?.mobile) && saved.result
    ? { ...saved.address, mobile: saved.mobile, result: saved.result }
    : undefined;
}

/** Whether the person already asked to link what Lark answered to the Account they have open. */
export function askedToLinkLark(service: URL, path: string) {
  const saved = read(service);
  return saved?.path === path && !!saved.linking && saved.result?.lark === "choice";
}

/** The Workspace name of a sign-in that left for Lark from this page and has not come back. */
export function unfinishedLark(service: URL, path: string) {
  const saved = read(service);
  return saved?.path === path && !saved.result ? saved.address?.name : undefined;
}

export async function linkWithExistingLark(service: URL, address: string) {
  const saved = read(service);
  if (saved?.result?.lark !== "choice") throw new LarkProblem("expired");
  const response = await post(service, LARK_LOGIN_PATH, { address, browser: randomProof() });
  const url = new URL(larkLaunchSchema.parse(response).launch);
  if (url.origin !== service.origin || url.pathname !== LARK_AUTHORIZE_PATH)
    throw new LarkProblem("failed");
  sessionStorage.setItem(key(service), JSON.stringify({ ...saved, existingLark: true }));
  return url.href;
}

export function linkLark(service: URL, url: URL) {
  const saved = read(service);
  if (saved?.result?.lark !== "choice") throw new LarkProblem("expired");
  const linkAttempt = randomProof();
  sessionStorage.setItem(key(service), JSON.stringify({ ...saved, linkAttempt }));
  url.searchParams.set("lark", "link");
  url.searchParams.set("linkAttempt", linkAttempt);
}

export async function completeLarkLink(service: URL, hash: string, bearer: string) {
  const saved = read(service);
  const params = new URLSearchParams(hash);
  const attempt = params.get("linkAttempt");
  const existingLark =
    saved?.existingLark && workspaceIdSchema.safeParse(params.get("workspace")).success;
  if (saved?.address && !attempt && !saved.linkAttempt && !existingLark) {
    clearLark(service);
    const workspace = workspaceIdSchema.safeParse(params.get("workspace"));
    if (!workspace.success) return;
    rememberLarkAddress(service, saved.address);
    return workspace.data;
  }
  if (
    !saved ||
    (!existingLark && (!attempt || saved.linkAttempt !== attempt)) ||
    saved.result?.lark !== "choice"
  ) {
    clearLark(service);
    return;
  }
  clearLark(service);
  let next: LarkResult;
  try {
    const response = await submitDecision(
      service,
      saved.browser,
      saved.result.pending,
      "link",
      bearer,
    );
    if ("mobile" in response) {
      leaveApp("sigo://lark?attempt=" + response.mobile);
      return;
    }
    if ("linked" in response) {
      if (!saved.address) return;
      rememberLarkAddress(service, saved.address);
      return response.workspace;
    }
    if ("conflict" in response) {
      saveConflict(service, saved, response);
      return;
    }
    next = { lark: "failed" };
  } catch {
    next = { lark: "expired" };
  }
  sessionStorage.setItem(
    key(service),
    JSON.stringify({
      browser: saved.browser,
      mobile: saved.mobile,
      path: saved.path,
      address: saved.address,
      result: next,
    }),
  );
}

function saveConflict(
  service: URL,
  saved: z.infer<typeof flow>,
  response: { conflict: string; pending: string },
) {
  const result = { lark: "conflict", name: response.conflict, pending: response.pending } as const;
  sessionStorage.setItem(
    key(service),
    JSON.stringify({
      browser: saved.browser,
      mobile: saved.mobile,
      path: saved.path,
      address: saved.address,
      result,
    }),
  );
  return result;
}

export async function switchLarkAccount(service: URL, pending: string) {
  const response = await decideLark(service, pending, "switch");
  if (!response || !("handoff" in response)) throw new LarkProblem("failed");
  await signOut(service);
  clearLark(service);
  const target = new URL("/", pageOrigin());
  target.searchParams.set("service", service.origin);
  target.hash = new URLSearchParams(response).toString();
  leaveApp(target.href);
}

export async function decideLark(service: URL, pending: string, action: "create" | "switch") {
  const saved = read(service);
  if (!saved) throw new LarkProblem("expired");
  const response = await submitDecision(service, saved.browser, pending, action);
  if ("conflict" in response) return saveConflict(service, saved, response);
  if ("mobile" in response) {
    clearLark(service);
    leaveApp("sigo://lark?attempt=" + response.mobile);
    return;
  }
  if ("handoff" in response) return response;
  throw new LarkProblem("failed");
}

async function submitDecision(
  service: URL,
  browser: string,
  pending: string,
  action: "create" | "switch" | "link",
  bearer?: string,
) {
  const response = await post(service, LARK_DECISION_PATH, { pending, browser, action }, bearer);
  return larkDecisionResultSchema.parse(response);
}

import { AccountApi } from "@sigo/accounts/client";
import {
  LARK_LOGIN_PATH,
  LARK_DECISION_PATH,
  LARK_AUTHORIZE_PATH,
  larkLaunchSchema,
  larkCallbackSchema,
} from "@sigo/accounts/contract";
import { readRelayOrigin } from "@sigo/relay/contract";
import {
  larkDecisionResultSchema,
  larkHandoffSchema,
  type LarkTarget,
} from "@sigo/workspaces/contract";
import { getRandomBytesAsync } from "expo-crypto";
import { z } from "zod";

import { readStoredBearer, redeemLarkHandoff } from "./account-client.ts";

const callback = "sigo://lark";
const result = z
  .object({ attempt: z.uuid() })
  .and(z.union([larkCallbackSchema, z.object({ lark: z.undefined().optional() })]));
const launch = larkLaunchSchema.extend({ name: z.string().optional() });

export class LarkProblem extends Error {}

export const larkUrlProblem =
  "Check the Workspace URL in Workspace settings > General or ask the Owner for the sign-in link.";

async function post(service: URL, path: string, body: object, bearer?: string) {
  const response = await fetch(new URL(path, service), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(bearer && { Authorization: "Bearer " + bearer }),
    },
    redirect: "error",
    body: JSON.stringify(body),
  });
  if (response.status === 404) throw new LarkProblem(larkUrlProblem);
  if (response.status === 403) throw new LarkProblem("Sign in again to add a method.");
  if (response.status === 429)
    throw new LarkProblem("Too many attempts. Wait a minute and try again.");
  if (!response.ok) throw new LarkProblem("Your sign-in expired. Continue with Lark again.");
  return response.json();
}

export async function larkAvailable(service: URL, token: string) {
  if (!readRelayOrigin(service.href)) return false;
  const data = await post(service, LARK_LOGIN_PATH, { token });
  return z.object({ available: z.boolean() }).parse(data).available;
}

async function open(service: URL, target: LarkTarget, bearer?: string) {
  if (!readRelayOrigin(service.href)) throw new Error("Check the server URL.");
  const mobile = btoa(String.fromCharCode(...(await getRandomBytesAsync(32))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  const start = launch.parse(await post(service, LARK_LOGIN_PATH, { ...target, mobile }, bearer));
  const url = new URL(start.launch);
  if (url.origin !== service.origin || url.pathname !== LARK_AUTHORIZE_PATH)
    throw new Error("Invalid sign-in link.");
  const { openAuthSessionAsync } = await import("expo-web-browser");
  const response = await openAuthSessionAsync(url.href, callback, { preferEphemeralSession: true });
  if (response.type !== "success") return;
  const back = new URL(response.url);
  const returned = result.parse(Object.fromEntries(back.searchParams));
  if (
    back.protocol !== "sigo:" ||
    back.host !== "lark" ||
    back.pathname ||
    returned.attempt !== start.attempt
  )
    throw new Error("Invalid sign-in return.");
  if (returned.lark === "cancelled") return;
  if (returned.lark === "mismatch")
    throw new LarkProblem("Use your " + returned.company + " account in Lark.");
  if (returned.lark === "failed")
    throw new LarkProblem(
      "Lark could not sign you in. Ask the Owner to check the app, then try again.",
    );
  return { returned, mobile, name: start.name };
}

export async function signInWithLark(
  service: URL,
  target: { address: string } | { token: string },
) {
  const flow = await open(service, target);
  if (!flow) return;
  if (flow.returned.lark) throw new Error("Incomplete sign-in.");
  return claim(service, flow);
}

async function claim(service: URL, flow: NonNullable<Awaited<ReturnType<typeof open>>>) {
  const { handoff, workspace } = larkHandoffSchema.parse(
    await post(service, LARK_DECISION_PATH, {
      attempt: flow.returned.attempt,
      mobile: flow.mobile,
    }),
  );
  const session = await redeemLarkHandoff(service, handoff);
  const account = await new AccountApi(service, {
    bearer: async () => session.bearer,
  }).readSession();
  if (!account) throw new Error("Sign-in expired.");
  return { ...account.user, session, workspace, workspaceName: flow.name };
}

export async function verifyWithLark(service: URL, target: LarkTarget) {
  const bearer = readStoredBearer(service);
  if (!bearer) throw new LarkProblem("Sign in again to continue.");
  const flow = await open(service, target, bearer);
  if (!flow || bearer !== readStoredBearer(service)) return false;
  const { returned, mobile } = flow;
  if (returned.lark === "verified") return true;
  const decision = async (pending: string, action: "link" | "switch") =>
    larkDecisionResultSchema.parse(
      await post(service, LARK_DECISION_PATH, { pending, mobile, action }, bearer),
    );
  const choice = returned.lark === "choice" ? await decision(returned.pending, "link") : undefined;
  if (choice && "linked" in choice) return true;
  const conflict =
    returned.lark === "conflict"
      ? returned
      : choice && "conflict" in choice
        ? { name: choice.conflict, pending: choice.pending }
        : undefined;
  if (!conflict) throw new Error("Incomplete verification.");
  const changeAccount = async () => {
    if (bearer !== readStoredBearer(service)) throw new Error("Account changed");
    const response = await decision(conflict.pending, "switch");
    if (!("mobile" in response) || response.mobile !== returned.attempt)
      throw new Error("Invalid switch");
    const next = await claim(service, flow);
    if (bearer !== readStoredBearer(service)) throw new Error("Account changed");
    return next;
  };
  return { name: conflict.name, changeAccount };
}

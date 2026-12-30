import {
  SIGN_IN_METHODS_PATH,
  signInMethodsSchema,
  methodLaunchSchema,
  type AccountProvider,
  type SignInMethodsList,
} from "@sigo/accounts/contract";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { readAccountBearerToken } from "../account/account-api.ts";
import { useBrowserAccountSession } from "../account/account-session.ts";
import { launchLark } from "../account/lark-login.ts";
import { leaveApp, pageRouteOr } from "../account/page-location.ts";
import { startCompanyLark } from "../workspaces/workspace-lark-authorization.ts";

export class MethodProblem extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

export type Method = SignInMethodsList["methods"][number];
export type Provider = AccountProvider | { target: string } | { address: string };

async function request(service: URL, method: string, body?: object, signal?: AbortSignal) {
  const token = readAccountBearerToken(service);
  if (!token) throw new MethodProblem("session_required");
  const response = await fetch(new URL(SIGN_IN_METHODS_PATH, service), {
    method,
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    redirect: "error",
    ...(signal && { signal }),
    ...(body && { body: JSON.stringify(body) }),
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    const error = z.object({ code: z.string() }).safeParse(await response.json());
    throw new MethodProblem(error.data?.code ?? "failed");
  }
  return response;
}

export function useMethods(service: URL, suggest = false) {
  const session = useBrowserAccountSession(service);
  const user = session.data?.user;
  const query = useQuery({
    queryKey: ["sign-in-methods", service.origin, user?.id],
    queryFn: async ({ signal }) => {
      const response = await request(service, "GET", undefined, signal);
      return response && signInMethodsSchema.parse(await response.json());
    },
    enabled: !!user,
    refetchInterval: suggest ? 60000 : false,
    retry: false,
    refetchOnMount: "always",
  });
  return { query, account: user?.id };
}

export async function addMethod(service: URL, provider: Provider) {
  if (typeof provider !== "string") {
    if ("address" in provider) {
      const bearer = readAccountBearerToken(service);
      if (!bearer) throw new MethodProblem("session_required");
      leaveApp(
        await launchLark(service, { address: provider.address, link: true }, pageRouteOr(), bearer),
      );
    } else {
      leaveApp(await startCompanyLark(service, provider.target, pageRouteOr(), true));
    }
    return;
  }
  const response = await request(service, "POST", { provider });
  if (!response) throw new MethodProblem("failed");
  const { launch } = methodLaunchSchema.parse(await response.json());
  const target = new URL(launch);
  if (target.origin !== service.origin) throw new MethodProblem("failed");
  leaveApp(target.href);
}

export async function removeMethod(service: URL, method: Method) {
  const response = await request(service, "DELETE", {
    id: method.id,
    impacts: method.impacts.map((item) => item.id),
  });
  if (!response || response.status !== 204) throw new MethodProblem("failed");
}

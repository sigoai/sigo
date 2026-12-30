import {
  LARK_AUTHORIZE_PATH,
  larkFailureSchema,
  larkLaunchSchema,
  larkSettingsSchema,
  larkStatusSchema,
  type LarkFailure,
} from "@sigo/accounts/contract";
import { workspaceAddressSchema } from "@sigo/workspaces/contract";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { useAccountTransport, type AccountTransport } from "../account/account-transport.ts";

function endpoint(transport: AccountTransport, id: string, attempt?: string) {
  const url = new URL("/v1/workspaces/" + encodeURIComponent(id) + "/lark", transport.origin);
  if (attempt) url.searchParams.set("attempt", attempt);
  return url;
}

export function useWorkspaceLark(id: string, owner: boolean) {
  const transport = useAccountTransport();
  const query = useQuery({
    queryKey: ["service", transport?.origin, "workspaces", id, "lark"],
    enabled: owner && !!transport,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!transport) return null;
      const response = await transport.fetch(new Request(endpoint(transport, id), { signal }));
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("Lark settings unavailable");
      return larkSettingsSchema
        .extend({ address: workspaceAddressSchema.optional() })
        .parse(await response.json());
    },
  });
  return { transport, query };
}

export function useLarkStatus(transport: AccountTransport, id: string, attempt: string) {
  return useQuery({
    queryKey: ["service", transport.origin, "workspaces", id, "lark", attempt],
    queryFn: async ({ signal }) => {
      const response = await transport.fetch(
        new Request(endpoint(transport, id, attempt), { signal }),
      );
      return larkStatusSchema.parse(await response.json());
    },
    retry: false,
    gcTime: 0,
    refetchInterval: ({ state }) => (state.data?.status === "waiting" ? 2000 : false),
  });
}

export async function writeLark(
  transport: AccountTransport,
  id: string,
  method: "POST" | "PATCH" | "PUT",
  body: object,
) {
  try {
    const response = await transport.fetch(
      new Request(endpoint(transport, id), {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    const data: unknown = await response.json();
    if (!response.ok) return z.object({ error: larkFailureSchema }).parse(data).error;
    if (method === "POST") {
      const started = larkLaunchSchema.parse(data);
      const url = new URL(started.launch);
      if (url.origin !== transport.origin || url.pathname !== LARK_AUTHORIZE_PATH) return "failed";
      return started;
    }
    return z.object({ saved: z.literal(true) }).parse(data);
  } catch {
    return "offline";
  }
}

export async function cancelLark(transport: AccountTransport, id: string, attempt: string) {
  const response = await transport.fetch(
    new Request(endpoint(transport, id, attempt), { method: "DELETE" }),
  );
  if (!response.ok) throw new Error("Lark cancellation failed");
}

export const larkMessages: Record<LarkFailure | "offline", string> = {
  wrong_company:
    "This app belongs to another company. Use an app from the same company and try again.",
  bad_id: "Lark could not find this app. Check the App ID in Lark.",
  bad_secret: "Lark rejected this App Secret. Copy the current one from Lark and try again.",
  callback: "Lark needs the redirect URL. Add it in Lark, wait a minute and try again.",
  disabled: "The app is off. Ask an administrator to enable it in Lark, then try again.",
  unpublished: "Your colleagues cannot use this app yet. Publish it in Lark, then try again.",
  cancelled: "Sign-in was cancelled. Open the browser again to confirm your company.",
  expired: "The sign-in link expired. Start again to get a new one.",
  failed: "Lark could not sign you in. Check that the app is enabled and try again.",
  offline: "Check your connection and try again.",
  sign_in_again: "Sign in to Sigo again, then restart Lark setup.",
  identity_taken:
    "This Lark identity belongs to another Account. Sign in with a different Lark account.",
};

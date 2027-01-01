import {
  LARK_AUTHORIZE_PATH,
  larkFailureSchema,
  larkLaunchSchema,
  larkStatusSchema,
  type LarkFailure,
} from "@sigo/accounts/contract";
import {
  createWorkspacesApi,
  workspaceErrorCode,
  type WorkspacesClient,
} from "@sigo/workspaces/headless";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { useAccountTransport, type AccountTransport } from "../account/account-transport.ts";

export function useWorkspaceLark(id: string, owner: boolean) {
  const transport = useAccountTransport();
  const api = transport && createWorkspacesApi(transport);
  const query = useQuery({
    ...api?.utils.lark.read.queryOptions({ input: { id } }),
    queryKey: ["service", transport?.origin, "workspaces", id, "lark"],
    enabled: owner && !!api,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!api) return null;
      const result = await api.client.lark.read({ id }, { signal }).catch((error: unknown) => {
        if (workspaceErrorCode(error) !== "NOT_FOUND") throw error;
        return null;
      });
      return result && "callback" in result ? result : null;
    },
  });
  return { transport, query };
}

export function useLarkStatus(transport: AccountTransport, id: string, attempt: string) {
  const api = createWorkspacesApi(transport);
  return useQuery({
    ...api.utils.lark.read.queryOptions({ input: { id, attempt } }),
    select: (data) => larkStatusSchema.parse(data),
    retry: false,
    gcTime: 0,
    refetchInterval: ({ state }) =>
      state.data && "status" in state.data && state.data.status === "waiting" ? 2000 : false,
  });
}

export async function writeLark(
  transport: AccountTransport,
  operation: (
    api: WorkspacesClient["lark"],
  ) => Promise<{ saved: true; autoJoin?: boolean | undefined } | z.infer<typeof larkLaunchSchema>>,
) {
  try {
    const result = await operation(createWorkspacesApi(transport).client.lark);
    if ("launch" in result) {
      const url = new URL(result.launch);
      if (url.origin !== transport.origin || url.pathname !== LARK_AUTHORIZE_PATH) return "failed";
    }
    return result;
  } catch (error) {
    if (workspaceErrorCode(error) && error instanceof Error && "data" in error) {
      return larkFailureSchema.safeParse(error.data).data ?? "failed";
    }
    return "offline";
  }
}

export async function cancelLark(transport: AccountTransport, id: string, attempt: string) {
  await createWorkspacesApi(transport).client.lark.cancel({ id, attempt });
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

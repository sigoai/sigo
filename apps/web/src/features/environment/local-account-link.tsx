import { formatUserCode } from "@sigo/accounts/contract";
import { useRefreshAccountEnvironments } from "@sigo/accounts/headless";
import {
  ACCOUNT_LINK_PATH,
  ACCOUNT_LINK_STATUS_PATH,
  accountLinkStatusSchema,
  type AccountLinkStatus,
} from "@sigo/environment/contract";
import { queryKeys } from "@sigo/state/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Alert, AlertDescription, Button, Skeleton } from "../../ui/index.ts";
import { decideDevice, readDeviceReview } from "../account/account-api.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { environmentKey, type EnvironmentClient } from "./environment-api.ts";

// "This computer" section on the Local workbench page (SIGO-163): links this computer to the signed-in Account.
// Host daemon uses the same device-code flow as `sigo login`. If the page is signed in to the same Service, the user
// code can be approved directly here, or confirmed on another device via the confirmation URL. No dedicated design
// board; follows the DeviceConfirm user-code styling and the Web "Account & devices" layout.

/** Poll interval while waiting for confirmation. */
const STATUS_POLL_MS = 1_500;

const failures: Record<string, string> = {
  denied: "Device code was denied. This computer was not linked to an account.",
  expired: "Device code expired. Please start again.",
  quota_reached:
    "Your account has reached its computer limit. Remove a computer in My computers and try again.",
  environment_taken:
    "This computer is linked to another account. Remove it from that account's My computers, then try again.",
  failed: "Could not reach the account service. Check your network and try again.",
};

type Login = NonNullable<AccountLinkStatus["login"]>;

/** `environment_taken` names the locally linked account when known, or points at a stale record on this account (decision 0103). */
function failureText(login: Login, linked: AccountLinkStatus["linked"]) {
  if (login.state !== "environment_taken") return failures[login.state];
  if (login.reason === "key_changed")
    return "Your account still has an old record of this computer. Remove it from My computers, then try again.";
  const name = linked?.service === login.service ? linked.accountName : undefined;
  return name
    ? `This computer is linked to ${name}. Sign in as ${name}, or remove it from that account's My computers, then try again.`
    : failures.environment_taken;
}

function accountLinkKey(client: EnvironmentClient, service: URL) {
  return queryKeys.environment(environmentKey(client.target), "account-link", service.origin);
}

function useAccountLink(service: URL) {
  const { client } = useWorkbench();
  const refreshComputers = useRefreshAccountEnvironments(service.origin);
  return useQuery({
    queryKey: accountLinkKey(client, service),
    queryFn: async ({ signal }): Promise<AccountLinkStatus> => {
      const status = accountLinkStatusSchema.parse(
        await client.api.post(ACCOUNT_LINK_STATUS_PATH, { json: {}, signal }).json(),
      );
      // Just linked: refetch the "My computers" list (other computers in the sidebar).
      if (status.login?.state === "linked") void refreshComputers();
      return status;
    },
    retry: false,
    refetchInterval: ({ state }) =>
      state.data?.login?.state === "pending" ? STATUS_POLL_MS : false,
  });
}

/** Linked to this Service: show a status note; also report accurately if linked to another Service. */
function Linked({ linked, service }: { linked: { service: string }; service: URL }) {
  return (
    <p className="m-0 text-body-sm text-fg-muted">
      {linked.service === service.origin
        ? "This computer is linked to this account. Other devices on your account can see it in My computers."
        : `This computer is linked to ${linked.service}.`}
    </p>
  );
}

export function LocalAccountLink({ service }: { service: URL }) {
  const { client } = useWorkbench();
  const queryClient = useQueryClient();
  const status = useAccountLink(service);
  const begin = useMutation({
    mutationFn: async () =>
      accountLinkStatusSchema.parse(
        await client.api.post(ACCOUNT_LINK_PATH, { json: { service: service.origin } }).json(),
      ),
    onSuccess: (next) => queryClient.setQueryData(accountLinkKey(client, service), next),
  });
  // Signed in to the same Service on this page: read user code to claim it for this Account, then approve. Do not auto-retry on unknown outcome.
  const approve = useMutation({
    mutationFn: async (userCode: string) => {
      const review = await readDeviceReview(service, userCode);
      if (review?.status !== "pending") throw new Error("Device code is no longer pending.");
      await decideDevice(service, userCode, "approve");
    },
    onSuccess: () => status.refetch(),
  });
  const login = status.data?.login;
  if (status.isPending) return <Skeleton className="h-10 w-full" />;
  if (status.isError)
    return (
      <Alert variant="destructive">
        <AlertDescription>
          Could not read this computer's account status. Check that this computer's service is
          running, then refresh.
        </AlertDescription>
      </Alert>
    );
  const linked = status.data.linked;
  if (login?.state === "pending" && login.userCode)
    return (
      <div className="flex flex-col gap-3">
        <p className="m-0 text-body-sm">
          Confirm the device code on this page to link this computer to your current account.
        </p>
        <p
          aria-label="Device code"
          className="m-0 rounded-card border border-line py-3 text-center font-mono text-title-lg font-medium tracking-[0.12em]"
        >
          {formatUserCode(login.userCode)}
        </p>
        {approve.isError && (
          <Alert variant="destructive">
            <AlertDescription>
              Could not confirm. The device code may have expired—please start again.
            </AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="primary"
            loading={approve.isPending}
            onClick={() => approve.mutate(login.userCode ?? "")}
          >
            Confirm link to account
          </Button>
          {login.verificationUri && (
            <a
              href={login.verificationUri}
              target="_blank"
              rel="noreferrer"
              className="text-body-sm"
            >
              Confirm on another device
            </a>
          )}
        </div>
      </div>
    );
  const failure = login && login.state !== "linked" ? failureText(login, linked) : undefined;
  return (
    <div className="flex flex-col items-start gap-2">
      {linked ? (
        <Linked linked={linked} service={service} />
      ) : (
        <p className="m-0 text-body-sm text-fg-muted">
          This computer is not linked to an account yet. Once linked, phones and browsers on your
          account can open it through the Relay.
        </p>
      )}
      {failure && (
        <Alert variant="destructive">
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      )}
      {begin.isError && (
        <Alert variant="destructive">
          <AlertDescription>Could not start linking. Please try again.</AlertDescription>
        </Alert>
      )}
      {linked?.service !== service.origin && (
        <Button
          type="button"
          variant="secondary"
          loading={begin.isPending}
          onClick={() => begin.mutate()}
        >
          Link this computer to account
        </Button>
      )}
    </div>
  );
}

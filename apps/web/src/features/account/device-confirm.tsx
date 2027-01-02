import { formatUserCode } from "@sigo/accounts/contract";
import { useDeviceReviewDecision, useRefreshAccountEnvironments } from "@sigo/accounts/headless";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";

import { Alert, AlertDescription, Button } from "../../ui/index.ts";
import { decideDevice } from "./account-api.ts";
import { AccountHeader } from "./account-chrome.tsx";
import {
  accountEnvironmentsQuery,
  accountSessionQuery,
  deviceReviewQuery,
} from "./account-session.ts";
import { MissingService } from "./account-states.tsx";
import { selectedService } from "./service-choice.ts";

// Confirmation page for `sigo computer link --device-code` (route `/device?user_code=`): user verifies the code shown in the terminal and approves or denies.
// Shares the narrow column layout from WebPair and the account header.

function Finished({ service, title, children }: { service: URL; title: string; children: string }) {
  // The CLI can finish linking after approval, while the quota check still holds the old list.
  const refresh = useRefreshAccountEnvironments(service.origin);
  return (
    <div className="flex flex-col gap-4 text-center">
      <h1 className="m-0 text-headline font-semibold">{title}</h1>
      <p className="m-0 text-body-lg">{children}</p>
      <Link
        className="text-body"
        to="/"
        search={{ settings: "devices" }}
        onClick={() => void refresh()}
      >
        Open Devices
      </Link>
    </div>
  );
}

/** Warn ahead of confirmation when the account computer quota is already full. */
function QuotaNotice({ service }: { service: URL }) {
  const environments = useQuery(accountEnvironmentsQuery(service));
  if (!environments.data) return null;
  const { quota, environments: list } = environments.data;
  if (list.length < quota) return null;
  return (
    <Alert className="text-status-attention">
      <AlertDescription>
        Computer limit reached ({list.length} / {quota}). After confirming, a new computer cannot be
        linked; computers already on your account can still sign in again.
      </AlertDescription>
    </Alert>
  );
}

function Confirmation({
  service,
  userCode,
  accountName,
}: {
  service: URL;
  userCode: string;
  accountName: string;
}) {
  const review = useSuspenseQuery(deviceReviewQuery(service, userCode));
  const decision = useDeviceReviewDecision(service.origin, userCode, (choice) =>
    decideDevice(service, userCode, choice),
  );

  if (decision.isSuccess)
    return decision.variables === "approve" ? (
      <Finished service={service} title="Confirmed">
        Return to your terminal. sigo computer link --device-code will finish automatically.
      </Finished>
    ) : (
      <Finished service={service} title="Denied">
        This computer will not be linked to your account.
      </Finished>
    );
  if (review.data?.status !== "pending")
    return (
      <Finished
        service={service}
        title={review.data ? "Device code already used" : "Device code expired"}
      >
        {review.data
          ? "This device code has already been confirmed or denied."
          : "This device code has expired or is invalid. Run sigo computer link --device-code again on your computer."}
      </Finished>
    );
  return (
    <div className="flex flex-col gap-7">
      <div className="flex flex-col gap-2 text-center">
        <h1 className="m-0 text-headline font-semibold">Confirm sign-in for this computer</h1>
        <p className="m-0 text-body-lg">
          The computer running sigo computer link --device-code will be linked to {accountName}'s
          account. First confirm the device code shown in the terminal:
        </p>
      </div>
      <p
        aria-label="Device code"
        className="m-0 rounded-card border border-line py-4 text-center font-mono text-display-sm font-medium tracking-[0.12em]"
      >
        {formatUserCode(userCode)}
      </p>
      <QuotaNotice service={service} />
      {decision.isError && (
        <Alert variant="destructive">
          <AlertDescription>
            Could not submit your response. The device code may have expired—refresh and try again.
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col gap-2">
        <Button
          type="button"
          variant="primary"
          size="large"
          loading={decision.isPending && decision.variables === "approve"}
          disabled={decision.isPending}
          onClick={() => decision.mutate("approve")}
        >
          Confirm sign-in
        </Button>
        <Button
          type="button"
          variant="outline"
          size="large"
          loading={decision.isPending && decision.variables === "deny"}
          disabled={decision.isPending}
          onClick={() => decision.mutate("deny")}
        >
          Not me, deny
        </Button>
      </div>
      <p className="m-0 text-label leading-4.5 text-fg-muted">
        If the code doesn't match your terminal, or you didn't just run this command, choose deny.
      </p>
    </div>
  );
}

function DeviceConfirmPage({
  service,
  userCode,
  accountName,
  accountImage,
}: {
  service: URL;
  /** Undefined when the URL omits or has a malformed device code. */
  userCode: string | undefined;
  accountName: string;
  accountImage?: string | null | undefined;
}) {
  return (
    <>
      <AccountHeader service={service} name={accountName} image={accountImage} />
      <main data-layout="sign-in" className="flex w-full flex-col">
        {userCode ? (
          <Confirmation service={service} userCode={userCode} accountName={accountName} />
        ) : (
          <Finished service={service} title="Device code expired">
            This device code has expired or is invalid. Run sigo computer link --device-code again
            on your computer.
          </Finished>
        )}
      </main>
    </>
  );
}

const route = getRouteApi("/device");

/** Page for `/device`: auth guard already ensured sign-in, and the route search validates the device code. */
export function DeviceRoutePage() {
  const search = route.useSearch();
  const service = selectedService(search);
  const userCode = search.user_code;
  if (!service) return <MissingService />;
  return <SignedInDevicePage service={service} userCode={userCode} />;
}

function SignedInDevicePage({ service, userCode }: { service: URL; userCode: string | undefined }) {
  const session = useSuspenseQuery(accountSessionQuery(service)).data;
  // Session is cleared for a brief moment right after sign-out before navigating to the sign-in page.
  if (!session) return null;
  return (
    <DeviceConfirmPage
      service={service}
      userCode={userCode}
      accountName={session.user.name}
      accountImage={session.user.image}
    />
  );
}

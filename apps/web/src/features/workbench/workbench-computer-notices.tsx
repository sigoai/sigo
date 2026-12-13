import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import { Link } from "@tanstack/react-router";

import {
  Alert,
  AlertDescription,
  Button,
  buttonVariants,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  Skeleton,
} from "../../ui/index.ts";
import { ApprovalRequests, WaitingForApproval } from "../devices/approval-views.tsx";
import { NewDeviceNotices } from "../devices/device-views.tsx";
import { browserDeviceLabel } from "../environment/device-label.ts";
import { devInstance } from "../environment/dev-instance.ts";
import type { useEnvironmentActions, useEnvironmentQuery } from "../environment/use-environment.ts";
import type { useDeviceActions, useNewDevices } from "../devices/use-devices.ts";
import type { useWorkbench } from "./workbench-context.ts";
import { REFUSALS } from "./workbench-frame-route.ts";

// Connection and authorization notices for one computer's main area: pending, unreachable, approval,
// remote refusal, local credential, pending devices, and new-device notices.

export function ComputerNotices({
  environment,
  local,
  localCore,
  result,
  update,
  errorText,
  isTrusted,
  newDevices,
  desktop,
  client,
  logout,
  authorize,
  approve,
  deny,
  confirm,
  revoke,
}: {
  environment: ReturnType<typeof useEnvironmentQuery>;
  local: boolean;
  localCore: boolean;
  result: ReturnType<typeof useEnvironmentQuery>["data"];
  update: EnvironmentUpdateRequired | undefined;
  errorText: string;
  isTrusted: boolean;
  newDevices: ReturnType<typeof useNewDevices>;
  desktop: boolean;
  client: ReturnType<typeof useWorkbench>["client"];
  logout: ReturnType<typeof useEnvironmentActions>["logout"];
  authorize: ReturnType<typeof useEnvironmentActions>["authorize"];
  approve: ReturnType<typeof useDeviceActions>["approve"];
  deny: ReturnType<typeof useDeviceActions>["deny"];
  confirm: ReturnType<typeof useDeviceActions>["confirm"];
  revoke: ReturnType<typeof useDeviceActions>["revoke"];
}) {
  return (
    <>
      {environment.isPending && (
        <div role="status" className="flex items-center gap-3">
          <Skeleton className="h-4 w-48" />
          <span className="sr-only">
            {local ? "Looking for local core…" : "Verifying this browser…"}
          </span>
        </div>
      )}
      {errorText && (
        <Alert variant="destructive">
          <AlertDescription>{errorText}</AlertDescription>
        </Alert>
      )}
      {!update && !localCore && environment.isError && !result && (
        <Card asChild>
          <section aria-labelledby="unavailable-heading">
            <CardHeader>
              <CardTitle>
                <h1 id="unavailable-heading">Could not reach this computer</h1>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <Alert variant="destructive">
                <AlertDescription>
                  Make sure this computer is online, then try again.
                </AlertDescription>
              </Alert>
              <Button
                type="button"
                variant="primary"
                disabled={environment.isFetching}
                onClick={() => void environment.refetch()}
              >
                Retry
              </Button>
            </CardContent>
          </section>
        </Card>
      )}
      {result?.kind === "approval" && (
        <WaitingForApproval
          environmentName={result.environmentName}
          deviceName={(client.connection?.label() ?? browserDeviceLabel()).name}
          waiting={result.waiting}
          now={environment.dataUpdatedAt}
          cancelling={logout.isPending}
          onCancel={() => logout.mutate()}
        />
      )}
      {isTrusted && newDevices.data && (
        <ApprovalRequests
          requests={newDevices.data.approvals}
          now={newDevices.dataUpdatedAt}
          pending={approve.isPending || deny.isPending}
          failed={approve.isError || deny.isError}
          onApprove={(deviceId) => approve.mutate(deviceId)}
          onDeny={(deviceId) => deny.mutate(deviceId)}
        />
      )}
      {isTrusted && newDevices.data && (
        <NewDeviceNotices
          devices={newDevices.data.devices}
          pending={confirm.isPending || revoke.isPending}
          failed={confirm.isError || revoke.isError}
          onConfirm={(deviceId) => confirm.mutate(deviceId)}
          onRevoke={(deviceId) => revoke.mutate(deviceId)}
        />
      )}
      {!desktop && (result?.kind === "disconnected" || result?.kind === "refused") && (
        <Card asChild>
          <section aria-labelledby="remote-heading">
            <CardHeader>
              <CardTitle>
                <h1 id="remote-heading">
                  {result.kind === "disconnected"
                    ? "Signed out of this computer"
                    : result.reason === "approval_denied"
                      ? "Access denied"
                      : "Could not open this computer"}
                </h1>
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col items-start gap-3">
              {result.kind === "refused" && (
                <Alert variant="destructive">
                  <AlertDescription>{REFUSALS[result.reason]}</AlertDescription>
                </Alert>
              )}
              <Button
                type="button"
                variant="primary"
                disabled={authorize.isPending}
                onClick={() => authorize.mutate()}
              >
                Reconnect
              </Button>
              {/* Browser has no sidebar here: offer a link back to My computers. */}
              <Link
                to="/"
                className={cn(buttonVariants({ variant: "secondary" }), "text-fg! no-underline")}
              >
                Back to My computers
              </Link>
            </CardContent>
          </section>
        </Card>
      )}
      {result?.kind === "local_unauthorized" && (
        <Card asChild>
          <section aria-labelledby="local-owner-heading">
            <CardHeader>
              <CardTitle>
                <h1 id="local-owner-heading">Reopen local workbench</h1>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <Alert>
                <AlertDescription>
                  This page&apos;s local credential is no longer valid. Run{" "}
                  {devInstance ? "pnpm dev:open" : "sigo open"} on this computer to open a fresh
                  URL.
                </AlertDescription>
              </Alert>
            </CardContent>
          </section>
        </Card>
      )}
    </>
  );
}

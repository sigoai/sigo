import { normalizeUserCode } from "@sigo/accounts/contract";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import {
  accountEnvironmentsQuery,
  deviceReviewQuery,
  requireAccount,
  withAccountSession,
} from "../features/account/account-session.ts";
import { AccountLoadError } from "../features/account/account-states.tsx";
import { DeviceRoutePage } from "../features/account/device-confirm.tsx";
import { selectedService } from "../features/account/service-choice.ts";
import { enforceShell } from "../features/environment/shell-guard.ts";

// Device code confirmation page for `sigo login`: Service issues `verification_uri_complete` as `/device?service=...&user_code=...`.
// Missing or malformed codes resolve to undefined so the page explains the code is invalid. All-digit codes are parsed as numbers by search, so coerce back to string first.
const deviceSearchSchema = z.object({
  user_code: z
    .preprocess(
      (value) =>
        typeof value === "string" || typeof value === "number"
          ? normalizeUserCode(String(value))
          : undefined,
      z.string().optional(),
    )
    .catch(undefined),
});

export const Route = createFileRoute("/device")({
  validateSearch: deviceSearchSchema,
  beforeLoad: async ({ context, location, search }) => {
    enforceShell(context);
    const service = selectedService(search, context.desktopHost);
    await requireAccount({
      queryClient: context.queryClient,
      service,
      location,
      desktopHost: context.desktopHost,
    });
  },
  loaderDeps: ({ search }) => ({ service: search.service, userCode: search.user_code }),
  loader: async ({ context: { queryClient }, deps, location, preload }) => {
    const service = selectedService(deps);
    // Reading the short code claims it for the current Account: only fetch when genuinely opening the confirmation page, never on preload (hover/prefetch).
    if (preload || !service || !deps.userCode) return;
    const userCode = deps.userCode;
    // If quota hints fail to load, omit them without blocking confirmation.
    void queryClient.prefetchQuery(accountEnvironmentsQuery(service));
    await withAccountSession({ queryClient, service, location }, () =>
      queryClient.ensureQueryData(deviceReviewQuery(service, userCode)),
    );
  },
  errorComponent: AccountLoadError,
  component: DeviceRoutePage,
});

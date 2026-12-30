import {
  DESKTOP_SIGN_IN_CHALLENGE_PARAM,
  DESKTOP_SIGN_IN_STATE_PARAM,
} from "@sigo/accounts/contract";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import {
  accountSessionQuery,
  returnPathFor,
  returnPathSchema,
} from "../features/account/account-session.ts";
import { AccountLoadError } from "../features/account/account-states.tsx";
import { larkAddressFlow } from "../features/account/lark-login.ts";
import { selectedService } from "../features/account/service-choice.ts";
import { LoginPage } from "../features/account/sign-in-page.tsx";
import { enforceShell } from "../features/environment/shell-guard.ts";

// Sign-in: `redirect` holds the original path supplied by the guard so sign-in returns there (or navigates immediately if already signed in).
const loginSearchSchema = z.object({
  redirect: returnPathSchema.optional().catch(undefined),
  [DESKTOP_SIGN_IN_STATE_PARAM]: z.unknown().optional(),
  [DESKTOP_SIGN_IN_CHALLENGE_PARAM]: z.unknown().optional(),
});

export const Route = createFileRoute("/login")({
  validateSearch: loginSearchSchema,
  beforeLoad: async ({ context, search }) => {
    if (search.desktop_state !== undefined || search.code_challenge !== undefined) {
      enforceShell(context);
      return;
    }
    enforceShell(context, { requestSignIn: true });
    const service = selectedService(search, context.desktopHost);
    if (!service || larkAddressFlow(service)) return;
    if (
      await context.queryClient.ensureQueryData(accountSessionQuery(service, context.desktopHost))
    ) {
      const back = returnPathFor(service, search.redirect);
      throw back
        ? redirect({ href: back, replace: true })
        : redirect({ to: "/", search: {}, replace: true });
    }
  },
  errorComponent: AccountLoadError,
  component: LoginPage,
});

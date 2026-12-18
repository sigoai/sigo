import {
  DESKTOP_SIGN_IN_CHALLENGE_PARAM,
  DESKTOP_SIGN_IN_COMPUTER_PARAM,
  DESKTOP_SIGN_IN_STATE_PARAM,
  desktopComputerNameSchema,
  desktopSignInParamSchema,
} from "@sigo/accounts/contract";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import {
  accountSessionQuery,
  returnPathFor,
  returnPathSchema,
} from "../features/account/account-session.ts";
import { AccountLoadError } from "../features/account/account-states.tsx";
import { selectedService } from "../features/account/service-choice.ts";
import { LoginPage } from "../features/account/sign-in-page.tsx";
import { enforceShell } from "../features/environment/shell-guard.ts";

// Sign-in: `redirect` holds the original path supplied by the guard so sign-in returns there (or navigates immediately if already signed in).
// When opened from Desktop (`desktop_state` + `code_challenge`, decisions 0080/0104), stay on `/login` even if the browser has a Web session so the user can confirm Continue as or choose a provider for Desktop.
const loginSearchSchema = z.object({
  redirect: returnPathSchema.optional().catch(undefined),
  [DESKTOP_SIGN_IN_STATE_PARAM]: desktopSignInParamSchema.optional().catch(undefined),
  [DESKTOP_SIGN_IN_CHALLENGE_PARAM]: desktopSignInParamSchema.optional().catch(undefined),
  [DESKTOP_SIGN_IN_COMPUTER_PARAM]: desktopComputerNameSchema.optional().catch(undefined),
});

export const Route = createFileRoute("/login")({
  validateSearch: loginSearchSchema,
  beforeLoad: async ({ context, search }) => {
    enforceShell(context, { requestSignIn: true });
    if (search.desktop_state && search.code_challenge) return;
    const service = selectedService(search, context.desktopHost);
    if (!service) return;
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

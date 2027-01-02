import { createFileRoute } from "@tanstack/react-router";

import { AccountLoadError } from "../features/account/account-states.tsx";
import { LarkLinkPage, openLarkLink } from "../features/account/lark-link-page.tsx";
import { enforceShell } from "../features/environment/shell-guard.ts";

// A Workspace's sign-in link (board WebLarkLogin, ADR-0128). Browser only.
export const Route = createFileRoute("/lark/$address")({
  beforeLoad: ({ context }) => enforceShell(context, { requestSignIn: true }),
  loader: (opened) => openLarkLink(opened),
  errorComponent: AccountLoadError,
  component: LarkLinkPage,
});

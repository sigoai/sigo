import { isRelayId } from "@sigo/relay/contract";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { requireAccount } from "../features/account/account-session.ts";
import { selectedService } from "../features/account/service-choice.ts";
import { ComputerWorkbench } from "../features/workbench/computer-workbench.tsx";
import { workbenchSearchSchema } from "../features/workbench/workbench-links.ts";

// Workbench for a Computer: local opens via desktop protocol or same-origin `/api`, others via Web Relay client; local also uses its real Environment id (ADR-0011).
// Invalid Environment ids redirect back to My computers (or local when connected to a local Environment); when opened via Relay or opening Account & Devices in a browser, unauthenticated users are sent to sign-in with the return URL.
// Terminal streams, Relay tunnels, and Inbox streams are long-lived connections that stay in the page and headless hooks rather than the loader.
export const Route = createFileRoute("/computers/$environmentId")({
  validateSearch: workbenchSearchSchema,
  beforeLoad: async ({ context, location, params, search }) => {
    if (!isRelayId(params.environmentId)) throw redirect({ to: "/", search: {}, replace: true });
    // Browser Account & Devices requires sign-in first (including local browser viewing the local Computer): redirect to sign-in if unauthenticated, then return to this section.
    if (!context.host && search.settings === "account")
      await requireAccount({
        queryClient: context.queryClient,
        service: selectedService(search),
        location,
      });
    if (context.local) {
      // Missing local Environment id from preload is an assembly error; let the route error state handle it.
      if (!context.local.environmentId) throw new Error("Missing local environment id.");
      // Desktop stores the Account session in the main process (Relay credentials for other Computers are proxied via IPC); local browser viewing local does not need an Account.
      if (context.host || params.environmentId === context.local.environmentId) return;
    }
    const service = selectedService(search);
    await requireAccount({ queryClient: context.queryClient, service, location });
  },
  component: ComputerWorkbench,
});

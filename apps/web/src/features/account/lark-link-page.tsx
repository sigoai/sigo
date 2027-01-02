import { buildPageAddress } from "@sigo/commands";
import { workspaceAddressValueSchema } from "@sigo/workspaces/contract";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import {
  getRouteApi,
  redirect,
  useLocation,
  useNavigate,
  type ParsedLocation,
} from "@tanstack/react-router";
import { useState } from "react";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { WorkspaceLarkLogin } from "../workspaces/workspace-lark-login.tsx";
import { accountSessionQuery, saveReturnPath, signedOutState } from "./account-session.ts";
import { MissingService } from "./account-states.tsx";
import { rememberLarkAddress } from "./lark-address.ts";
import {
  askedToLinkLark,
  clearLark,
  findLark,
  larkAddressFlow,
  unfinishedLark,
} from "./lark-login.ts";
import { leaveApp } from "./page-location.ts";
import { officialService, selectedService, serviceHome } from "./service-choice.ts";
import { serviceMetadataQuery } from "./service-metadata.ts";
import { useSignOut } from "./sign-out.ts";

const route = getRouteApi("/lark/$address");

interface Opened {
  context: { queryClient: QueryClient; desktopHost?: DesktopHost | undefined };
  location: ParsedLocation;
  params: { address: string };
}

/** Sends a signed-in Member to the Workspace. Everyone else gets the page, with who they are. */
export async function openLarkLink({ context, location, params }: Opened) {
  const service = selectedService(location.search, context.desktopHost);
  const session =
    service &&
    (await context.queryClient.ensureQueryData(accountSessionQuery(service, context.desktopHost)));
  if (!service || !session) return { account: undefined, name: undefined };
  const account = session.user.name;
  const address = workspaceAddressValueSchema.safeParse(params.address).data;
  const found = address ? await findLark(service, address) : undefined;
  if (!address || !found?.available) return { account, name: undefined };
  const flow = larkAddressFlow(service, location.pathname + location.searchStr);
  const verified = flow?.result.lark === "verified";
  // Someone Lark just verified goes on too. The Workspace itself asks for access when it has to.
  if (found.workspace && (found.workspace.member || verified)) {
    if (verified) {
      clearLark(service);
      rememberLarkAddress(service, { address, name: found.name });
    }
    throw redirect({
      href: buildPageAddress(
        { kind: "tasks", address, service: service.origin },
        officialService?.origin,
      ),
      replace: true,
    });
  }
  return { account, name: found.name };
}

/** Page for `/lark/<address>`: a Workspace's own sign-in link, which goes to Lark without a question. */
export function LarkLinkPage() {
  const service = selectedService(route.useSearch());
  const { address } = route.useParams();
  const { account } = route.useLoaderData();
  const [cancelled, setCancelled] = useState(0);
  // Another link, a change of account or a cancelled question starts over.
  return service ? (
    <LarkLink
      key={`${address} ${account} ${cancelled}`}
      service={service}
      address={address}
      onCancel={() => setCancelled(cancelled + 1)}
    />
  ) : (
    <MissingService />
  );
}

interface LinkProps {
  service: URL;
  address: string;
  onCancel: () => void;
}

function LarkLink({ service, address, onCancel }: LinkProps) {
  const { account, name } = route.useLoaderData();
  const navigate = useNavigate();
  const path = useLocation({ select: (location) => location.pathname + location.searchStr });
  const wentToLark = useLocation({ select: (location) => location.state.wentToLark });
  const [flow] = useState(() => larkAddressFlow(service, path));
  const [unfinished] = useState(() => unfinishedLark(service, path));
  const [next] = useState<"start" | "link" | undefined>(() => {
    if (account) return askedToLinkLark(service, path) ? "link" : undefined;
    return flow || wentToLark ? undefined : "start";
  });
  const [unavailable, setUnavailable] = useState(!!account && !name);
  const metadata = useQuery(serviceMetadataQuery(service));
  const providers = metadata.data?.ok ? metadata.data.metadata.providers : [];
  const search = { service: service.origin };
  // Replaces this page: going back to it would open Lark again.
  const toSignIn = () => void navigate({ to: "/login", search, replace: true });
  const leave = useSignOut(service, (unreached) =>
    navigate({
      to: "/login",
      search: { ...search, redirect: path },
      state: signedOutState(unreached),
      replace: true,
    }),
  );
  if (unavailable)
    return (
      <WorkspaceLarkLogin
        key="unknown"
        service={service}
        path={path}
        providers={providers}
        result={undefined}
        unknownLink={address}
        onBack={toSignIn}
      />
    );
  return (
    <WorkspaceLarkLogin
      service={service}
      path={path}
      providers={providers}
      result={flow?.result}
      link={{
        address,
        name: name ?? flow?.name ?? unfinished,
        account,
        next,
        onLeave: async () => {
          // Kept with this entry of the tab's history, so a new visit to the link opens Lark again.
          if (!account)
            await navigate({
              to: ".",
              search: (previous) => previous,
              state: (previous) => ({ ...previous, wentToLark: true }),
              replace: true,
            });
        },
        onUnavailable: () => setUnavailable(true),
        onUseAnotherAccount: () => leave.mutate(),
        onLinked: (workspace) => {
          clearLark(service);
          saveReturnPath(service, undefined);
          const linked = workspaceAddressValueSchema.safeParse(address).data;
          if (linked && name) rememberLarkAddress(service, { address: linked, name });
          // A full load, so that every list asks again as a person who may now enter.
          leaveApp(
            workspace && linked
              ? buildPageAddress(
                  { kind: "tasks", address: linked, service: service.origin },
                  officialService?.origin,
                )
              : serviceHome(service),
          );
        },
      }}
      onBack={account ? onCancel : toSignIn}
    />
  );
}

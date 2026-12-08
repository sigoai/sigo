import { deviceLabelSchema, type DeviceLabel } from "@sigo/access/contract";
import {
  AccountSessionExpired,
  GrantRefused,
  ServiceDiscoveryUnavailable,
} from "@sigo/accounts/client";
import { readRelayOrigin } from "@sigo/relay/contract";
import { z } from "zod";

import type { RelayAccount } from "../environment/remote-connection.ts";
import { desktopEnvironmentsSchema, type DesktopWorkbench } from "./desktop-workbench.ts";

// Desktop renderer opens other computers on the Account through Web's Relay client (SIGO-167, ADR-0014):
// the device key lives in this partition's IndexedDB and the renderer opens the Relay tunnel itself. The
// Account bearer token stays in the main process; IPC only fetches the Relay origin the main process read from
// Service discovery (ADR-0040), short-lived Relay admission JWTs, the "My computers" list, and one-time grants
// signed for this device's public key. IPC replies are validated as external input.

const credentialSchema = z.union([z.string().min(1), z.null()]);
const grantReplySchema = z.union([
  z.object({ grant: z.string().min(1) }),
  z.object({ refused: z.literal("not_in_account") }),
]);

/** Account Service provided by the main process (preload argument); undefined when missing or not a valid Service origin. */
export function readDesktopService(bridge: DesktopWorkbench): URL | undefined {
  return typeof bridge.service === "string" ? readRelayOrigin(bridge.service) : undefined;
}

function deviceLabel(bridge: DesktopWorkbench): DeviceLabel {
  const parsed = deviceLabelSchema.safeParse({ name: bridge.deviceName, kind: "computer" });
  return parsed.success ? parsed.data : { name: "Sigo Desktop", kind: "computer" };
}

export function hostRelayAccount(bridge: DesktopWorkbench): RelayAccount {
  return {
    async relay() {
      const origin = await bridge.relay.origin();
      const relay = typeof origin === "string" ? readRelayOrigin(origin) : undefined;
      if (!relay) throw new ServiceDiscoveryUnavailable("unreachable");
      return relay;
    },
    async environments() {
      const listed = desktopEnvironmentsSchema.parse(await bridge.environments());
      if (!listed) throw new AccountSessionExpired("Desktop is signed out.");
      return listed.environments;
    },
    async token() {
      const credential = credentialSchema.parse(await bridge.relay.credential());
      if (credential === null) throw new AccountSessionExpired("Desktop is signed out.");
      return credential;
    },
    async grant(environmentId, key) {
      const reply = grantReplySchema.parse(await bridge.relay.grant(environmentId, key));
      if ("refused" in reply) throw new GrantRefused("Account refused the grant.");
      return reply.grant;
    },
    label: () => deviceLabel(bridge),
  };
}

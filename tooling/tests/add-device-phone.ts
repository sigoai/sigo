import { createHash } from "node:crypto";

import type { TestService } from "../../apps/server/test/service.ts";
import type { AddDevicePort } from "../../contexts/access/src/client.ts";
import { environmentRequest, type TestDevice } from "./environment-client.ts";

// Node-side "phone": after scanning, runs the real @sigo/access/client flow (same code as the mobile app).
// Both Account Service and Relay are local Workers; `pinFromService` simulates a compromised Service swapping the environment public key.

export interface NodePhoneOptions {
  service: TestService;
  webOrigin: string;
  environmentId: string;
  device: TestDevice;
  pinFromService?: string;
}

export function nodePhone(options: NodePhoneOptions) {
  const { service, device } = options;
  let bearer: string | undefined;
  let accountToken: string | undefined;
  /** Request paths actually sent to the environment: must remain empty on key mismatch. */
  const opened: string[] = [];
  const port: AddDevicePort = {
    async signIn(login) {
      const response = await service.fetch("/api/auth/add-device-login/redeem", {
        method: "POST",
        headers: { Origin: "sigo://", "Content-Type": "application/json" },
        body: JSON.stringify({ token: login }),
      });
      bearer = response.headers.get("set-auth-token") ?? undefined;
      return response.ok && !!bearer;
    },
    async environmentKey() {
      const response = await service.fetch("/v1/account/environments", {
        headers: { Authorization: `Bearer ${bearer}` },
      });
      const { environments } = (await response.json()) as {
        environments: { id: string; publicKey: string }[];
      };
      const found = environments.find(({ id }) => id === options.environmentId);
      return found && (options.pinFromService ?? found.publicKey);
    },
    sha256: (bytes) => createHash("sha256").update(bytes).digest(),
    async post(pin, path, body) {
      opened.push(path);
      const token =
        accountToken ??
        (await service
          .fetch("/api/auth/token", { headers: { Authorization: `Bearer ${bearer}` } })
          .then(async (response) => ((await response.json()) as { token: string }).token));
      accountToken = token;
      if (!token) throw new Error("Missing account token.");
      const reply = await environmentRequest(
        {
          relay: service.relayOrigin,
          webOrigin: options.webOrigin,
          environmentId: options.environmentId,
          pin,
          accountToken: token,
        },
        path,
        body,
        null,
      );
      return { status: reply.status, body: reply.body };
    },
    device: { key: device.key, sign: (message) => device.sign(message) },
    label: { name: "iPhone 17 Pro", kind: "phone" },
  };
  return { port, opened };
}

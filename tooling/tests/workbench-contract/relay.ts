import { createDevice, environmentFetch, type TestDevice } from "../environment-client.ts";
import { startLinkedEnvironment } from "../linked-environment.ts";
import { trustedDeviceClient, type WorkbenchTransport } from "./harness.ts";

// Relay tunnel: real `sigo start` attached to an Account on the local Worker (Account + Relay); the device requests the Account to sign a grant and connects over the E2E encrypted tunnel,
// taking the same path as hosted Web and mobile. The tunnel forwards requests as POSTs into Host daemon's loopback listener.

export const relayDevice: WorkbenchTransport = {
  name: "中继",
  identity: "受信设备",
  proofRequired: true,
  coreEventSessions: 2,
  multiClient: true,
  deviations: {},
  async start({ root, core, browser }) {
    const linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const { target } = linked;
    // Relay rate-limits grants by IP (20 per minute): reuse already-Trusted devices for clients with the same label instead of re-granting.
    const trusted = new Map<string, Promise<{ device: TestDevice; session: string }>>();
    const trust = (label: string) => {
      let entry = trusted.get(label);
      if (!entry) {
        entry = (async () => {
          const device = await createDevice();
          return { device, session: await linked.trust(device, { name: label, kind: "computer" }) };
        })();
        trusted.set(label, entry);
      }
      return entry;
    };
    return {
      environmentId: target.environmentId,
      async client(label) {
        const { device, session } = await trust(label);
        return trustedDeviceClient(
          {
            post: (path, body, current, signal) =>
              environmentFetch(target, path, body, current, signal),
          },
          device,
          session,
          { kind: "device", name: label },
        );
      },
      stop: () => linked.dispose(),
    };
  },
};

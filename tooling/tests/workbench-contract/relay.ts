import {
  createDevice,
  environmentFetch,
  environmentRequest,
  openTestChannel,
  type TestEnvironmentChannel,
} from "../environment-client.ts";
import { startLinkedEnvironment } from "../linked-environment.ts";
import { workbenchClient, type WorkbenchTransport } from "./harness.ts";

// A real Host daemon and Account fixture with a Secure channel for each Trusted device.

export const relayDevice: WorkbenchTransport = {
  name: "中继",
  identity: "受信设备",
  // The linked Host serves this workload without waking a second Runtime subscription.
  coreEventSessions: 1,
  multiClient: true,
  deviations: {},
  notApplicable: {
    "oversized-body": "Typed RPCs over the Secure channel have no HTTP body limit (ADR-0081).",
  },
  async start({ root, core, browser }) {
    const linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const { target } = linked;
    // Relay rate-limits grants by IP (20 per minute): reuse already-Trusted devices for clients with the same label instead of re-granting.
    const trusted = new Map<string, Promise<TestEnvironmentChannel>>();
    const trust = (label: string) => {
      let entry = trusted.get(label);
      if (!entry) {
        entry = (async () => {
          const device = await createDevice();
          return linked.trust(device, { name: label, kind: "computer" });
        })();
        trusted.set(label, entry);
      }
      return entry;
    };
    return {
      environmentId: target.environmentId,
      async untrustedRequest(path, body) {
        return (await environmentRequest(target, path, body)).status;
      },
      async rpcCallers() {
        const device = await createDevice();
        const trusted = await linked.trust(device, { name: "contract-rpc", kind: "computer" });
        const untrusted = await openTestChannel(target, await createDevice());
        return [
          { kind: "trusted-device", session: trusted },
          { kind: "untrusted-device", session: untrusted.session },
        ];
      },
      async client(label) {
        const session = await trust(label);
        return workbenchClient(
          {
            post: (path, body, signal) => environmentFetch(target, path, body, session, signal),
          },
          { kind: "device", name: label },
        );
      },
      stop: () => linked.dispose(),
    };
  },
};

import {
  createDevice,
  environmentFetch,
  environmentRequest,
  type TestEnvironmentChannel,
} from "../environment-client.ts";
import { startLinkedEnvironment } from "../linked-environment.ts";
import { isProtoTestBackend } from "../proto-backend/index.ts";
import { workbenchClient, type ContractCaseId, type WorkbenchTransport } from "./harness.ts";

// A real Host daemon and Account fixture with a Secure channel for each Trusted device.

// Non-Access / non-gateway workbench routes still pending subsequent Stage 7 Rust slices (SIGO-838 records these explicitly).
const PROTO_RELAY_DEVIATIONS: Partial<Record<ContractCaseId, string>> = {
  "environment-stream":
    "createTerminal helper inside environment-stream requires /api/layout/edit (Layout slice SIGO-841)",
  "inbox-stream-mark":
    "Inbox stream and mark endpoints are owned by the Stage 7 Inbox slice (SIGO-846)",
  "inbox-snapshot": "Inbox snapshot endpoint is owned by the Stage 7 Inbox slice (SIGO-846)",
  "layout-conflict": "Layout read/edit endpoints are owned by the Stage 7 Layout slice (SIGO-841)",
  "layout-watch": "Layout watch stream is owned by the Stage 7 Layout slice (SIGO-841)",
  "create-terminal":
    "Layout create-terminal intent is owned by the Stage 7 Layout slice (SIGO-841)",
  rerun: "Terminal rerun endpoint is owned by the Stage 7 Terminals workbench slice (SIGO-842)",
  "oversized-body": "Oversized JSON request body limit is enforced per-RPC in Protobuf mux framing",
  "core-choice":
    "Core selection and log endpoints are owned by the Stage 7 Core management slice (SIGO-840)",
};

const useProtoRustDaemon = isProtoTestBackend();

export const relayDevice: WorkbenchTransport = {
  name: "中继",
  identity: "受信设备",
  // The linked Host serves this workload without waking a second Runtime subscription.
  coreEventSessions: 1,
  multiClient: true,
  deviations: useProtoRustDaemon ? PROTO_RELAY_DEVIATIONS : {},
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

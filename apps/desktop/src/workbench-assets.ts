import { markLocalEnvironment, WebAssets } from "@sigo/host-daemon/web-assets";

import { workbenchHeaders } from "./workbench-headers.ts";

export interface WorkbenchAssetsOptions {
  /** Relay origin from the Account Service's discovery document: page CSP allows its WebSocket (SIGO-167, ADR-0040). */
  relay?: URL;
  /** Active Account Service origin: page CSP allows its HTTP and WebSocket origins for Workspace sync & CollabRoom (ADR-0059, ADR-0060). */
  service?: URL;
  /**
   * Local environment id: written into the SPA shell's local environment marker, matching the
   * Host daemon-hosted local page (ADR-0014), so Web knows a local Environment is connected without
   * reading from a Host API.
   */
  environmentId?: string;
}

/** Static assets for the desktop workbench (ADR-0011): protocol handler serves files directly from the web build output without going through a local listener. */
export class WorkbenchAssets extends WebAssets {
  constructor(directory: string, options: WorkbenchAssetsOptions = {}) {
    const { relay, service, environmentId } = options;
    super(directory, {
      headers: workbenchHeaders(relay, service),
      ...(environmentId !== undefined && {
        transformShell: (html: string) => markLocalEnvironment(html, environmentId),
      }),
    });
  }
}

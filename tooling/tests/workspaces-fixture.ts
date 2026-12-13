// Shared types for Workspaces scenario modules extracted from workspaces.spec.ts.
import type { Page } from "@playwright/test";

import type { startLocalService } from "./account-fixture.ts";

export type WorkspaceService = Awaited<ReturnType<typeof startLocalService>>["service"];

export type WorkspacesApi = (
  service: WorkspaceService,
  token: string,
  path: string,
  init?: { method?: string; body?: unknown },
) => Promise<Response>;

export type WithWorkbench = (
  name: string,
  run: (context: {
    service: WorkspaceService;
    open: (sessionToken: string) => Promise<void>;
  }) => Promise<void>,
  page: Page,
) => Promise<void>;

export interface WorkspacesGeneralDeps {
  withWorkbench: WithWorkbench;
  api: WorkspacesApi;
}

export interface WorkspacesApiDeps {
  api: WorkspacesApi;
}

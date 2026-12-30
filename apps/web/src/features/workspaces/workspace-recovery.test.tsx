import "fake-indexeddb/auto";
import {
  bindCollabWorkspace,
  persistLocalCollabMarkdown,
  clearWorkspaceCollabStorage,
} from "@sigo/collab/client";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { WorkspaceRecovery, RecoveryButton } from "./workspace-recovery.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
  onlineManager.setOnline(true);
  localStorage.clear();
});

test("only status and navigation are visible while frozen, with the full local impact window", async () => {
  const pointAt = new Date(2026, 11, 21, 19).valueOf();
  const frozenAt = new Date(2026, 11, 24, 19).valueOf();
  const status = {
    version: 1,
    phase: "frozen",
    recoveryGeneration: 1,
    timeline: { pointAt, frozenAt, updatedAt: frozenAt },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(status)),
  );
  const view = (client = createTestQueryClient()) => (
    <QueryClientProvider client={client}>
      <WorkspaceRecovery
        workspaceId="ws"
        accountId="alice"
        serviceOrigin="https://service.test"
        getToken={async () => "token"}
        generation={status.recoveryGeneration}
        synced
        switcher={<button>Switch</button>}
        listChanges={async () => []}
      >
        <RecoveryButton />
        Sensitive content
      </WorkspaceRecovery>
    </QueryClientProvider>
  );
  const app = render(view());
  expect(await screen.findByText("Workspace frozen")).toBeVisible();
  expect(screen.getByRole("button", { name: "Switch" })).toBeVisible();
  expect(screen.queryByText("Sensitive content")).toBeNull();
  expect(screen.getByText(/Local drafts are not submitted/)).toBeVisible();
  expect(screen.getByText(/Dec 21, 2026.*19:00/)).toBeVisible();
  expect(screen.getByText(/Dec 24, 2026.*19:00/, { selector: "dd" })).toBeVisible();
  expect(screen.getByText(/Next check/)).toBeVisible();
  app.unmount();
  onlineManager.setOnline(false);
  const offlineClient = createTestQueryClient();
  const offline = render(view(offlineClient));
  expect(screen.queryByText("Sensitive content")).toBeNull();
  status.phase = "open";
  status.recoveryGeneration = 2;
  offline.rerender(view(offlineClient));
  onlineManager.setOnline(true);
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  expect(await screen.findByText("Sensitive content")).toBeVisible();
});

test("restored members can verify archived requests without replaying unknown outcomes", async () => {
  const fetcher = vi.fn(async () =>
    Response.json({ version: 1, phase: "open", recoveryGeneration: 2 }),
  );
  vi.stubGlobal("fetch", fetcher);
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <WorkspaceRecovery
        workspaceId="ws"
        accountId="alice"
        serviceOrigin="https://service.test"
        getToken={async () => "token"}
        generation={2}
        synced
        switcher={null}
        listChanges={async () => [
          {
            mutationId: "one",
            type: "tasks.update",
            reason: "Workspace restored",
            code: "INVALID_MUTATION",
            payload: { title: "Payroll" },
            data: { reason: "workspace_restored" },
          },
        ]}
      >
        <RecoveryButton />
      </WorkspaceRecovery>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Review recovery" }));
  fireEvent.click(await screen.findByText(/Unknown outcome/));
  expect(await screen.findByText(/Payroll/)).toBeVisible();
  expect(screen.getByText(/Unknown outcome/)).toBeVisible();
  expect(fetcher.mock.calls.length).toBeGreaterThan(1);
});

test("a missing local draft is compared before an explicit reapply", async () => {
  const scope = {
    workspaceId: "review-ws",
    accountId: "alice",
    serviceOrigin: "https://service.test",
  };
  bindCollabWorkspace({ ...scope, recoveryGeneration: 1 });
  await persistLocalCollabMarkdown(scope.workspaceId, "document-body:doc", "My local paragraph");
  bindCollabWorkspace({ ...scope, recoveryGeneration: 2 });
  let writes = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/recovery"))
      return Response.json({ version: 1, phase: "open", recoveryGeneration: 2 });
    const pushed = String(init?.body).includes('"reapply"');
    if (pushed) writes++;
    return Response.json({ kind: "delta", changed: true, generation: 1, update: "AAA=", pushed });
  });
  try {
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <WorkspaceRecovery
          {...scope}
          getToken={async () => "token"}
          generation={2}
          synced
          switcher={null}
          listChanges={async () => []}
        >
          <RecoveryButton />
        </WorkspaceRecovery>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Review recovery" }));
    fireEvent.click(await screen.findByRole("button", { name: /Compare draft/ }));
    expect(await screen.findByText(/Missing from the restored version/)).toBeVisible();
    expect(screen.getAllByText(/My local paragraph/)).toHaveLength(2);
    expect(writes).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Reapply these changes" }));
    expect(await screen.findByText(/Confirmed/)).toBeVisible();
    expect(writes).toBe(1);
  } finally {
    await clearWorkspaceCollabStorage(scope.workspaceId);
  }
});

test("only a missing description with its original precondition can be submitted as a new request", async () => {
  const submit = vi.fn(async () => {});
  const payload = {
    id: "task1",
    descriptionMarkdown: "after",
    expectedDescriptionMarkdown: "before",
  };
  const entry = {
    type: "tasks.update",
    reason: "Workspace restored",
    code: "INVALID_MUTATION" as const,
    data: { reason: "workspace_restored" },
  };
  vi.stubGlobal("fetch", async () =>
    Response.json({ version: 1, phase: "open", recoveryGeneration: 2 }),
  );
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <WorkspaceRecovery
        workspaceId="review"
        accountId="alice"
        serviceOrigin="https://service.test"
        getToken={async () => "token"}
        generation={2}
        synced
        switcher={null}
        description={{ current: (id) => (id === "task1" ? "before" : "newer"), submit }}
        listChanges={async () => [
          { ...entry, payload, mutationId: "old" },
          { ...entry, payload: { ...payload, id: "task2" }, mutationId: "other" },
        ]}
      >
        <RecoveryButton />
      </WorkspaceRecovery>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Review recovery" }));
  fireEvent.click(await screen.findByText(/Missing change/));
  expect(screen.getByText(/Unknown outcome/)).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Reapply description" }));
  expect(await screen.findByText(/Confirmed/)).toBeVisible();
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    type: "tasks.update",
    recoveryGeneration: 2,
    payload,
    mutationId: expect.not.stringMatching(/^old$/),
  });
});

import { DOCUMENT_SYNC_COLLECTIONS } from "@sigo/documents/client";
import {
  CREATE_DOCUMENT_MUTATION,
  DOCUMENTS_COLLECTION,
  createWorkspaceDocumentListItem,
  documentLinkReference,
  type WorkspaceDocumentListItem,
} from "@sigo/documents/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { TASK_SYNC_COLLECTIONS } from "@sigo/tasks/client";
import { DEFAULT_TASK_STATUSES, TASK_STATUSES_COLLECTION } from "@sigo/tasks/contract";
import {
  PROJECTS_COLLECTION,
  type Workspace,
  type WorkspaceMember,
} from "@sigo/workspaces/contract";
import {
  openWorkspaceSyncSession,
  projectsCollectionDescriptor,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/headless";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { WorkspaceTasksSyncProvider } from "../tasks/index.ts";
import { WorkspaceDocumentsView, WorkspaceNewDocumentButton } from "./workspace-documents-view.tsx";

const NOW = 1_765_700_000_000;
const WORKSPACE: Workspace = {
  id: "ws-docs-view",
  name: "Payments",
  key: "PAY",
  address: "pay",
  formerAddresses: [],
  color: "tile-1",
  role: "owner",
  memberCount: 1,
  membersCanInvite: true,
  canInvite: true,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
};
const MEMBERS: readonly WorkspaceMember[] = [
  {
    accountId: "acc-leen",
    name: "Leen",
    role: "owner",
    joinedAt: NOW,
    via: "created",
    you: true,
  },
];

async function createDocumentsSession(
  initialDocs: readonly WorkspaceDocumentListItem[],
): Promise<WorkspaceSyncSession> {
  let seq = 2;
  const session = openWorkspaceSyncSession({
    workspaceId: WORKSPACE.id,
    serviceOrigin: "https://api.sigo.sh",
    getToken: () => "token",
    collections: [
      ...TASK_SYNC_COLLECTIONS,
      projectsCollectionDescriptor,
      ...DOCUMENT_SYNC_COLLECTIONS,
    ],
    indexedDB: null,
    broadcastChannel: null,
    autoReconnect: false,
    connectWebSocket: () => new Promise(() => undefined),
    storage: {
      loadInitialState: async () => ({
        seq: 1,
        workspaceKey: WORKSPACE.key,
        role: "owner",
        collections: {
          [TASK_STATUSES_COLLECTION]: DEFAULT_TASK_STATUSES,
          [PROJECTS_COLLECTION]: [],
          [DOCUMENTS_COLLECTION]: [...initialDocs],
        },
      }),
      saveSnapshot: async () => undefined,
      saveDelta: async () => undefined,
      clear: async () => undefined,
    },
    outbox: {
      enqueue: async (input) => {
        const nextSeq = seq++;
        if (input.type === CREATE_DOCUMENT_MUTATION) {
          const payload = input.payload as {
            readonly id: string;
            readonly title?: string;
            readonly parentId?: string | null;
          };
          const created = createWorkspaceDocumentListItem(
            {
              id: payload.id,
              title: payload.title ?? "",
              ...(typeof payload.parentId === "string" && { parentId: payload.parentId }),
            },
            NOW,
            "acc-leen",
          );
          return {
            mutationId: input.mutationId,
            seq: nextSeq,
            deduplicated: false,
            changes: [
              {
                seq: nextSeq,
                collection: DOCUMENTS_COLLECTION,
                entityId: created.id,
                op: "upsert",
                payload: created,
                actorAccountId: "acc-leen",
                createdAt: NOW,
              },
            ],
            result: { document: created },
          };
        }
        return {
          mutationId: input.mutationId,
          seq: nextSeq,
          deduplicated: false,
          changes: [],
          result: {},
        };
      },
      pendingCount: () => 0,
    },
  });
  await session.localReady;
  return session;
}

function DocumentsHarness({
  initialReference,
  externalTargetReference,
}: {
  readonly initialReference?: string | undefined;
  readonly externalTargetReference: string;
}) {
  const [selectedReference, setSelectedReference] = useState<string | undefined>(initialReference);
  return (
    <>
      <header>
        <WorkspaceNewDocumentButton
          onCreated={(doc) => setSelectedReference(documentLinkReference(doc))}
        />
        <button type="button" onClick={() => setSelectedReference(externalTargetReference)}>
          External jump
        </button>
      </header>
      <WorkspaceDocumentsView
        selectedReference={selectedReference}
        onOpenDocument={(doc) => setSelectedReference(documentLinkReference(doc))}
        onCanonicalizeDocument={(_wsId, doc) => setSelectedReference(documentLinkReference(doc))}
      />
    </>
  );
}

describe("WorkspaceDocumentsView top-bar New Document autofocus and Trash external navigation", () => {
  afterEach(() => {
    cleanup();
  });

  it("autofocuses title for top-bar New Document and closes Trash on external selectedReference change", async () => {
    const docA = createWorkspaceDocumentListItem(
      { id: "01941234-5678-7abc-8def-000000000011", title: "Alpha" },
      NOW,
      "acc-leen",
    );
    const docB = createWorkspaceDocumentListItem(
      { id: "01941234-5678-7abc-8def-000000000012", title: "Bravo" },
      NOW,
      "acc-leen",
    );
    const session = await createDocumentsSession([docA, docB]);
    const queryClient = createTestQueryClient();
    const rootRoute = createRootRouteWithContext<Record<string, never>>()({
      component: () => (
        <WorkspaceTasksSyncProvider
          workspace={WORKSPACE}
          members={MEMBERS}
          sessionOverride={session}
          initialOffline={false}
        >
          <DocumentsHarness
            initialReference={documentLinkReference(docA)}
            externalTargetReference={documentLinkReference(docB)}
          />
        </WorkspaceTasksSyncProvider>
      ),
    });
    const router = createRouter({
      routeTree: rootRoute,
      context: {},
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });

    try {
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      // Wait for the route to mount and open Trash.
      const trashButton = await screen.findByRole("button", { name: "Trash" });
      fireEvent.click(trashButton);
      expect(screen.getByRole("heading", { name: "Trash" })).toBeVisible();

      // Click top-bar `New Document` while Trash is open -> Trash closes and new Document title autofocuses!
      fireEvent.click(
        within(screen.getByRole("banner")).getByRole("button", { name: "New Document" }),
      );
      await waitFor(() => {
        expect(screen.queryByRole("heading", { name: "Trash" })).toBeNull();
      });
      await waitFor(() => {
        const titleBox = screen.getByRole("textbox", { name: "Document title" });
        expect(titleBox).toHaveFocus();
      });

      // Open Trash again, then externally change `selectedReference` -> Trash closes and Bravo opens!
      fireEvent.click(screen.getByRole("button", { name: "Trash" }));
      expect(screen.getByRole("heading", { name: "Trash" })).toBeVisible();

      fireEvent.click(screen.getByRole("button", { name: "External jump" }));
      await waitFor(() => {
        expect(screen.queryByRole("heading", { name: "Trash" })).toBeNull();
        expect(screen.getByRole("textbox", { name: "Document title" })).toBeVisible();
      });
    } finally {
      session.close();
    }
  });
});

import { createWorkspaceDocumentsModule, importProjectDocument } from "@sigo/documents/server";
import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { createProjectsWorkspaceModule, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";
import { z } from "zod";

const accountId = "owner";
const projectId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
const deletedId = "660a1cdc-c11c-4c1f-98ac-ba8c680e45fb";
const existingId = "660a1cdc-c11a-4c1f-98ac-ba8c680e45f9";
const markdown = `  # 支付\n\n[See](sigo://document/${existingId})  \n\n  **Text**\n\n`;

it.each([8, 9])(
  "moves the v%i Project bodies into root Documents once and preserves receipts",
  async (version) => {
    const store = openNodeSqliteStore(":memory:");
    const open = () =>
      new WorkspaceStoreKernel({
        store,
        verifyOutgoing: true,
        modules: [
          createWorkspaceDocumentsModule(),
          createProjectsWorkspaceModule(importProjectDocument),
        ],
      });
    try {
      const now = Date.now();
      const limits: Record<string, number> = {
        "workspace-store": version === 8 ? 18 : 19,
        projects: version === 8 ? 4 : 9,
        documents: 7,
      };
      runNamespaceMigrations(
        store,
        Array.from(open().migrationSets, (set) => ({
          ...set,
          migrations: set.migrations.filter((m) => m.version <= (limits[set.namespace] ?? 0)),
        })),
      );
      // Historical Project, change and receipt shapes from Desktop 0.1.43 and the first v9 store.
      const project = {
        id: projectId,
        shortId: "660a1cdcc11b",
        name: "支付",
        summary: "",
        icon: null,
        color: "tile-1",
        briefMarkdown: markdown,
        status: version === 8 ? "backlog" : "planned",
        leadAccountId: accountId,
        targetDate: null,
        repositories: [],
        createdBy: accountId,
        createdAt: now,
        updatedAt: now,
        startedAt: null,
        closedAt: null,
        deletedAt: null,
        deletedBy: null,
        deletedByName: null,
      };
      store.exec(`
      INSERT INTO ws_meta VALUES ('workspace_id','ws-1'),('workspace_key','PAY'),('seq','4');
      INSERT INTO ws_roster(account_id,role,updated_at) VALUES ('owner','owner',1);
      INSERT INTO projects(id,short_id,name,summary,status,repositories,created_at,updated_at,brief_markdown,deleted_at)
        VALUES ('${deletedId}','660a1cdcc11c','Archive','','planned','[]',1,1,'Deleted',${now}),
          ('660a1cdc-c11d-4c1f-98ac-ba8c680e45fc','660a1cdcc11d','Blank','','planned','[]',1,1,'',NULL);
      INSERT INTO documents(id,short_id,sort_key,project_id,title,created_at,updated_at)
        VALUES ('${existingId}','ba8c680e45f9','a0','${projectId}','Existing',1,1);
    `);
      store.run(
        `INSERT INTO projects(id,short_id,name,summary,status,repositories,created_at,updated_at,brief_markdown)
      VALUES (?,?,?,'',?,'[]',?,?,?)`,
        projectId,
        project.shortId,
        project.name,
        project.status,
        now,
        now,
        markdown,
      );
      const oldEvent = crypto.randomUUID();
      store.run(
        `INSERT INTO project_events (id, project_id, kind, actor_account_id, actor_name, from_value, to_value, created_at)
          VALUES (?, ?, 'lead', 'owner', 'Mei', 'former', 'owner', ?)`,
        oldEvent,
        projectId,
        now,
      );
      store.run(
        `INSERT INTO ws_changes(seq,collection,op,entity_id,payload,created_at)
      VALUES (4,'projects','upsert',?,?,?)`,
        projectId,
        JSON.stringify(project),
        now,
      );
      store.run(
        `INSERT INTO ws_mutations VALUES (1,'first','projects.create','owner',4,?,?, '{"fromSeq":4}')`,
        JSON.stringify({ project }),
        now,
      );

      const kernel = open();
      const atHead = await kernel.pull({ accountId, sinceSeq: 4 });
      expect(atHead.seq).toBeGreaterThan(4);
      expect(JSON.stringify(atHead)).not.toContain("briefMarkdown");
      const retry = await kernel.executeMutation({
        accountId,
        mutationId: "first",
        type: "projects.create",
        payload: { id: projectId, name: "支付" },
      });
      expect(retry).toMatchObject({
        deduplicated: true,
        seq: 4,
        changes: version === 8 ? [] : [{ collection: "projects", payload: { status: "planned" } }],
        result: { project: { status: "planned" } },
      });
      expect(JSON.stringify(retry)).not.toContain("briefMarkdown");
      const snapshot = await open().pull({ accountId, sinceSeq: 0 });
      if (snapshot.mode !== "snapshot") throw new Error("Expected a Workspace snapshot.");
      const events = snapshot.collections.find((c) => c.collection === "project_events")?.items;
      expect(events).toEqual([
        expect.objectContaining({
          id: oldEvent,
          kind: "lead",
          fromValue: "former",
          toValue: "owner",
        }),
      ]);
      expect(events?.[0]).not.toHaveProperty("details");
      const rows = snapshot.collections.find((c) => c.collection === "documents")?.items;
      const documents = z
        .array(
          z.object({
            id: z.string(),
            title: z.string(),
            projectId: z.string(),
            parentId: z.null(),
            sortKey: z.string(),
          }),
        )
        .parse(rows);
      expect(documents).toHaveLength(3);
      expect(new Set(documents.map((doc) => doc.sortKey)).size).toBe(3);
      const active = documents.find((doc) => doc.title === "支付");
      const deleted = documents.find((doc) => doc.title === "Archive");
      if (!active || !deleted) throw new Error("Missing migrated Documents.");
      expect(active.projectId).toBe(projectId);
      expect(deleted.projectId).toBe(deletedId);
      expect(JSON.stringify(atHead)).toContain(active.id);
      expect(JSON.stringify(await kernel.pull({ accountId, sinceSeq: 1 }))).not.toContain(
        "briefMarkdown",
      );
      const read = (payload: string) => kernel.query({ accountId, type: "documents.get", payload });
      expect(await read(active.id)).toMatchObject({ markdown });
      expect(
        await kernel.query({ accountId, type: "documents.backlinks", payload: existingId }),
      ).toMatchObject([{ sourceId: active.id, sourceType: "document" }]);
      expect(
        await kernel.query({
          accountId,
          type: "documents.search",
          payload: { query: "支付", limit: 10 },
        }),
      ).toMatchObject({
        hits: [{ documentId: active.id }],
      });
      await kernel.executeMutation({
        accountId,
        mutationId: "restore",
        type: "projects.restore",
        payload: { id: deletedId },
      });
      expect(await read(deleted.id)).toMatchObject({ markdown: "Deleted" });
    } finally {
      store.close();
    }
  },
);

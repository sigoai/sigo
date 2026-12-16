import { describe, expect, it } from "vitest";

import {
  COLLAB_ATTACHMENT_MAX_BYTES,
  COLLAB_MAX_STATE_BYTES,
  COLLAB_REVISION_IDLE_MS,
  COLLAB_ROOM_PROTOCOL,
  COLLAB_SIZE_WARNING_THRESHOLD_BYTES,
  collabRevisionR2Key,
  collabRoomPath,
  createCollabExtensions,
  formatCollabRoomObjectName,
  formatTaskDescriptionRoomId,
  getCollabProseMirrorSchema,
  getCollabSizeStatus,
  isAllowedCollabAttachmentMimeType,
  isWithinCollabSizeLimit,
  markdownToProseMirrorJson,
  markdownToYjsState,
  parseCollabRoomId,
  parseCollabRoomObjectName,
  proseMirrorJsonToMarkdown,
  readCollabRoomRoute,
  readWorkspaceAttachmentRoute,
  workspaceAttachmentPath,
  workspaceAttachmentR2Key,
  workspaceAttachmentUploadPath,
  workspaceAttachmentUploadResponseSchema,
  yjsStateToMarkdown,
} from "./schema.ts";

describe("@sigo/collab/schema", () => {
  describe("room addressing and route parsing", () => {
    it("formats and parses Task description room IDs and DO object names", () => {
      const roomId = formatTaskDescriptionRoomId("task-019a");
      expect(roomId).toBe("task-description:task-019a");
      expect(parseCollabRoomId(roomId)).toEqual({
        entityType: "task",
        bodyKind: "description",
        entityId: "task-019a",
      });
      expect(parseCollabRoomId("unknown:123")).toBeNull();
      expect(parseCollabRoomId("task-description:")).toBeNull();

      const objectName = formatCollabRoomObjectName("ws-1", roomId);
      expect(objectName).toBe("ws-1/task-description:task-019a");
      expect(parseCollabRoomObjectName(objectName)).toEqual({
        workspaceId: "ws-1",
        roomId: "task-description:task-019a",
      });
    });

    it("parses a UUID Project brief room and rejects non-UUID IDs", () => {
      const entityId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
      expect(parseCollabRoomId(`project-brief:${entityId}`)).toEqual({
        entityType: "project",
        bodyKind: "brief",
        entityId,
      });
      expect(parseCollabRoomId("project-brief:project")).toBeNull();
    });

    it("parses API-origin room WebSocket and revision HTTP routes", () => {
      const roomId = formatTaskDescriptionRoomId("task-42");
      const path = collabRoomPath("ws-abc", roomId);
      expect(path).toBe("/v1/workspaces/ws-abc/rooms/task-description%3Atask-42");

      expect(readCollabRoomRoute(path)).toEqual({
        workspaceId: "ws-abc",
        roomId: "task-description:task-42",
        mode: "ws",
      });
      expect(readCollabRoomRoute("/v1/workspaces/ws-abc/rooms/task-description:task-42")).toEqual({
        workspaceId: "ws-abc",
        roomId: "task-description:task-42",
        mode: "ws",
      });
      expect(readCollabRoomRoute(`${path}/revisions`)).toEqual({
        workspaceId: "ws-abc",
        roomId: "task-description:task-42",
        mode: "list_revisions",
      });
      expect(readCollabRoomRoute(`${path}/revisions/rev-1`)).toEqual({
        workspaceId: "ws-abc",
        roomId: "task-description:task-42",
        mode: "get_revision",
        revisionId: "rev-1",
      });
      expect(readCollabRoomRoute(`${path}/revisions/rev-1/restore`)).toEqual({
        workspaceId: "ws-abc",
        roomId: "task-description:task-42",
        mode: "restore_revision",
        revisionId: "rev-1",
      });
      expect(readCollabRoomRoute("/v1/workspaces/ws-abc/sync")).toBeUndefined();
      expect(collabRevisionR2Key("ws-abc", "rev-1")).toBe("workspaces/ws-abc/revisions/rev-1.md");
      expect(COLLAB_MAX_STATE_BYTES).toBe(512 * 1024);
      expect(COLLAB_SIZE_WARNING_THRESHOLD_BYTES).toBe(400 * 1024);
      expect(COLLAB_REVISION_IDLE_MS).toBe(5 * 60 * 1000);
      expect(COLLAB_ROOM_PROTOCOL).toBe("sigo-collab-room.v1");
      expect(isWithinCollabSizeLimit(512 * 1024)).toBe(true);
      expect(isWithinCollabSizeLimit(512 * 1024 + 1)).toBe(false);
      expect(getCollabSizeStatus(0)).toBe("ok");
      expect(getCollabSizeStatus(400 * 1024 - 1)).toBe("ok");
      expect(getCollabSizeStatus(400 * 1024)).toBe("approaching");
      expect(getCollabSizeStatus(512 * 1024)).toBe("approaching");
      expect(getCollabSizeStatus(512 * 1024 + 1)).toBe("exceeded");
    });

    it("formats and parses Workspace attachment upload/read routes and validates MIME types", () => {
      expect(workspaceAttachmentUploadPath("ws-pay")).toBe("/v1/workspaces/ws-pay/attachments");
      expect(workspaceAttachmentPath("ws-pay", "att-12345678")).toBe(
        "/v1/workspaces/ws-pay/attachments/att-12345678",
      );
      expect(workspaceAttachmentR2Key("ws-pay", "att-12345678")).toBe(
        "workspaces/ws-pay/attachments/att-12345678",
      );
      expect(readWorkspaceAttachmentRoute("/v1/workspaces/ws-pay/attachments")).toEqual({
        workspaceId: "ws-pay",
        mode: "upload",
      });
      expect(
        readWorkspaceAttachmentRoute("/v1/workspaces/ws-pay/attachments/att-12345678"),
      ).toEqual({
        workspaceId: "ws-pay",
        attachmentId: "att-12345678",
        mode: "get",
      });
      expect(readWorkspaceAttachmentRoute("/v1/workspaces/ws-pay/rooms/foo")).toBeUndefined();
      expect(isAllowedCollabAttachmentMimeType("image/png")).toBe(true);
      expect(isAllowedCollabAttachmentMimeType("image/jpeg")).toBe(true);
      expect(isAllowedCollabAttachmentMimeType("image/webp")).toBe(true);
      expect(isAllowedCollabAttachmentMimeType("image/svg+xml")).toBe(false);
      expect(isAllowedCollabAttachmentMimeType("text/html")).toBe(false);
      expect(COLLAB_ATTACHMENT_MAX_BYTES).toBe(10 * 1024 * 1024);
      expect(
        workspaceAttachmentUploadResponseSchema.parse({
          id: "att-12345678",
          workspaceId: "ws-pay",
          url: "/v1/workspaces/ws-pay/attachments/att-12345678",
          contentType: "image/png",
          byteLength: 1024,
          filename: "trace.png",
        }).id,
      ).toBe("att-12345678");
    });
  });

  describe("shared Tiptap schema and markdown <-> Yjs round-trip", () => {
    it("builds a DOM-free ProseMirror schema with all required rich-text nodes and marks", () => {
      const extensions = createCollabExtensions();
      expect(extensions.length).toBeGreaterThan(10);

      const schema = getCollabProseMirrorSchema();
      for (const nodeName of [
        "doc",
        "paragraph",
        "text",
        "heading",
        "bulletList",
        "orderedList",
        "listItem",
        "taskList",
        "taskItem",
        "codeBlock",
        "blockquote",
        "horizontalRule",
        "hardBreak",
        "image",
      ]) {
        expect(schema.nodes[nodeName], `expected node ${nodeName}`).toBeDefined();
      }
      for (const markName of ["bold", "italic", "strike", "code", "link"]) {
        expect(schema.marks[markName], `expected mark ${markName}`).toBeDefined();
      }
    });

    it("round-trips headings, inline formatting, lists, interactive checklists, code blocks, blockquotes, links, and images through markdown -> Yjs -> markdown", () => {
      const source = [
        "# Payment checkout plan",
        "",
        "Implement **bold**, *italic*, ~~strike~~, `inline code`, and [Sigo docs](https://sigo.sh/docs).",
        "",
        "## Acceptance checklist",
        "",
        "- [ ] Handle Safari Apple Pay click",
        "- [x] Verify idempotent retry",
        "",
        "### Steps",
        "",
        "- First bullet",
        "- Second bullet",
        "",
        "1. First ordered",
        "2. Second ordered",
        "",
        "> Always verify against a real Worker.",
        "",
        "```ts",
        "export const total = 42;",
        "```",
        "",
        "![Checkout flow](https://cdn.sigo.sh/checkout.png)",
      ].join("\n");

      const yjsState = markdownToYjsState(source);
      expect(yjsState.byteLength).toBeGreaterThan(0);

      const roundTripped = yjsStateToMarkdown(yjsState);
      expect(roundTripped).toContain("# Payment checkout plan");
      expect(roundTripped).toContain("**bold**");
      expect(roundTripped).toContain("*italic*");
      expect(roundTripped).toContain("~~strike~~");
      expect(roundTripped).toContain("`inline code`");
      expect(roundTripped).toContain("[Sigo docs](https://sigo.sh/docs)");
      expect(roundTripped).toContain("- [ ] Handle Safari Apple Pay click");
      expect(roundTripped).toContain("- [x] Verify idempotent retry");
      expect(roundTripped).toContain("- First bullet");
      expect(roundTripped).toContain("- Second bullet");
      expect(roundTripped).toContain("1. First ordered");
      expect(roundTripped).toContain("2. Second ordered");
      expect(roundTripped).toContain("> Always verify against a real Worker.");
      expect(roundTripped).toContain("```ts\nexport const total = 42;\n```");
      expect(roundTripped).toContain("![Checkout flow](https://cdn.sigo.sh/checkout.png)");

      // Second round-trip is idempotent (stable canonical markdown).
      const secondRoundTrip = yjsStateToMarkdown(markdownToYjsState(roundTripped));
      expect(secondRoundTrip).toBe(roundTripped);
    });

    it("preserves empty markdown cleanly without phantom text", () => {
      expect(yjsStateToMarkdown(markdownToYjsState(""))).toBe("");
      expect(yjsStateToMarkdown(markdownToYjsState("   \n\n  "))).toBe("");
    });

    it("parses GFM tables natively and preserves unsupported markdown syntax (raw HTML blocks, embeds, footnotes) as plain text without dropping content", () => {
      const source = [
        "Intro paragraph",
        "",
        "| Column A | Column B |",
        "| --- | --- |",
        "| Alpha | Beta |",
        "",
        '<custom-widget data-id="7">Widget body</custom-widget>',
        "",
        '<iframe src="https://example.com/embed" title="Embedded chart"></iframe>',
        "",
        "Note with footnote[^1].",
        "",
        "[^1]: Footnote explanation text.",
      ].join("\n");

      const json = markdownToProseMirrorJson(source);
      expect(json.content?.some((node) => node.type === "table")).toBe(true);
      const viaJson = proseMirrorJsonToMarkdown(json);
      const viaYjs = yjsStateToMarkdown(markdownToYjsState(source));

      expect(viaYjs).toBe(viaJson);
      expect(viaYjs).toContain("Intro paragraph");
      expect(viaYjs).toContain("Column A");
      expect(viaYjs).toContain("Column B");
      expect(viaYjs).toContain("Alpha");
      expect(viaYjs).toContain("Beta");
      expect(viaYjs).toContain("Widget body");
      expect(viaYjs).toContain("Embedded chart");
      expect(viaYjs).toContain("Footnote explanation text.");
    });

    it("preserves CJK wide characters and UTF-8 content across markdown -> Yjs -> markdown", () => {
      const source = [
        "## 发布验收",
        "",
        "- [ ] 支持中文输入法与光标同步",
        "- [x] 离线编辑重连后自动合并",
      ].join("\n");

      const roundTripped = yjsStateToMarkdown(markdownToYjsState(source));
      expect(roundTripped).toContain("## 发布验收");
      expect(roundTripped).toContain("- [ ] 支持中文输入法与光标同步");
      expect(roundTripped).toContain("- [x] 离线编辑重连后自动合并");
    });
  });
});

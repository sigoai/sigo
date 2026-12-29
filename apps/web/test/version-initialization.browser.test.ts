import { createCollabBindingExtensions, openCollabDocument } from "@sigo/collab/client";
import { createCollabExtensions } from "@sigo/collab/schema";
import { Editor } from "@tiptap/core";
import { it, expect } from "vitest";

it("does not publish a placeholder paragraph while waiting for the initial body", async () => {
  const session = openCollabDocument({
    workspaceId: "workspace",
    roomId: "task-description:issue",
    serviceOrigin: "https://service.test",
    getToken: () => null,
    online: false,
    persistence: false,
  });
  await session.localReady;
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [...createCollabExtensions(), ...createCollabBindingExtensions({ session })],
  });
  try {
    await new Promise<void>((resolve) => editor.once("create", () => resolve()));
    editor.setEditable(true);
    expect(session.getPendingChangesCount()).toBe(0);
    editor.commands.insertContent("First edit");
    expect(session.getMarkdown()).toBe("First edit");
    expect(session.getPendingChangesCount()).toBeGreaterThan(0);
    expect(editor.getJSON().content?.[0]?.attrs?.["blockId"]).toEqual(expect.any(String));
  } finally {
    editor.destroy();
    await session.destroy();
  }
});

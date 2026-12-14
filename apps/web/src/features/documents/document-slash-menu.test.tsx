import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DOCUMENT_SLASH_GROUPS,
  DOCUMENT_SLASH_ITEMS,
  DocumentSlashMenu,
  filterDocumentSlashItems,
} from "./document-slash-menu.tsx";

describe("DocumentSlashMenu (SIGO-795, DeskWorkspaceDocuments slash)", () => {
  afterEach(() => {
    cleanup();
  });

  it("exposes all 14 blocks grouped under Text, Lists, and Blocks with Markdown shortcuts and descriptions", () => {
    expect(DOCUMENT_SLASH_GROUPS).toEqual(["Text", "Lists", "Blocks"]);
    expect(DOCUMENT_SLASH_ITEMS.map((item) => item.name)).toEqual([
      "Paragraph",
      "Heading 1",
      "Heading 2",
      "Heading 3",
      "Bulleted list",
      "Numbered list",
      "To-do list",
      "Toggle",
      "Quote",
      "Callout",
      "Code",
      "Divider",
      "Image",
      "Table",
    ]);

    const shortcutsByName = Object.fromEntries(
      DOCUMENT_SLASH_ITEMS.map((item) => [item.name, item.shortcut]),
    );
    expect(shortcutsByName).toMatchObject({
      "Heading 1": "#",
      "Heading 2": "##",
      "Heading 3": "###",
      "Bulleted list": "-",
      "Numbered list": "1.",
      "To-do list": "[]",
      Quote: ">",
      Code: "```",
      Divider: "---",
    });

    for (const item of DOCUMENT_SLASH_ITEMS) {
      expect(item.description.length).toBeGreaterThan(5);
    }
  });

  it("filters items in real time by name, description, shortcut, and keywords", () => {
    expect(filterDocumentSlashItems("call").map((i) => i.id)).toEqual(["callout"]);
    expect(filterDocumentSlashItems("toggle").map((i) => i.id)).toEqual(["toggle"]);
    expect(filterDocumentSlashItems("table").map((i) => i.id)).toEqual(["table"]);
    expect(filterDocumentSlashItems("###").map((i) => i.id)).toEqual(["heading-3"]);
    expect(filterDocumentSlashItems("collapsible").map((i) => i.id)).toEqual(["toggle"]);
    expect(filterDocumentSlashItems("img", { includeImage: false })).toEqual([]);
  });

  it("renders grouped menu items, highlights active item, shows active description, and triggers selection", () => {
    const onSelectIndex = vi.fn();
    const onSelectItem = vi.fn();

    render(
      <DocumentSlashMenu
        items={DOCUMENT_SLASH_ITEMS}
        selectedIndex={9}
        onSelectIndex={onSelectIndex}
        onSelectItem={onSelectItem}
      />,
    );

    const menu = screen.getByRole("menu", { name: "Insert block" });
    expect(menu).toBeVisible();
    expect(screen.getByRole("group", { name: "Text" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Lists" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Blocks" })).toBeVisible();

    const calloutItem = screen.getByRole("menuitem", { name: /Callout/ });
    expect(calloutItem).toHaveAttribute("data-active", "true");
    expect(screen.getByText("Draw attention to a note")).toBeVisible();

    const tableItem = screen.getByRole("menuitem", { name: /Table/ });
    fireEvent.mouseEnter(tableItem);
    expect(onSelectIndex).toHaveBeenCalledWith(13);

    fireEvent.mouseDown(tableItem);
    expect(onSelectItem).toHaveBeenCalledWith(
      expect.objectContaining({ id: "table", name: "Table" }),
    );
  });
});

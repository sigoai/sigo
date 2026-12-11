import type { Page } from "@playwright/test";

import type { SceneRegions } from "./space-switch-frames.ts";

export function fourPaneSpace(name: string, addresses: string[]) {
  return {
    id: name,
    name,
    folder: "",
    tabs: [
      {
        id: name + "-tab",
        name: name + (name === "BBBB" ? "-wide-tab" : "-tab"),
        root: {
          type: "row",
          id: name + "-root",
          children: [0, 2].map((start) => ({
            type: "column",
            id: name + "-col" + start,
            children: addresses.slice(start, start + 2).map((terminal, i) => ({
              type: "block",
              id: name + "-pane" + (start + i),
              content: { terminal },
            })),
          })),
        },
      },
    ],
  };
}

/** Color-bar second row left edge avoids cursor and scrollbar; both generations share the same geometry. */
export async function fourPaneRegions(
  page: Page,
  entry: "space" | "tab" = "space",
): Promise<SceneRegions> {
  return page.evaluate((navigation) => {
    const regions: Record<string, { x: number; y: number; width: number; height: number }> = {};
    const add = (
      name: string,
      element: Element,
      width?: number,
      dx = 0,
      dy = 0,
      height?: number,
    ) => {
      const r = element.getBoundingClientRect();
      regions[name] = {
        x: r.x + dx,
        y: r.y + dy,
        width: width ?? r.width,
        height: height ?? r.height,
      };
    };
    if (navigation === "tab") {
      document
        .querySelectorAll("[role=tab]")
        .forEach((element, index) => add("标签" + index, element));
    } else {
      add("侧栏选中背景", document.querySelector('[data-space-id="AAAA"]')!, 15, 115, 5, 5);
      add("目标侧栏背景", document.querySelector('[data-space-id="BBBB"]')!, 15, 115, 5, 5);
      const selected = document.querySelector("[role=tab][aria-selected=true]")!;
      add("标签选中背景", selected, 5, selected.getBoundingClientRect().width + 2, 5, 3);
      const spaceHeading = document.querySelector('[title="Double-click to rename Space"]');
      if (spaceHeading) add("Space 标题", spaceHeading);
      add("标签", document.querySelector("[role=tab][aria-selected=true] .truncate")!);
    }
    const panels = [
      ...document.querySelectorAll(".workbench-tree:not([hidden]) [data-slot=pane-card]"),
    ];
    for (const [i, p] of panels.entries()) {
      add("窗格标题" + i, p.querySelector("[data-slot=pane-title]")!, 55);
      const canvas = p.querySelector(".terminal-viewport canvas")!;
      add("终端色标" + i, canvas, 96, 0, 0, 42);
    }
    return regions;
  }, entry);
}

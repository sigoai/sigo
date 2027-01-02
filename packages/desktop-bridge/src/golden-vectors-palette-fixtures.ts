import { PaletteSearchItemKind, type WebToNativeInit } from "./index.ts";

/** What a page answers to a search of the native Command palette. */
export const PALETTE_VECTOR_FIXTURES: readonly {
  readonly name: string;
  readonly init: WebToNativeInit;
  readonly expected: Record<string, unknown>;
}[] = [
  {
    name: "palette_search_response_project",
    init: {
      requestId: "palette-search-1",
      payload: {
        case: "paletteSearchResponse",
        value: {
          query: "signal",
          items: [
            {
              kind: PaletteSearchItemKind.PROJECT,
              id: "project-1",
              title: "Signal routing",
              subtitle: "Payments",
              route: "/?workspaces=ws-1&project=signal-routing-0123456789ab",
              workspaceId: "ws-1",
              workspaceName: "Payments",
            },
          ],
        },
      },
    },
    expected: {
      requestId: "palette-search-1",
      payloadCase: "paletteSearchResponse",
      query: "signal",
      itemKind: "PALETTE_SEARCH_ITEM_KIND_PROJECT",
      itemId: "project-1",
      itemRoute: "/?workspaces=ws-1&project=signal-routing-0123456789ab",
    },
  },
  {
    name: "palette_search_response_task_label",
    init: {
      requestId: "palette-search-2",
      payload: {
        case: "paletteSearchResponse",
        value: {
          query: "checkout",
          items: [
            {
              kind: PaletteSearchItemKind.TASK,
              id: "task-39",
              title: "PAY-39 Refund flow",
              route: "/?workspaces=ws-1&task=PAY-39",
              labels: [{ name: "Checkout", color: "label-blue" }],
            },
          ],
        },
      },
    },
    expected: {
      requestId: "palette-search-2",
      payloadCase: "paletteSearchResponse",
      query: "checkout",
      itemKind: "PALETTE_SEARCH_ITEM_KIND_TASK",
      itemId: "task-39",
      itemRoute: "/?workspaces=ws-1&task=PAY-39",
      itemLabels: "Checkout label-blue",
    },
  },
];

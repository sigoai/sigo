import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { SigoShortcuts } from "sigo-native";

import { CommandPaletteOverlay } from "./CommandPaletteOverlay.tsx";
import type { PaletteQueryResultVm } from "./palette-types.ts";

/** Palette with one waiting Bot task, as `query_palette` projects it from Inbox. */
const projection: PaletteQueryResultVm = {
  placeholder: "Search or run a command",
  listLabel: "Needs you",
  chips: [],
  groups: [
    {
      id: "needs-you",
      label: "Needs you",
      rows: [
        {
          id: "inbox:bot:iris:task-ask",
          itemKind: "inbox",
          kindLabel: "Bot",
          lead: { kind: "tile", value: "I", tone: 1 },
          title: { pre: "Guardrail approval", hit: "", post: "" },
          fullTitle: "Guardrail approval",
          metaMatch: null,
          meta: "Waiting for reply · Iris",
          openCountLabel: null,
          statusDot: "attention",
          kbd: null,
          disabled: false,
          current: false,
          enterable: false,
          targetId: "task-ask",
          targetRoute: "",
          inboxTarget: {
            kind: "botTask",
            environmentId: "env-local",
            botId: "iris",
            taskId: "task-ask",
          },
          environmentId: "env-local",
          spaceId: null,
          spaceName: "Iris",
        },
      ],
    },
  ],
  defaultSelectedId: "inbox:bot:iris:task-ask",
  hintsLeft: [],
  hintsRight: [],
};

const shortcuts = await SigoShortcuts.snapshot();

mount(() => (
  <Window id="palette-bot-task" title="Palette Bot task" defaultSize={{ width: 1000, height: 700 }}>
    {() => (
      <CommandPaletteOverlay shortcuts={shortcuts} fixtureOpen fixtureProjection={projection} />
    )}
  </Window>
));

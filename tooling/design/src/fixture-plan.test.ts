import { describe, expect, test } from "vitest";

import type { Board } from "./boards.ts";
import { planFixtures } from "./fixture-plan.ts";
import type { BoardEntry } from "./manifest.ts";

const board: Board = {
  name: "ChatThread",
  file: "ChatThread.dc.html",
  title: "Component · Chat",
  group: "Shared components",
  axes: [{ name: "requestMode", options: ["keys", "options"] }],
  themes: ["dark", "light"],
  size: { width: 640, height: 620 },
};

const entry = (fixture: string): BoardEntry => ({
  board: "ChatThread",
  state: { requestMode: "keys|options" },
  platform: "desktop",
  target: { component: "apps/web/src/ui/chat-thread.tsx#ChatThread" },
  fixture,
  status: "implemented",
  deviations: [],
});

describe("fixture comparison checklist", () => {
  test("gallery records expand by state × theme into automatic comparison rows", () => {
    const rows = planFixtures([board], [entry("gallery:chat-thread")], {
      galleryOrigin: "http://127.0.0.1:4321/",
    });
    expect(rows).toHaveLength(4);
    expect(rows[0]).toEqual(
      expect.objectContaining({
        kind: "auto",
        url: "http://127.0.0.1:4321/gallery.html?entry=chat-thread&theme=dark",
        selector: '[data-gallery-state="requestMode=keys"] > div',
        theme: "dark",
        boardShot: "docs/design/export/ChatThread/requestMode-keys.dark.png",
      }),
    );
  });

  test("Gallery server address and case-type records are listed as a manual checklist", () => {
    const rows = planFixtures([board], [entry("e2e:tooling/tests/chat.spec.ts#Chat")]);
    expect(rows[0]).toEqual(
      expect.objectContaining({
        kind: "manual",
        note: 'Take a screenshot after Playwright case "Chat" passes',
        command:
          "pnpm exec playwright test --config tooling/tests/playwright.config.ts 'tooling/tests/chat.spec.ts' -g 'Chat'",
      }),
    );
    const gallery = planFixtures([board], [entry("gallery:chat-thread")]);
    expect(gallery[0]).toEqual(
      expect.objectContaining({
        kind: "manual",
        note: "Gallery page chat-thread needs the Gallery server started first (--gallery-origin)",
      }),
    );
  });
});

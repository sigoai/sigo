import { createStore } from "@sigo/state";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { expect, test, vi } from "vitest";

import { byTestID, press, render } from "../test/chat-harness.ts";
import { ComposeBody } from "./compose-sheet.tsx";

const start = vi.hoisted(() => vi.fn());
const send = vi.hoisted(() => vi.fn());
vi.mock("./start-terminal.ts", () => ({ startTerminal: start }));
vi.mock("./send-first-message.ts", () => ({ sendFirstMessage: send }));
vi.mock("../environment/relay.ts", () => ({ relayConnectionFor: () => ({}) }));
vi.mock("../chat-client.ts", () => ({ chatClientFor: () => ({ terminal: vi.fn() }) }));
vi.mock("../account/layout-edit.ts", () => ({}));
vi.mock("../terminal-drafts.ts", () => ({ terminalDrafts: {} }));
vi.mock("../terminal-chat-pictures.ts", () => ({ TERMINAL_PICTURE_LIMITS: {} }));
vi.mock("../message-pictures.tsx", () => ({ useMessagePictures: () => ({ items: [] }) }));
vi.mock("../inbox/computer-spaces-store.ts", () => ({}));
vi.mock("../inbox/space-list.ts", () => ({}));
vi.mock("../storage/preferences-storage.ts", () => ({
  composeChoiceStore: createStore(() => ({ agent: "claude", place: null })),
}));
vi.mock("../dictation/voice-dictation.ts", () => ({ useVoiceDictation: () => ({}) }));
vi.mock("../dictation/wave.tsx", () => ({}));
vi.mock("../platform/theme/themeState.ts", () => ({ useMobilePlatform: () => "ios" }));
vi.mock("../platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({}) }));
vi.mock("../ui/index.ts", () => ({ AgentMark: "AgentMark", Icon: "Icon", Spinner: "Spinner" }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Pressable: "Pressable",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => ({ fontScale: 1 }),
}));

function Field() {
  const [text, setText] = useState("Fix the test");
  return (
    <ComposeBody
      service={new URL("https://sigo.test")}
      places={[
        {
          key: "one",
          name: "Work",
          environmentId: "env",
          computer: "Mac",
          coreId: "core",
          spaceId: "space",
          index: 0,
          online: true,
        },
      ]}
      shown="one"
      text={text}
      onText={setText}
      offline={false}
      onStarted={() => {}}
    />
  );
}

test.each([
  ["Fix the test and inspect the log", "and inspect the log"],
  ["Review the changes", "Review the changes"],
])("preserves edits made while the new terminal is opening: %s", async (edited, retained) => {
  const opening = Promise.withResolvers<{
    environmentId: string;
    coreId: string;
    terminalId: string;
  }>();
  start.mockReturnValueOnce(opening.promise);
  const renderer = render(
    <QueryClientProvider client={createTestQueryClient()}>
      <Field />
    </QueryClientProvider>,
  );
  try {
    await press(renderer, "Start");
    act(() => byTestID(renderer, "compose-text").props.onChangeText(edited));
    await act(async () =>
      opening.resolve({ environmentId: "env", coreId: "core", terminalId: "t" }),
    );
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ text: "Fix the test" }));
    expect(byTestID(renderer, "compose-text").props.value).toBe(retained);
  } finally {
    act(() => renderer.unmount());
  }
});

import { useChat } from "@sigo/conversations/headless";
import { fireEvent, render, screen } from "@testing-library/react";

import { ChatComposer } from "../chat-composer.tsx";
import type { ChatDraftSlot } from "../chat-drafts.ts";
import { fakeChat, type FakeChatScript } from "./fake-chat.ts";

/** The composer of a scripted chat, with a message to write. */
export function showChatComposer(script: FakeChatScript, draftSlot: ChatDraftSlot) {
  const fake = fakeChat(script);
  function Shown({ folder }: { readonly folder: string }) {
    const { state } = useChat(fake.chat, 100);
    return (
      <ChatComposer
        chat={fake.chat}
        agentName="Claude Code"
        folder={folder}
        status={state?.status}
        target={{ kind: "message" }}
        top={undefined}
        draftSlot={draftSlot}
        searchFiles={async (query) => [{ mention: `src/${query}.ts`, name: "a.ts", dir: "src" }]}
        onBlank={() => undefined}
      />
    );
  }
  const { rerender } = render(<Shown folder="/work/app" />);
  const sent = (method: string) =>
    fake.calls.filter((call) => call.method === method).map(({ input }) => input);
  /** The terminal's program went to another folder. */
  const moveTo = (folder: string) => rerender(<Shown folder={folder} />);
  return { ...fake, sent, moveTo };
}

export const box = () => screen.getByRole("textbox", { name: "Message Claude Code" });
export const write = (value: string) =>
  fireEvent.change(box(), { target: { value, selectionStart: value.length } });
export const press = (key: string) => fireEvent.keyDown(box(), { key });
/** jsdom's File cannot read its bytes. */
export const png = () =>
  Object.assign(new File(["x"], "shot.png", { type: "image/png" }), {
    arrayBuffer: async () => new ArrayBuffer(1),
  });
export const paste = (files: readonly File[]) =>
  fireEvent.paste(box(), { clipboardData: { files, getData: () => "" } });

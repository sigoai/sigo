import type { BotDocument } from "@sigo/bots/contract";
import { act } from "react";
import { expect, it, vi } from "vitest";

import { render } from "../test/chat-harness.ts";
import { useBotDocuments } from "./use-bot-documents.ts";

vi.mock("../ui/index.ts", () => ({ useSheet: vi.fn() }));

const rules = (content: string): BotDocument =>
  ({ kind: "soul", content }) as Partial<BotDocument> as BotDocument;

/** The Rules of a Bot, whose saved text is what `onSave` made of it. */
function open(onSave = vi.fn<(content: string) => Promise<void>>(async () => undefined)) {
  let saved = "Be brief.";
  let now: ReturnType<typeof useBotDocuments> | undefined;
  function Page() {
    now = useBotDocuments([rules(saved)], async (_, content) => {
      await onSave(content);
      saved = content;
    });
    return null;
  }
  const root = render(<Page />);
  const current = () => {
    if (!now) throw new Error("Not rendered");
    return now;
  };
  return {
    onSave,
    draft: () => current().draftOf("soul"),
    notice: () => current().notice,
    /** Somebody else saves another text. */
    change: (content: string) => {
      saved = content;
      act(() => root.render(<Page />));
    },
    run: (what: (page: ReturnType<typeof useBotDocuments>) => void) =>
      act(async () => what(current())),
  };
}

it("saves what was changed when the text is left, and Undo puts the old text back", async () => {
  const page = open();
  await page.run(({ draftOf }) => draftOf("soul").leave());
  expect(page.onSave).not.toHaveBeenCalled();

  await page.run(({ draftOf }) => draftOf("soul").write("Be kind."));
  await page.run(({ draftOf }) => draftOf("soul").leave());
  expect(page.onSave).toHaveBeenLastCalledWith("Be kind.");
  expect(page.notice()).toMatchObject({ text: "Rules saved", action: { label: "Undo" } });

  await page.run(({ notice }) => notice?.action?.onPress());
  expect(page.onSave).toHaveBeenLastCalledWith("Be brief.");
  expect(page.notice()).toEqual({ text: "Undone" });
  expect(page.draft().text).toBe("Be brief.");
});

it("keeps a text that was not saved, and tries again", async () => {
  const page = open(vi.fn(async () => Promise.reject(new Error("Offline"))));
  await page.run(({ draftOf }) => draftOf("soul").write("Be kind."));
  await page.run(({ draftOf }) => draftOf("soul").leave());
  expect(page.notice()?.text).toBe("Rules not saved. Your text is still here.");
  expect(page.draft()).toMatchObject({ text: "Be kind.", saving: false });

  page.onSave.mockImplementation(async () => undefined);
  await page.run(({ notice }) => notice?.action?.onPress());
  expect(page.onSave).toHaveBeenCalledTimes(2);
  expect(page.notice()?.text).toBe("Rules saved");
});

it("keeps what is typed while it is saved, and saves that next", async () => {
  let arrive: () => void = () => undefined;
  const page = open(
    vi.fn(() => new Promise<undefined>((done) => (arrive = () => done(undefined)))),
  );
  await page.run(({ draftOf }) => draftOf("soul").write("Be kind."));
  await page.run(({ draftOf }) => draftOf("soul").leave());
  await page.run(({ draftOf }) => draftOf("soul").write("Be kind. Be quick."));
  await page.run(() => arrive());
  expect(page.draft()).toMatchObject({ text: "Be kind. Be quick.", outdated: false });
  await page.run(({ draftOf }) => draftOf("soul").leave());
  expect(page.onSave).toHaveBeenLastCalledWith("Be kind. Be quick.");
});

it("asks which text stays when somebody else saved another one", async () => {
  const page = open();
  await page.run(({ draftOf }) => draftOf("soul").write("Be kind."));
  page.change("Be exact.");
  expect(page.draft()).toMatchObject({ text: "Be kind.", outdated: true });
  await page.run(({ draftOf }) => draftOf("soul").leave());
  expect(page.onSave).not.toHaveBeenCalled();

  await page.run(({ draftOf }) => draftOf("soul").keepMine());
  expect(page.onSave).toHaveBeenLastCalledWith("Be kind.");

  await page.run(({ draftOf }) => draftOf("soul").write("Be loud."));
  page.change("Be exact.");
  await page.run(({ draftOf }) => draftOf("soul").takeNewer());
  expect(page.draft()).toMatchObject({ text: "Be exact.", outdated: false });
  expect(page.onSave).toHaveBeenCalledOnce();
});

import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { TextInputInstance } from "react-native";

import { useSheet } from "../ui/index.ts";

/** Bot home over the chat (a column beside it on iPad), and the way from it to the message field. */
export function useBotHomeSheet(tablet: boolean, setDraft: Dispatch<SetStateAction<string>>) {
  const controller = useSheet();
  const [tabletHomeOpen, setTabletHomeOpen] = useState(false);
  const [homeSettingsOpen, setHomeSettingsOpen] = useState(false);
  const messageInput = useRef<TextInputInstance>(null);
  const writeNext = useRef(false);
  const leave = () => {
    if (!tablet) controller.cancel();
  };
  return {
    tabletHomeOpen,
    setTabletHomeOpen,
    homeSettingsOpen,
    setHomeSettingsOpen,
    controller,
    messageInput,
    leave,
    async present() {
      await controller.present();
      if (!writeNext.current) return;
      writeNext.current = false;
      messageInput.current?.focus();
    },
    /** The words go to an empty message field, which has the keyboard once Bot home is gone. */
    write: (words: string) => {
      setDraft((draft) => (draft.trim() === "" ? words : draft));
      if (tablet) {
        messageInput.current?.focus();
        return;
      }
      writeNext.current = true;
      controller.cancel();
    },
  };
}

import { createContext } from "react";

/** The shell owns Bot creation and chooses the computer for the dialog. */
export const NewBotContext = createContext<(() => void) | undefined>(undefined);

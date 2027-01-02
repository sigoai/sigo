import { createContext } from "react";

/** Opens a link of what is written here inside of the app. Answers false when it leads elsewhere. */
export const ChatLinkContext = createContext<(href: string) => boolean>(() => false);

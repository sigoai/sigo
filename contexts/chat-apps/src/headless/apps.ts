import type { ChatAccount, ChatApp } from "../contract.ts";

/** What the page says about an app itself, whatever state its account is in. */
export const CHAT_APPS: Readonly<
  Record<ChatApp, { readonly label: string; readonly removed: string; readonly keeps: string }>
> = {
  telegram: {
    label: "Telegram",
    removed: "no longer answers on Telegram",
    keeps: "Telegram keeps your messages.",
  },
  lark: {
    label: "Lark",
    removed: "no longer answers in Lark",
    keeps: "Lark keeps your messages. The app stays in your Lark console.",
  },
};

/** The marks of the boards. An app without one is told by its name. */
export const CHAT_APP_GLYPHS: Readonly<
  Partial<Record<ChatApp, { readonly viewBox: string; readonly path: string }>>
> = {
  telegram: {
    viewBox: "0 0 24 24",
    path: "M12 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24ZM5 11.6l12.6-5c.6-.2 1 .1.9.8l-2 9.8c-.1.7-.6.9-1.2.5l-3.4-2.5-1.7 1.6c-.2.2-.3.3-.6.3l.3-3.6 6.5-5.7-8 5-3.5-1.1c-.5-.2-.5-.5.1-.7Z",
  },
};

/** How the account is known on its app. */
export function accountHandle(account: ChatAccount): string {
  return account.app === "telegram" ? `@${account.username}` : account.name;
}

/** The row of Settings that leads to the page: which apps there are, and whether one waits. */
export function chatAppsSummary(accounts: readonly ChatAccount[] | null | undefined): {
  readonly value: string | undefined;
  readonly needsYou: boolean;
} {
  if (!accounts) return { value: undefined, needsYou: false };
  return {
    value: accounts.map(({ app }) => CHAT_APPS[app].label).join(", ") || "None",
    needsYou: accounts.some(({ status }) => status !== "connected" && status !== "connecting"),
  };
}

import type { LarkAccount } from "./contract.ts";

/**
 * What the owner imports in the console, exactly the list of ADR-0119. The computer looks for the
 * same names, and a test in `sigo-chat-apps` compares the two.
 */
export const LARK_PERMISSIONS = [
  "im:message.p2p_msg:readonly",
  "im:message.group_at_msg:readonly",
  "im:message.group_msg",
  "im:message:readonly",
  "im:message:send_as_bot",
  "im:message:update",
  "im:message.reactions:write_only",
  "im:resource",
  "im:chat:read",
  "im:chat.members:read",
  "im:chat.members:bot_access",
] as const;

export const LARK_EVENTS = [
  "im.message.receive_v1",
  "im.chat.member.bot.added_v1",
  "im.chat.member.bot.deleted_v1",
] as const;

export const LARK_CALLBACK = "card.action.trigger";

/** Without it the Bot works, and every message in a group needs a mention. */
export const LARK_WHOLE_GROUP = "im:message.group_msg";

/** Without it Sigo cannot read what was sent while nobody listened, nor a message that somebody quotes. */
export const LARK_READ = "im:message:readonly";

/** Without it the Bot gets no picture and no file. */
export const LARK_FILES = "im:resource";

/** In the form that Permissions & Scopes imports. */
export const LARK_PERMISSIONS_IMPORT: string = JSON.stringify(
  { scopes: { tenant: LARK_PERMISSIONS, user: [] } },
  null,
  2,
);

const SITES: Readonly<Record<LarkAccount["region"], string>> = {
  lark: "https://open.larksuite.com",
  feishu: "https://open.feishu.cn",
};

/** The Developer Console, where an app is made. Lark documents this address. */
export const LARK_CONSOLE: string = `${SITES.lark}/app`;

export interface LarkPages {
  readonly app: string;
  readonly permissions: string;
  readonly events: string;
  readonly callbacks: string;
  readonly versions: string;
}

/**
 * The pages of one app. Lark documents none of these addresses; other tools use the same ones. An
 * address that no longer leads anywhere still opens the console.
 */
export function larkPages({ region, appId }: Pick<LarkAccount, "region" | "appId">): LarkPages {
  const app = `${SITES[region]}/app/${encodeURIComponent(appId)}`;
  return {
    app: `${app}/baseinfo`,
    permissions: `${app}/auth`,
    events: `${app}/event?tab=event`,
    callbacks: `${app}/event?tab=callback`,
    versions: `${app}/version`,
  };
}

/** The page of the permissions with one of them looked up, as Lark's own error messages link to it. */
export function larkPermissionPage(
  account: Pick<LarkAccount, "region" | "appId">,
  permission: string,
): string {
  const query = new URLSearchParams({ q: permission, op_from: "openapi", token_type: "tenant" });
  return `${larkPages(account).permissions}?${query}`;
}

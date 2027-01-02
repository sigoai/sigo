import { larkUrlProblem } from "../account/lark-link.ts";
import type { LarkResult } from "../account/lark-login.ts";
import type { WorkspaceJoinState } from "./workspace-join-state.ts";

/** Every reason the page can show. `offline` is anything the Service did not answer. */
const problems = {
  unavailable: larkUrlProblem,
  cancelled: "You cancelled sign-in. Try again or choose another way.",
  expired: "Your sign-in expired. Start again with Lark.",
  limited: "Too many attempts. Wait a minute and try again.",
  failed: "Lark could not sign you in. Ask the Owner to check the app, then try again.",
  sign_in_again: "Your sign-in is too old to link Lark. Sign in again the way you usually do.",
  offline: "Check your connection and try again.",
};
export type LarkPageProblem = keyof typeof problems;

export function larkProblem(code: LarkPageProblem | undefined): string | undefined {
  return code && problems[code];
}

/** A result that says why Lark did not sign the person in. Others ask something instead. */
export function resultProblem(result: LarkResult | undefined): LarkPageProblem | undefined {
  return result && result.lark in problems ? (result.lark as LarkPageProblem) : undefined;
}

interface Situation {
  name: string;
  state: WorkspaceJoinState | undefined;
  link: { name: string | undefined; account?: string | undefined } | undefined;
  remembered: string | undefined;
  enteringAddress: boolean;
  existing: boolean;
  opening: boolean;
  /** The company, once Lark named it and the person still has to choose. */
  choice: string | undefined;
  mismatch: string | undefined;
  /** The Account that already has this Lark identity. */
  conflict: string | undefined;
}

interface Copy {
  title: string;
  body: string;
}

/** The one question on the Lark sign-in page (board WebLarkLogin). */
export function larkPageCopy(page: Situation): Copy {
  if (page.enteringAddress)
    return {
      title: "Sign in with Lark",
      body: page.remembered
        ? `You last signed in to ${page.remembered}. Continue or enter another Workspace URL.`
        : "Enter the Workspace URL from Workspace settings > General or paste the sign-in link.",
    };
  if (page.choice && page.existing)
    return {
      title: "Link Lark to your account",
      body: "Sign in the way you usually do. You can then use Lark to sign in to the same account.",
    };
  if (page.choice && page.link?.account)
    return {
      title: `Link Lark to ${page.link.account}?`,
      body: `You signed in with ${page.choice} on Lark. You can then use Lark to sign in to this account.`,
    };
  if (page.choice)
    return {
      title: "New to Sigo?",
      body: `You signed in with ${page.choice} on Lark. If you already use Sigo, link Lark to keep your Bots and computers.`,
    };
  if (page.mismatch)
    return {
      title: `${page.name} is for ${page.mismatch}`,
      body: `Use your ${page.mismatch} account in Lark to join this Workspace.`,
    };
  if (page.conflict)
    return {
      title: "Lark is already linked",
      body: `This Lark account belongs to ${page.conflict}. Switch to ${page.conflict} to continue to ${page.name}.`,
    };
  if (page.link) return linkCopy(page.link, page.opening);
  return {
    title: `Join ${page.name}?`,
    body:
      page.state?.kind === "signedOut" && page.state.source === "invitation"
        ? `${page.state.inviterName} invited you to join as a ${page.state.role === "member" ? "Member" : "Guest"}. Sign in to continue.`
        : "Sign in to continue.",
  };
}

function linkCopy(link: NonNullable<Situation["link"]>, opening: boolean): Copy {
  if (link.account)
    return {
      title: link.name ? `Continue to ${link.name}` : "Continue with Lark",
      body: `You are signed in as ${link.account}. Continue with Lark to link your company account to it.`,
    };
  if (opening || !link.name)
    return { title: "Sign in with Lark", body: "Use your company account in Lark." };
  return {
    title: `Sign in to ${link.name}`,
    body: "Sign-in is not finished. Continue in Lark or choose another way.",
  };
}

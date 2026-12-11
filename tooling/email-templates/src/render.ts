import { render } from "@react-email/render";
import { createElement } from "react";

import {
  BaseEmailAction,
  BaseEmailFooter,
  BaseEmailParagraph,
  BaseEmailShell,
} from "./base-email.tsx";
import { WorkspaceInvitationEmail } from "./workspace-invitation-email.tsx";

export const BASE_EMAIL_TARGET = "contexts/notifications/src/email/templates.generated.ts";

/**
 * Named placeholders emitted into the compiled HTML and plain-text templates. Runtime substitution replaces them in
 * a single pass (HTML-escaped for HTML, raw for text, validated http/https URLs for action links).
 */
export const EMAIL_PLACEHOLDERS = {
  preview: "{{PREVIEW}}",
  heading: "{{HEADING}}",
  paragraphs: "{{PARAGRAPHS}}",
  paragraphText: "{{PARAGRAPH_TEXT}}",
  action: "{{ACTION}}",
  actionLabel: "{{ACTION_LABEL}}",
  actionUrl: "{{ACTION_URL}}",
  footer: "{{FOOTER}}",
  footerText: "{{FOOTER_TEXT}}",
} as const;

export const WORKSPACE_INVITATION_PLACEHOLDERS = {
  workspaceName: "{{WORKSPACE_NAME}}",
  inviterName: "{{INVITER_NAME}}",
  roleLabel: "{{ROLE_LABEL}}",
  invitedEmail: "{{INVITED_EMAIL}}",
  joinUrl: "{{JOIN_URL}}",
} as const;

const SENTINEL_URL = "https://placeholder.sigo.invalid/action-url";

const DOCTYPE_PREFIX = /^<!DOCTYPE[^>]*>\s*/i;
const REACT_BOUNDARY_COMMENTS = /<!--\/?\$-->/g;

function cleanFragmentHtml(html: string): string {
  return html.replace(DOCTYPE_PREFIX, "").replaceAll(REACT_BOUNDARY_COMMENTS, "").trim();
}

export interface CompiledBaseEmailTemplates {
  readonly htmlDocument: string;
  readonly htmlParagraph: string;
  readonly htmlAction: string;
  readonly htmlFooter: string;
  readonly textDocument: string;
  readonly textParagraph: string;
  readonly textAction: string;
  readonly textFooter: string;
}

export async function renderBaseEmailTemplates(): Promise<CompiledBaseEmailTemplates> {
  const shell = createElement(BaseEmailShell, {
    preview: EMAIL_PLACEHOLDERS.preview,
    heading: EMAIL_PLACEHOLDERS.heading,
    paragraphsSlot: EMAIL_PLACEHOLDERS.paragraphs,
    actionSlot: EMAIL_PLACEHOLDERS.action,
    footerSlot: EMAIL_PLACEHOLDERS.footer,
  });
  const paragraph = createElement(BaseEmailParagraph, {
    text: EMAIL_PLACEHOLDERS.paragraphText,
  });
  const action = createElement(BaseEmailAction, {
    label: EMAIL_PLACEHOLDERS.actionLabel,
    url: SENTINEL_URL,
  });
  const footer = createElement(BaseEmailFooter, {
    text: EMAIL_PLACEHOLDERS.footerText,
  });

  const [
    htmlDocument,
    rawHtmlParagraph,
    rawHtmlAction,
    rawHtmlFooter,
    textDocument,
    textParagraph,
    rawTextAction,
    textFooter,
  ] = await Promise.all([
    render(shell),
    render(paragraph),
    render(action),
    render(footer),
    render(shell, { plainText: true }),
    render(paragraph, { plainText: true }),
    render(action, { plainText: true }),
    render(footer, { plainText: true }),
  ]);

  const htmlParagraph = cleanFragmentHtml(rawHtmlParagraph);
  const htmlAction = cleanFragmentHtml(rawHtmlAction).replaceAll(
    SENTINEL_URL,
    EMAIL_PLACEHOLDERS.actionUrl,
  );
  const htmlFooter = cleanFragmentHtml(rawHtmlFooter);
  const textAction = rawTextAction.replaceAll(SENTINEL_URL, EMAIL_PLACEHOLDERS.actionUrl);

  return {
    htmlDocument,
    htmlParagraph,
    htmlAction,
    htmlFooter,
    textDocument,
    textParagraph,
    textAction,
    textFooter,
  };
}

export interface CompiledWorkspaceInvitationTemplates {
  readonly htmlDocument: string;
  readonly textDocument: string;
}

export async function renderWorkspaceInvitationTemplates(): Promise<CompiledWorkspaceInvitationTemplates> {
  const email = createElement(WorkspaceInvitationEmail, {
    workspaceName: WORKSPACE_INVITATION_PLACEHOLDERS.workspaceName,
    inviterName: WORKSPACE_INVITATION_PLACEHOLDERS.inviterName,
    roleLabel: WORKSPACE_INVITATION_PLACEHOLDERS.roleLabel,
    invitedEmail: WORKSPACE_INVITATION_PLACEHOLDERS.invitedEmail,
    joinUrl: SENTINEL_URL,
  });

  const [rawHtml, rawText] = await Promise.all([
    render(email),
    render(email, {
      plainText: true,
      htmlToTextOptions: {
        selectors: [{ selector: "h1", options: { uppercase: false } }],
      },
    }),
  ]);

  return {
    htmlDocument: rawHtml.replaceAll(SENTINEL_URL, WORKSPACE_INVITATION_PLACEHOLDERS.joinUrl),
    textDocument: rawText.replaceAll(SENTINEL_URL, WORKSPACE_INVITATION_PLACEHOLDERS.joinUrl),
  };
}

export async function renderGeneratedModule(): Promise<string> {
  const [compiled, workspaceInvitation] = await Promise.all([
    renderBaseEmailTemplates(),
    renderWorkspaceInvitationTemplates(),
  ]);
  const entries = (Object.entries(compiled) as [keyof CompiledBaseEmailTemplates, string][])
    .map(([key, value]) => `  ${key}: ${JSON.stringify(value)},`)
    .join("\n");
  const invitationEntries = (
    Object.entries(workspaceInvitation) as [keyof CompiledWorkspaceInvitationTemplates, string][]
  )
    .map(([key, value]) => `  ${key}: ${JSON.stringify(value)},`)
    .join("\n");

  return [
    "// Generated by `pnpm email:generate` from `tooling/email-templates/src/*.tsx`. Do not edit by hand.",
    "",
    "export interface BaseEmailTemplates {",
    "  readonly htmlDocument: string;",
    "  readonly htmlParagraph: string;",
    "  readonly htmlAction: string;",
    "  readonly htmlFooter: string;",
    "  readonly textDocument: string;",
    "  readonly textParagraph: string;",
    "  readonly textAction: string;",
    "  readonly textFooter: string;",
    "}",
    "",
    "export const BASE_EMAIL_TEMPLATES: BaseEmailTemplates = {",
    entries,
    "};",
    "",
    "export interface WorkspaceInvitationEmailTemplates {",
    "  readonly htmlDocument: string;",
    "  readonly textDocument: string;",
    "}",
    "",
    "export const WORKSPACE_INVITATION_EMAIL_TEMPLATES: WorkspaceInvitationEmailTemplates = {",
    invitationEntries,
    "};",
    "",
  ].join("\n");
}

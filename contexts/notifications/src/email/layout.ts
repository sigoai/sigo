import {
  BASE_EMAIL_TEMPLATES,
  WORKSPACE_INVITATION_EMAIL_TEMPLATES,
} from "./templates.generated.ts";

export interface BaseEmailAction {
  readonly label: string;
  readonly url: string;
}

export interface BaseEmailContent {
  readonly preview: string;
  readonly heading: string;
  readonly paragraphs: readonly string[];
  readonly action?: BaseEmailAction;
  readonly footer?: string;
}

export interface RenderedEmail {
  readonly html: string;
  readonly text: string;
}

const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#x27;",
};

const PLACEHOLDER_PATTERN = /\{\{([A-Z0-9_]+)\}\}/g;
// oxlint-disable-next-line eslint/no-control-regex -- intentionally rejects ASCII control characters in action URLs.
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

function escapeHtml(value: string): string {
  return value.replaceAll(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char] ?? char);
}

function validateActionUrl(rawUrl: string): string {
  if (CONTROL_CHAR_PATTERN.test(rawUrl)) {
    throw new Error("Invalid email action URL: control characters are not allowed.");
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid email action URL: expected an absolute http or https URL.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Invalid email action URL: unsupported protocol ${parsed.protocol}`);
  }
  return parsed.href;
}

function substitute(template: string, values: Readonly<Record<string, string>>): string {
  return template.replaceAll(PLACEHOLDER_PATTERN, (match, key: string) =>
    Object.hasOwn(values, key) ? (values[key] ?? "") : match,
  );
}

/**
 * Renders the Sigo base email layout into HTML and plain text using the precompiled React Email templates.
 * Runtime code performs single-pass placeholder substitution only (HTML-escaped for HTML, raw for text,
 * http/https validated for action URLs) so Worker bundles stay free of React.
 */
export function renderBaseEmail(content: BaseEmailContent): RenderedEmail {
  const validatedActionUrl = content.action ? validateActionUrl(content.action.url) : undefined;

  const htmlParagraphs = content.paragraphs
    .map((paragraph) =>
      substitute(BASE_EMAIL_TEMPLATES.htmlParagraph, {
        PARAGRAPH_TEXT: escapeHtml(paragraph),
      }),
    )
    .join("");

  const htmlAction =
    content.action && validatedActionUrl
      ? substitute(BASE_EMAIL_TEMPLATES.htmlAction, {
          ACTION_LABEL: escapeHtml(content.action.label),
          ACTION_URL: escapeHtml(validatedActionUrl),
        })
      : "";

  const htmlFooter = content.footer
    ? substitute(BASE_EMAIL_TEMPLATES.htmlFooter, {
        FOOTER_TEXT: escapeHtml(content.footer),
      })
    : "";

  const html = substitute(BASE_EMAIL_TEMPLATES.htmlDocument, {
    PREVIEW: escapeHtml(content.preview),
    HEADING: escapeHtml(content.heading),
    PARAGRAPHS: htmlParagraphs,
    ACTION: htmlAction,
    FOOTER: htmlFooter,
  });

  const textParagraphs = content.paragraphs
    .map((paragraph) =>
      substitute(BASE_EMAIL_TEMPLATES.textParagraph, {
        PARAGRAPH_TEXT: paragraph,
      }),
    )
    .join("\n\n");

  const textAction =
    content.action && validatedActionUrl
      ? substitute(BASE_EMAIL_TEMPLATES.textAction, {
          ACTION_LABEL: content.action.label,
          ACTION_URL: validatedActionUrl,
        })
      : "";

  const textFooter = content.footer
    ? substitute(BASE_EMAIL_TEMPLATES.textFooter, {
        FOOTER_TEXT: content.footer,
      })
    : "";

  const text = substitute(BASE_EMAIL_TEMPLATES.textDocument, {
    HEADING: content.heading,
    PARAGRAPHS: textParagraphs,
    ACTION: textAction,
    FOOTER: textFooter,
  })
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim();

  return { html, text };
}

export interface WorkspaceInvitationEmailContent {
  readonly workspaceName: string;
  readonly inviterName: string;
  readonly roleLabel: "Member" | "Guest";
  readonly invitedEmail: string;
  readonly joinUrl: string;
}

export interface RenderedWorkspaceInvitationEmail extends RenderedEmail {
  readonly subject: string;
}

/**
 * Renders the Workspace invitation email (ADR-0052, SIGO-583) from the precompiled React Email template.
 * Escapes all values in HTML and validates the join URL scheme so Worker bundles remain React-free.
 */
export function renderWorkspaceInvitationEmail(
  content: WorkspaceInvitationEmailContent,
): RenderedWorkspaceInvitationEmail {
  const validatedJoinUrl = validateActionUrl(content.joinUrl);
  const subject = `${content.inviterName} invited you to join ${content.workspaceName} on Sigo`;

  const html = substitute(WORKSPACE_INVITATION_EMAIL_TEMPLATES.htmlDocument, {
    WORKSPACE_NAME: escapeHtml(content.workspaceName),
    INVITER_NAME: escapeHtml(content.inviterName),
    ROLE_LABEL: escapeHtml(content.roleLabel),
    INVITED_EMAIL: escapeHtml(content.invitedEmail),
    JOIN_URL: escapeHtml(validatedJoinUrl),
  });

  const text = substitute(WORKSPACE_INVITATION_EMAIL_TEMPLATES.textDocument, {
    WORKSPACE_NAME: content.workspaceName,
    INVITER_NAME: content.inviterName,
    ROLE_LABEL: content.roleLabel,
    INVITED_EMAIL: content.invitedEmail,
    JOIN_URL: validatedJoinUrl,
  })
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim();

  return { subject, html, text };
}

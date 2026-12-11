import { z } from "zod";

export {
  renderBaseEmail,
  renderWorkspaceInvitationEmail,
  type BaseEmailAction,
  type BaseEmailContent,
  type RenderedEmail,
  type RenderedWorkspaceInvitationEmail,
  type WorkspaceInvitationEmailContent,
} from "./email/layout.ts";

/**
 * Outgoing email channel (ADR-0052). Invitation, Access request, and other notification emails go through the
 * `EmailSender` port so the official Service (Cloudflare Email Service), self-hosting (no-op), and tests (recording)
 * swap implementations without touching callers.
 */
export interface OutgoingEmail {
  /** A single recipient address. */
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  /** Account that caused the email, for the per-initiator rate limit; omit for system emails. */
  readonly initiator?: string;
}

/**
 * What happened to one email: `skipped` when the Service has no email delivery configured, `rate_limited` when an
 * abuse limit refused it, `failed` when the provider rejected it. Callers decide whether to surface anything but a send.
 */
export type EmailDelivery =
  | { readonly status: "sent"; readonly messageId: string }
  | { readonly status: "skipped" }
  | { readonly status: "rate_limited" }
  | { readonly status: "failed" };

export interface EmailSender {
  send(email: OutgoingEmail): Promise<EmailDelivery>;
}

/** Self-hosted and unconfigured Services: emails are dropped, so only in-app paths (Inbox, links) remain. */
export class NoopEmailSender implements EmailSender {
  send(_email: OutgoingEmail): Promise<EmailDelivery> {
    return Promise.resolve({ status: "skipped" });
  }
}

/** One email the recording sender captured, with the links of its HTML body in document order. */
export interface RecordedEmail extends OutgoingEmail {
  readonly links: readonly string[];
}

const HTML_ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#x27;": "'",
  "&#39;": "'",
};

function linksOf(html: string): string[] {
  return [...html.matchAll(/\bhref="([^"]*)"/g)].map(([, href = ""]) =>
    href.replaceAll(/&(?:amp|lt|gt|quot|#x27|#39);/g, (entity) => HTML_ENTITIES[entity] ?? entity),
  );
}

/** Test double: keeps every email in memory so API tests can assert recipients and follow emailed links. */
export class RecordingEmailSender implements EmailSender {
  readonly sent: RecordedEmail[] = [];

  send(email: OutgoingEmail): Promise<EmailDelivery> {
    this.sent.push({ ...email, links: linksOf(email.html) });
    return Promise.resolve({ status: "sent", messageId: `recorded-${this.sent.length}` });
  }
}

/** The structural slice of the Workers `send_email` binding this context uses (Cloudflare Email Service). */
export interface CloudflareEmailBinding {
  send(message: {
    from: { email: string; name: string };
    to: string;
    subject: string;
    html: string;
    text: string;
  }): Promise<{ messageId: string }>;
}

export interface EmailFrom {
  readonly email: string;
  readonly name: string;
}

/** Official Service: Cloudflare Email Service through the Worker binding; no API key lives in the Worker. */
export class CloudflareEmailSender implements EmailSender {
  readonly #binding: CloudflareEmailBinding;
  readonly #from: EmailFrom;

  constructor(binding: CloudflareEmailBinding, from: EmailFrom) {
    this.#binding = binding;
    this.#from = from;
  }

  async send(email: OutgoingEmail): Promise<EmailDelivery> {
    try {
      const { messageId } = await this.#binding.send({
        from: { email: this.#from.email, name: this.#from.name },
        to: email.to,
        subject: email.subject,
        html: email.html,
        text: email.text,
      });
      return { status: "sent", messageId };
    } catch (error) {
      // Binding errors carry provider codes (unverified sender, suppressed recipient); log the code, never the address.
      console.error("Email send failed", error instanceof Error ? error.message : "unknown error");
      return { status: "failed" };
    }
  }
}

/** Display name on every email the Service sends. */
export const EMAIL_FROM_NAME = "Sigo";

/** Worker configuration that selects the sender: the `EMAIL` send_email binding plus the onboarded from address. */
export interface EmailEnv {
  EMAIL?: CloudflareEmailBinding;
  SIGO_EMAIL_FROM?: string;
}

const fromAddressSchema = z.email();

/**
 * Picks Cloudflare Email Service when both the binding and a valid from address are configured, and the no-op sender
 * otherwise, so a Service without email still starts and serves every other route.
 */
export function selectEmailSender(env: EmailEnv): EmailSender {
  const from = fromAddressSchema.safeParse(env.SIGO_EMAIL_FROM?.trim());
  if (!env.EMAIL || !from.success) return new NoopEmailSender();
  return new CloudflareEmailSender(env.EMAIL, { email: from.data, name: EMAIL_FROM_NAME });
}

/** The structural slice of the Workers Rate Limiting binding (`ratelimits` in wrangler.jsonc). */
export interface EmailRateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/**
 * Key prefixes for the abuse limit: every email counts against its recipient (no mailbox gets flooded) and, when
 * known, against the account that triggered it (no account sprays invitations). The limit itself is configured on
 * the `EMAIL_RATE_LIMITER` binding.
 */
export const EMAIL_RATE_LIMIT_KEYS = {
  recipient: "email:to:",
  initiator: "email:by:",
} as const;

class RateLimitedEmailSender implements EmailSender {
  readonly #inner: EmailSender;
  readonly #limiter: EmailRateLimiter;

  constructor(inner: EmailSender, limiter: EmailRateLimiter) {
    this.#inner = inner;
    this.#limiter = limiter;
  }

  async send(email: OutgoingEmail): Promise<EmailDelivery> {
    const keys = [`${EMAIL_RATE_LIMIT_KEYS.recipient}${email.to.trim().toLowerCase()}`];
    if (email.initiator) keys.push(`${EMAIL_RATE_LIMIT_KEYS.initiator}${email.initiator}`);
    for (const key of keys) {
      if (!(await this.#limiter.limit({ key })).success) return { status: "rate_limited" };
    }
    return this.#inner.send(email);
  }
}

/** Applies the abuse limit in front of `sender`; without a limiter binding the sender is returned unchanged. */
export function rateLimitEmails(
  sender: EmailSender,
  limiter: EmailRateLimiter | undefined,
): EmailSender {
  return limiter ? new RateLimitedEmailSender(sender, limiter) : sender;
}

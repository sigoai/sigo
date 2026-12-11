import { describe, expect, it } from "vitest";

import {
  CloudflareEmailSender,
  EMAIL_RATE_LIMIT_KEYS,
  NoopEmailSender,
  RecordingEmailSender,
  rateLimitEmails,
  renderBaseEmail,
  renderWorkspaceInvitationEmail,
  selectEmailSender,
  type CloudflareEmailBinding,
  type EmailRateLimiter,
  type OutgoingEmail,
} from "./email.ts";

const SAMPLE: OutgoingEmail = {
  to: "ada@example.com",
  subject: "You're invited to Research",
  html: '<p>Join <a href="https://sigo.sh/join/abc">Research</a></p>',
  text: "Join Research: https://sigo.sh/join/abc",
};

function recordingBinding(result: { messageId: string } = { messageId: "msg-1" }) {
  const calls: unknown[] = [];
  const binding: CloudflareEmailBinding = {
    send: (message) => {
      calls.push(message);
      return Promise.resolve(result);
    },
  };
  return { binding, calls };
}

describe("renderBaseEmail", () => {
  it("renders the brand header, body, primary action, and footer as HTML and plain text", () => {
    const email = renderBaseEmail({
      preview: "Grace invited you to Research",
      heading: "Join Research on Sigo",
      paragraphs: [
        "Grace invited you to join the Research Workspace.",
        "This invitation expires in 7 days.",
      ],
      action: { label: "Accept invitation", url: "https://sigo.sh/join/abc?x=1&y=2" },
      footer: "You received this email because someone invited ada@example.com.",
    });

    expect(email.html).toMatch(/^<!DOCTYPE html/i);
    expect(email.html).toContain("Sigo");
    expect(email.html).toContain("Grace invited you to Research");
    expect(email.html).toContain("Join Research on Sigo");
    expect(email.html).toContain("Grace invited you to join the Research Workspace.");
    expect(email.html).toContain("This invitation expires in 7 days.");
    expect(email.html).toContain('href="https://sigo.sh/join/abc?x=1&amp;y=2"');
    expect(email.html).toContain("Accept invitation");
    expect(email.html).toContain("You received this email because someone invited");
    expect(email.html).not.toMatch(/\{\{[A-Z0-9_]+\}\}/);

    expect(email.text).not.toContain("<");
    expect(email.text).toContain("Sigo");
    expect(email.text).toContain("Join Research on Sigo");
    expect(email.text).toContain("Grace invited you to join the Research Workspace.");
    expect(email.text).toContain("This invitation expires in 7 days.");
    expect(email.text).toContain("Accept invitation");
    expect(email.text).toContain("https://sigo.sh/join/abc?x=1&y=2");
    expect(email.text).toContain("You received this email because someone invited");
    expect(email.text).not.toMatch(/\{\{[A-Z0-9_]+\}\}/);
  });

  it("omits action and footer cleanly when they are not provided", () => {
    const email = renderBaseEmail({
      preview: "Preview",
      heading: "Notice",
      paragraphs: ["Something happened."],
    });

    expect(email.html).not.toContain("<a ");
    expect(email.html).not.toContain("<hr");
    expect(email.html).not.toMatch(/\{\{[A-Z0-9_]+\}\}/);
    expect(email.text).toContain("Notice");
    expect(email.text).toContain("Something happened.");
    expect(email.text).not.toContain("---");
    expect(email.text).not.toMatch(/\{\{[A-Z0-9_]+\}\}/);
  });

  it("escapes user-provided text in HTML while keeping raw text in plain text", () => {
    const email = renderBaseEmail({
      preview: 'Preview "quoted" & <tag>',
      heading: "<script>alert(1)</script>",
      paragraphs: [`<b>bold</b> & 'single' "$&"`],
      footer: "Footer <img src=x>",
    });

    expect(email.html).not.toContain("<script>");
    expect(email.html).not.toContain("<b>bold</b>");
    expect(email.html).not.toContain("<img ");
    expect(email.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(email.html).toContain(
      "&lt;b&gt;bold&lt;/b&gt; &amp; &#x27;single&#x27; &quot;$&amp;&quot;",
    );
    expect(email.html).toContain("&lt;img src=x&gt;");

    expect(email.text).toContain("<script>alert(1)</script>");
    expect(email.text).toContain(`<b>bold</b> & 'single' "$&"`);
    expect(email.text).toContain("Footer <img src=x>");
  });

  it("does not re-expand placeholder tokens present in user-provided values", () => {
    const email = renderBaseEmail({
      preview: "Preview {{HEADING}}",
      heading: "Heading {{ACTION}} {{FOOTER}}",
      paragraphs: ["Body {{PARAGRAPHS}} {{ACTION_URL}}"],
      action: { label: "Open {{FOOTER_TEXT}}", url: "https://sigo.sh/join/abc" },
      footer: "Footer {{HEADING}}",
    });

    expect(email.html).toContain("Heading {{ACTION}} {{FOOTER}}");
    expect(email.html).toContain("Body {{PARAGRAPHS}} {{ACTION_URL}}");
    expect(email.html).toContain("Open {{FOOTER_TEXT}}");
    expect(email.text).toContain("Heading {{ACTION}} {{FOOTER}}");
    expect(email.text).toContain("Body {{PARAGRAPHS}} {{ACTION_URL}}");
  });

  it.each([
    ["javascript scheme", "javascript:alert(1)"],
    ["data URI", "data:text/html,<script>alert(1)</script>"],
    ["file URI", "file:///etc/passwd"],
    ["relative path", "/join/abc"],
    ["empty string", ""],
    ["malformed URL", "not a url"],
  ])("rejects an invalid action URL (%s)", (_label, url) => {
    expect(() =>
      renderBaseEmail({
        preview: "Preview",
        heading: "Heading",
        paragraphs: ["Body"],
        action: { label: "Open", url },
      }),
    ).toThrow(/action URL/i);
  });
});

describe("renderWorkspaceInvitationEmail", () => {
  it("renders the Workspace name, inviter, role, join button, and 7-day expiry footer", () => {
    const email = renderWorkspaceInvitationEmail({
      workspaceName: "Payments",
      inviterName: "Leen",
      roleLabel: "Member",
      invitedEmail: "mei@example.com",
      joinUrl: "https://sigo.sh/join/tok-123?service=https%3A%2F%2Fapi.sigo.sh",
    });

    expect(email.subject).toBe("Leen invited you to join Payments on Sigo");
    expect(email.html).toContain("Leen invited you to join Payments as a Member");
    expect(email.html).toContain("Join Payments");
    expect(email.html).toContain(
      'href="https://sigo.sh/join/tok-123?service=https%3A%2F%2Fapi.sigo.sh"',
    );
    expect(email.html).toContain("mei@example.com");
    expect(email.html).toContain("7 days");
    expect(email.html).not.toMatch(/\{\{[A-Z0-9_]+\}\}/);

    expect(email.text).toContain("Leen invited you to join Payments as a Member");
    expect(email.text).toContain("Join Payments");
    expect(email.text).toContain("https://sigo.sh/join/tok-123?service=https%3A%2F%2Fapi.sigo.sh");
    expect(email.text).toContain("mei@example.com");
    expect(email.text).not.toMatch(/\{\{[A-Z0-9_]+\}\}/);
  });

  it("escapes user-controlled values and rejects non-http join URLs", () => {
    const email = renderWorkspaceInvitationEmail({
      workspaceName: "<b>Pay</b>",
      inviterName: "Leen & Co",
      roleLabel: "Guest",
      invitedEmail: "mei@example.com",
      joinUrl: "https://sigo.sh/join/tok",
    });
    expect(email.html).not.toContain("<b>Pay</b>");
    expect(email.html).toContain("&lt;b&gt;Pay&lt;/b&gt;");
    expect(email.html).toContain("Leen &amp; Co");

    expect(() =>
      renderWorkspaceInvitationEmail({
        workspaceName: "Payments",
        inviterName: "Leen",
        roleLabel: "Member",
        invitedEmail: "mei@example.com",
        joinUrl: "javascript:alert(1)",
      }),
    ).toThrow(/action URL/i);
  });
});

describe("RecordingEmailSender", () => {
  it("records recipient, subject, bodies, and the links found in the HTML body", async () => {
    const sender = new RecordingEmailSender();
    await expect(sender.send(SAMPLE)).resolves.toEqual({
      status: "sent",
      messageId: "recorded-1",
    });
    expect(sender.sent).toEqual([{ ...SAMPLE, links: ["https://sigo.sh/join/abc"] }]);
  });

  it("decodes HTML entities in recorded links", async () => {
    const sender = new RecordingEmailSender();
    await sender.send({ ...SAMPLE, html: '<a href="https://sigo.sh/a?x=1&amp;y=2">Open</a>' });
    expect(sender.sent[0]?.links).toEqual(["https://sigo.sh/a?x=1&y=2"]);
  });
});

describe("NoopEmailSender", () => {
  it("skips delivery without failing", async () => {
    await expect(new NoopEmailSender().send(SAMPLE)).resolves.toEqual({ status: "skipped" });
  });
});

describe("CloudflareEmailSender", () => {
  it("sends through the Worker binding with the configured from address", async () => {
    const { binding, calls } = recordingBinding();
    const sender = new CloudflareEmailSender(binding, { email: "noreply@sigo.sh", name: "Sigo" });
    await expect(sender.send(SAMPLE)).resolves.toEqual({ status: "sent", messageId: "msg-1" });
    expect(calls).toEqual([
      {
        from: { email: "noreply@sigo.sh", name: "Sigo" },
        to: "ada@example.com",
        subject: "You're invited to Research",
        html: SAMPLE.html,
        text: SAMPLE.text,
      },
    ]);
  });

  it("reports a failed send as a typed failure instead of throwing", async () => {
    const binding: CloudflareEmailBinding = {
      send: () => Promise.reject(new Error("E_SENDER_NOT_VERIFIED")),
    };
    const sender = new CloudflareEmailSender(binding, { email: "noreply@sigo.sh", name: "Sigo" });
    await expect(sender.send(SAMPLE)).resolves.toEqual({ status: "failed" });
  });
});

describe("selectEmailSender", () => {
  it("uses Cloudflare Email Service when the binding and from address are configured", async () => {
    const { binding, calls } = recordingBinding();
    const sender = selectEmailSender({ EMAIL: binding, SIGO_EMAIL_FROM: "noreply@sigo.sh" });
    expect(sender).toBeInstanceOf(CloudflareEmailSender);
    await sender.send(SAMPLE);
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["nothing configured", {}],
    ["no from address", { EMAIL: recordingBinding().binding }],
    ["a blank from address", { EMAIL: recordingBinding().binding, SIGO_EMAIL_FROM: "  " }],
    ["an invalid from address", { EMAIL: recordingBinding().binding, SIGO_EMAIL_FROM: "sigo" }],
    ["no binding", { SIGO_EMAIL_FROM: "noreply@sigo.sh" }],
  ])("falls back to the no-op sender with %s", (_label, env) => {
    expect(selectEmailSender(env)).toBeInstanceOf(NoopEmailSender);
  });
});

describe("rateLimitEmails", () => {
  function limiter(allowed: (key: string) => boolean) {
    const keys: string[] = [];
    const port: EmailRateLimiter = {
      limit: ({ key }) => {
        keys.push(key);
        return Promise.resolve({ success: allowed(key) });
      },
    };
    return { port, keys };
  }

  it("sends while the recipient and the initiating account are within the limit", async () => {
    const inner = new RecordingEmailSender();
    const { port, keys } = limiter(() => true);
    const sender = rateLimitEmails(inner, port);
    await expect(
      sender.send({ ...SAMPLE, to: "Ada@Example.com", initiator: "acc-1" }),
    ).resolves.toMatchObject({ status: "sent" });
    expect(keys).toEqual([
      `${EMAIL_RATE_LIMIT_KEYS.recipient}ada@example.com`,
      `${EMAIL_RATE_LIMIT_KEYS.initiator}acc-1`,
    ]);
    expect(inner.sent).toHaveLength(1);
  });

  it("refuses without sending once the recipient is over the limit", async () => {
    const inner = new RecordingEmailSender();
    const { port } = limiter((key) => !key.startsWith(EMAIL_RATE_LIMIT_KEYS.recipient));
    await expect(rateLimitEmails(inner, port).send(SAMPLE)).resolves.toEqual({
      status: "rate_limited",
    });
    expect(inner.sent).toHaveLength(0);
  });

  it("refuses without sending once the initiating account is over the limit", async () => {
    const inner = new RecordingEmailSender();
    const { port } = limiter((key) => !key.startsWith(EMAIL_RATE_LIMIT_KEYS.initiator));
    await expect(
      rateLimitEmails(inner, port).send({ ...SAMPLE, initiator: "acc-1" }),
    ).resolves.toEqual({ status: "rate_limited" });
    expect(inner.sent).toHaveLength(0);
  });

  it("passes through unchanged when no limiter is configured", () => {
    const inner = new RecordingEmailSender();
    expect(rateLimitEmails(inner, undefined)).toBe(inner);
  });
});

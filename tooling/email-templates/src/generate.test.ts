import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  BASE_EMAIL_TARGET,
  EMAIL_PLACEHOLDERS,
  renderBaseEmailTemplates,
  renderGeneratedModule,
  renderWorkspaceInvitationTemplates,
  WORKSPACE_INVITATION_PLACEHOLDERS,
} from "./render.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

describe("email-templates codegen", () => {
  it("renders React Email layout into HTML and plain-text templates with named placeholders", async () => {
    const compiled = await renderBaseEmailTemplates();

    expect(compiled.htmlDocument).toMatch(/^<!DOCTYPE html/i);
    expect(compiled.htmlDocument).toContain("Sigo");
    expect(compiled.htmlDocument).toContain(EMAIL_PLACEHOLDERS.preview);
    expect(compiled.htmlDocument).toContain(EMAIL_PLACEHOLDERS.heading);
    expect(compiled.htmlDocument).toContain(EMAIL_PLACEHOLDERS.paragraphs);
    expect(compiled.htmlDocument).toContain(EMAIL_PLACEHOLDERS.action);
    expect(compiled.htmlDocument).toContain(EMAIL_PLACEHOLDERS.footer);
    expect(compiled.htmlParagraph).toContain(EMAIL_PLACEHOLDERS.paragraphText);
    expect(compiled.htmlAction).toContain(`href="${EMAIL_PLACEHOLDERS.actionUrl}"`);
    expect(compiled.htmlAction).toContain(EMAIL_PLACEHOLDERS.actionLabel);
    expect(compiled.htmlFooter).toContain(EMAIL_PLACEHOLDERS.footerText);

    expect(compiled.textDocument).toContain("Sigo");
    expect(compiled.textDocument).toContain(EMAIL_PLACEHOLDERS.heading);
    expect(compiled.textDocument).toContain(EMAIL_PLACEHOLDERS.paragraphs);
    expect(compiled.textDocument).toContain(EMAIL_PLACEHOLDERS.action);
    expect(compiled.textDocument).toContain(EMAIL_PLACEHOLDERS.footer);
    expect(compiled.textParagraph).toBe(EMAIL_PLACEHOLDERS.paragraphText);
    expect(compiled.textAction).toContain(EMAIL_PLACEHOLDERS.actionLabel);
    expect(compiled.textAction).toContain(EMAIL_PLACEHOLDERS.actionUrl);
    expect(compiled.textFooter).toContain(EMAIL_PLACEHOLDERS.footerText);

    // Sentinel URL used during React Email rendering must never leak into output.
    for (const value of Object.values(compiled)) {
      expect(value).not.toContain("placeholder.sigo.invalid");
    }
  });

  it("renders the Workspace invitation template with Workspace, inviter, role, email, and join URL placeholders", async () => {
    const compiled = await renderWorkspaceInvitationTemplates();
    for (const placeholder of Object.values(WORKSPACE_INVITATION_PLACEHOLDERS)) {
      expect(compiled.htmlDocument).toContain(placeholder);
      expect(compiled.textDocument).toContain(placeholder);
    }
    expect(compiled.htmlDocument).toContain(`href="${WORKSPACE_INVITATION_PLACEHOLDERS.joinUrl}"`);
    expect(compiled.htmlDocument).not.toContain("placeholder.sigo.invalid");
    expect(compiled.textDocument).not.toContain("placeholder.sigo.invalid");
  });

  it("matches the committed generated artifact deterministically with no React imports", async () => {
    const [first, second] = await Promise.all([renderGeneratedModule(), renderGeneratedModule()]);
    expect(first).toBe(second);
    expect(first).not.toMatch(/\bfrom\s+["']react/);
    expect(first).not.toMatch(/@react-email/);

    const committed = readFileSync(join(repoRoot, BASE_EMAIL_TARGET), "utf8");
    expect(committed).toBe(first);
  });
});

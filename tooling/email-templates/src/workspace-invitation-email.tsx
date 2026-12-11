import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Preview,
  Section,
  Text,
} from "@react-email/components";
import type { ReactElement } from "react";

import { emailStyles } from "./base-email.tsx";

export interface WorkspaceInvitationEmailProps {
  readonly workspaceName: string;
  readonly inviterName: string;
  readonly roleLabel: string;
  readonly invitedEmail: string;
  readonly joinUrl: string;
}

/**
 * Workspace invitation email template (ADR-0052, SIGO-583): Workspace name, inviter, role, disclosure, join button, and
 * 7-day expiry footer. Compiled at build time into `contexts/notifications/src/email/templates.generated.ts`.
 */
export function WorkspaceInvitationEmail({
  workspaceName,
  inviterName,
  roleLabel,
  invitedEmail,
  joinUrl,
}: WorkspaceInvitationEmailProps): ReactElement {
  return (
    <Html lang="en">
      <Head />
      <Preview>{`${inviterName} invited you to join ${workspaceName} as a ${roleLabel}`}</Preview>
      <Body style={emailStyles.body}>
        <Container style={emailStyles.container}>
          <Section>
            <Text style={emailStyles.brand}>Sigo</Text>
            <Heading as="h1" style={emailStyles.heading}>
              {`${inviterName} invited you to join ${workspaceName} as a ${roleLabel}`}
            </Heading>
            <Text style={emailStyles.paragraph}>
              {`Open the invitation to preview ${workspaceName} and join. You'll see every Task, Document, Design, and published evidence there, including what already exists.`}
            </Text>
            <Section style={emailStyles.actionSection}>
              <Button style={emailStyles.button} href={joinUrl}>
                {`Join ${workspaceName}`}
              </Button>
            </Section>
            <Hr style={emailStyles.divider} />
            <Text style={emailStyles.footer}>
              {`Invitation for ${invitedEmail}. This invitation expires in 7 days.`}
            </Text>
          </Section>
        </Container>
      </Body>
    </Html>
  );
}

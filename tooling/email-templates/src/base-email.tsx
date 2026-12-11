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
import { FONT_SANS, RADIUS, tokenColor, type Rgba } from "@sigo/design-tokens";
import type { CSSProperties, ReactElement } from "react";

const MODE = "web-light" as const;

function requireColor(name: string): Rgba {
  const color = tokenColor(name, MODE);
  if (!color) throw new Error(`Missing design token ${name} for ${MODE}`);
  return color;
}

function channelHex(channel: number): string {
  return Math.round(Math.min(1, Math.max(0, channel)) * 255)
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();
}

/** Composite a token color over an opaque surface and format as #RRGGBB for email clients. */
function hexOn(name: string, background: Rgba): string {
  const fg = requireColor(name);
  const alpha = fg.alpha;
  const r = fg.r * alpha + background.r * (1 - alpha);
  const g = fg.g * alpha + background.g * (1 - alpha);
  const b = fg.b * alpha + background.b * (1 - alpha);
  return `#${channelHex(r)}${channelHex(g)}${channelHex(b)}`;
}

const cardSurface = requireColor("surface-card");
const pageSurface = requireColor("surface-sidebar");

const palette = {
  pageBg: hexOn("surface-sidebar", pageSurface),
  cardBg: hexOn("surface-card", cardSurface),
  fg: hexOn("fg", cardSurface),
  fgMuted: hexOn("fg-muted", cardSurface),
  fgSubtle: hexOn("fg-subtle", cardSurface),
  border: hexOn("line", cardSurface),
  divider: hexOn("line-hair", cardSurface),
  buttonBg: hexOn("fill-primary", cardSurface),
  buttonFg: hexOn("fg-on-primary", requireColor("fill-primary")),
} as const;

const bodyStyle: CSSProperties = {
  backgroundColor: palette.pageBg,
  color: palette.fg,
  fontFamily: FONT_SANS,
  margin: 0,
  padding: "32px 16px",
};

const containerStyle: CSSProperties = {
  backgroundColor: palette.cardBg,
  border: `1px solid ${palette.border}`,
  borderRadius: `${RADIUS.xl}px`,
  margin: "0 auto",
  maxWidth: "560px",
  padding: "32px",
};

const brandStyle: CSSProperties = {
  color: palette.fg,
  fontSize: "14px",
  fontWeight: 600,
  letterSpacing: "-0.01em",
  lineHeight: "20px",
  margin: "0 0 20px 0",
};

const headingStyle: CSSProperties = {
  color: palette.fg,
  fontSize: "20px",
  fontWeight: 600,
  letterSpacing: "-0.02em",
  lineHeight: "28px",
  margin: "0 0 16px 0",
};

const paragraphStyle: CSSProperties = {
  color: palette.fgMuted,
  fontSize: "15px",
  lineHeight: "24px",
  margin: "0 0 14px 0",
};

const actionSectionStyle: CSSProperties = {
  margin: "24px 0 8px 0",
};

const buttonStyle: CSSProperties = {
  backgroundColor: palette.buttonBg,
  borderRadius: `${RADIUS.md}px`,
  color: palette.buttonFg,
  display: "inline-block",
  fontSize: "14px",
  fontWeight: 600,
  lineHeight: "20px",
  padding: "11px 18px",
  textDecoration: "none",
};

const dividerStyle: CSSProperties = {
  border: "none",
  borderTop: `1px solid ${palette.divider}`,
  margin: "24px 0 16px 0",
};

const footerStyle: CSSProperties = {
  color: palette.fgSubtle,
  fontSize: "13px",
  lineHeight: "20px",
  margin: 0,
};

export const emailStyles = {
  body: bodyStyle,
  container: containerStyle,
  brand: brandStyle,
  heading: headingStyle,
  paragraph: paragraphStyle,
  actionSection: actionSectionStyle,
  button: buttonStyle,
  divider: dividerStyle,
  footer: footerStyle,
} as const;

export interface BaseEmailShellProps {
  readonly preview: string;
  readonly heading: string;
  readonly paragraphsSlot: string;
  readonly actionSlot: string;
  readonly footerSlot: string;
}

export function BaseEmailShell({
  preview,
  heading,
  paragraphsSlot,
  actionSlot,
  footerSlot,
}: BaseEmailShellProps): ReactElement {
  return (
    <Html lang="en">
      <Head />
      <Preview>{preview}</Preview>
      <Body style={bodyStyle}>
        <Container style={containerStyle}>
          <Section>
            <Text style={brandStyle}>Sigo</Text>
            <Heading as="h1" style={headingStyle}>
              {heading}
            </Heading>
            <Section>{paragraphsSlot}</Section>
            <div>{actionSlot}</div>
            <div>{footerSlot}</div>
          </Section>
        </Container>
      </Body>
    </Html>
  );
}

export function BaseEmailParagraph({ text }: { readonly text: string }): ReactElement {
  return <Text style={paragraphStyle}>{text}</Text>;
}

export function BaseEmailAction({
  label,
  url,
}: {
  readonly label: string;
  readonly url: string;
}): ReactElement {
  return (
    <Section style={actionSectionStyle}>
      <Button style={buttonStyle} href={url}>
        {label}
      </Button>
    </Section>
  );
}

export function BaseEmailFooter({ text }: { readonly text: string }): ReactElement {
  return (
    <>
      <Hr style={dividerStyle} />
      <Text style={footerStyle}>{text}</Text>
    </>
  );
}

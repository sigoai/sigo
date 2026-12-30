// The bar of an agent's page: its chat, its terminal and its changes (boards IOSChat, IOSTerminal, IOSChanges; rule T7).
import type { ProjectedTerminalProgram } from "@sigo/environment/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { Platform } from "react-native";

import { useTerminalEntry } from "../lending/lending-context.ts";
import type { PageHeader } from "../page-header/page-header.ts";
import { AgentMark, PageTitle } from "../ui/index.ts";

interface WhoProps {
  /** Left out, the bar has no mark. */
  readonly reference?: TerminalReference | undefined;
  /** What runs in the terminal, for one that is not in the Inbox. */
  readonly program?: ProjectedTerminalProgram | undefined;
  /** 28, or 24 on Changes. */
  readonly markSize?: number | undefined;
}

/** Who and where at the left, beside the system's back button. The page adds its one button at the right. */
export function terminalPageHeader({
  title,
  subtitle,
  hidden = false,
  ground,
  right,
  ...who
}: WhoProps & {
  readonly title: string;
  readonly subtitle: string;
  /** Landscape with the keyboard up: the bar hides so the terminal keeps its rows. */
  readonly hidden?: boolean;
  readonly ground?: PageHeader["ground"] | undefined;
  readonly right?: PageHeader["right"];
}): PageHeader {
  const place = (
    <PageTitle
      testID="terminal-title"
      mark={<TerminalMark {...who} />}
      title={title}
      subtitle={subtitle}
    />
  );
  return {
    ...(Platform.OS === "android"
      ? { title, titleView: place }
      : { title: "", leadingView: place }),
    backTitleVisible: false,
    contentBehindBar: false,
    ...(hidden && { hidden: true }),
    ...(ground && { ground }),
    ...(right !== undefined && right.length > 0 && { right }),
  };
}

function TerminalMark({ reference, ...rest }: WhoProps) {
  return reference ? <KnownMark reference={reference} {...rest} /> : null;
}

function KnownMark({
  reference,
  program,
  markSize = 28,
}: WhoProps & { readonly reference: TerminalReference }) {
  const entry = useTerminalEntry(reference);
  const agent = entry?.agent ?? (program?.agent === true ? program.key : null);
  return <AgentMark agent={agent} size={markSize} />;
}

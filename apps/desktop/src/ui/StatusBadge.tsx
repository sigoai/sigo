import { split, View } from "nsh";

export type DesktopStatusTone = "attention" | "active" | "done";

export type KnockoutSurface = "float" | "ground" | "none";

export interface StatusBadgeDotProps {
  readonly tone: DesktopStatusTone;
  /** Matches the surrounding surface so a 7px badge reads cut out over an icon. */
  readonly knockoutSurface?: KnockoutSurface;
  readonly class?: string;
  readonly testID?: string;
}

const STATUS_DOT_BG: Readonly<Record<DesktopStatusTone, string>> = {
  attention: "bg-status-attention",
  active: "bg-status-active",
  done: "bg-status-done",
};

const KNOCKOUT_RING: Readonly<Record<KnockoutSurface, string>> = {
  float: "border border-surface-popover",
  ground: "border border-surface-ground",
  none: "",
};

/**
 * Rows of a file that an agent writes now, in the In progress color (Decision 0081).
 */
export const AGENT_WRITING_LINE_CLASS = "bg-status-active-dim";

/**
 * Canonical Desktop status dot (`Decision 0008`: `status-active` lives exclusively in this
 * status mapping module). Used for 7px knockout tab icon badges and agent status indicators.
 */
export function StatusBadgeDot(props: StatusBadgeDotProps) {
  const classes = () => {
    const bg = STATUS_DOT_BG[props.tone];
    const ring = KNOCKOUT_RING[props.knockoutSurface ?? "none"];
    const base = `w-[7px] h-[7px] rounded-(--radius-capsule) ${bg}`;
    const withRing = ring ? `${base} ${ring}` : base;
    return props.class ? `${withRing} ${props.class}` : withRing;
  };

  const [passed] = split(props, ["testID"]);
  return <View class={classes()} {...passed} />;
}

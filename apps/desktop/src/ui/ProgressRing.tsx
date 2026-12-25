import { Image, View } from "nsh";

export interface ProgressRingProps {
  /** From 0 to 100. */
  readonly percent: number;
  readonly tone?: "default" | "danger";
  readonly testID?: string;
}

const RADIUS = 5.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** Clockwise from the top. The color of the drawing is replaced by the `tint-*` class. */
function ringImage(percent: number): string {
  const arc = (CIRCUMFERENCE * Math.min(Math.max(percent, 0), 100)) / 100;
  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 14 14" fill="none"><circle cx="7" cy="7" r="${RADIUS}" stroke="black" stroke-width="2" stroke-dasharray="${arc} ${CIRCUMFERENCE}" transform="rotate(-90 7 7)"/></svg>`,
  )}`;
}

const TRACK = ringImage(100);

/** A 14px ring that fills with `percent`. It has no words: name the control that holds it. */
export function ProgressRing(props: ProgressRingProps) {
  return (
    <View
      class="relative w-[14px] h-[14px] shrink-0"
      {...(props.testID !== undefined && { testID: props.testID })}
    >
      <Image
        src={TRACK}
        accessible={false}
        class="absolute inset-0 w-[14px] h-[14px] tint-fill-strong"
      />
      {() =>
        props.percent > 0 ? (
          <Image
            src={ringImage(props.percent)}
            accessible={false}
            class={
              props.tone === "danger"
                ? "absolute inset-0 w-[14px] h-[14px] tint-danger"
                : "absolute inset-0 w-[14px] h-[14px] tint-fg"
            }
          />
        ) : null
      }
    </View>
  );
}

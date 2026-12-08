import { cn } from "./lib/utils.ts";
import { Slider } from "./slider.tsx";

const MIN = 0;
const MAX = 100;

export interface RatioSliderProps {
  value: number;
  onChange: (value: number) => void;
  /** Track tick interval; defaults to 25%. */
  trackStep?: number;
  disabled?: boolean;
  /** Screen-reader label for the slider thumb; defaults to "Percentage". */
  ariaLabel?: string;
}

/**
 * Percentage slider: continuous drag (step=1) with tick dots along the track at `trackStep` intervals, highlighted once passed.
 * Contains no order/ratio business rules; `onChange` simply emits an integer in 0-100.
 */
function RatioSlider({
  value,
  onChange,
  trackStep = 25,
  disabled = false,
  ariaLabel = "Percentage",
}: RatioSliderProps) {
  const adjusted = Math.min(MAX, Math.max(MIN, value));
  const step = trackStep > 0 ? trackStep : 25;
  const marks = Array.from(
    { length: Math.floor((MAX - MIN) / step) + 1 },
    (_, i) => i * step + MIN,
  );

  return (
    <Slider
      // Radix root height defines the hit target; without it, only the 2px track line is clickable and off-center clicks miss.
      className="h-6"
      min={MIN}
      max={MAX}
      step={1}
      value={[adjusted]}
      valueSuffix="%"
      disabled={disabled}
      thumbAriaLabel={ariaLabel}
      onValueChange={(next) => {
        onChange(next[0] ?? MIN);
      }}
      trackExtraClassName="h-0.5 flex items-center justify-between"
      trackExtra={marks.map((mark) => (
        <span
          key={mark}
          className={cn(
            "h-1.5 w-1.5 rounded-capsule",
            adjusted >= mark ? "bg-fg" : "bg-fill-strong",
          )}
        />
      ))}
    />
  );
}

export { RatioSlider };

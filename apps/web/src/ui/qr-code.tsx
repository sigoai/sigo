import { create as createQrCode } from "qrcode";

import { cn } from "./lib/utils.ts";

/** QR code: one rect per dark module with white padding so contrast stays scannable in light and dark themes. */
export function QrCode({
  link,
  label,
  compact = false,
}: {
  link: string;
  label: string;
  /** Beside other content, where it is not the only way on. */
  compact?: boolean;
}) {
  const { modules } = createQrCode(link, { errorCorrectionLevel: "M" });
  const cells: { x: number; y: number }[] = [];
  for (let y = 0; y < modules.size; y++)
    for (let x = 0; x < modules.size; x++) if (modules.get(y, x)) cells.push({ x, y });
  return (
    <div
      className={cn(
        "ring-hairline box-border bg-white ring-line-hair",
        compact ? "size-33 rounded-inner p-2.5" : "size-qr-code rounded-card p-3.5",
      )}
    >
      <svg
        role="img"
        aria-label={label}
        viewBox={`0 0 ${modules.size} ${modules.size}`}
        shapeRendering="crispEdges"
        className="size-full fill-black"
      >
        {cells.map(({ x, y }) => (
          <rect key={`${x}:${y}`} x={x} y={y} width={1} height={1} />
        ))}
      </svg>
    </div>
  );
}

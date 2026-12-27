import { create as createQrCode } from "qrcode";

/** QR code: one rect per dark module with white padding so contrast stays scannable in light and dark themes. */
export function QrCode({ link, label }: { link: string; label: string }) {
  const { modules } = createQrCode(link, { errorCorrectionLevel: "M" });
  const cells: { x: number; y: number }[] = [];
  for (let y = 0; y < modules.size; y++)
    for (let x = 0; x < modules.size; x++) if (modules.get(y, x)) cells.push({ x, y });
  return (
    <div className="ring-hairline box-border size-qr-code rounded-card bg-white p-3.5 ring-line-hair">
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

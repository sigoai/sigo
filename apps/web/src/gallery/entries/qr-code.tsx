import { QrCode } from "../../ui/qr-code.tsx";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

const LINK = "https://t.me/iris_example_bot?start=code";
const LABEL = "QR code that opens the chat";

function QrCodeGallery() {
  return (
    <div className="flex flex-col gap-5">
      <GalleryState title="The way on" code="compact=false">
        <QrCode link={LINK} label={LABEL} />
      </GalleryState>
      <GalleryState title="Beside other content" code="compact=true">
        <QrCode link={LINK} label={LABEL} compact />
      </GalleryState>
    </div>
  );
}

// It is no export of the UI library, so that only the pages with a code load the encoder.
export const qrCodeEntries = {
  "qr-code": { covers: [], render: QrCodeGallery },
} satisfies GalleryGroup;

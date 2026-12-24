import { useEffect, useRef, useState } from "react";

import { FileStop } from "./file-stop.tsx";

/**
 * An image from the computer, only ever as the source of an `img`. There, an SVG runs no script and
 * loads nothing from the network.
 */
export function FileImage({
  bytes,
  mime,
  name,
}: {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly name: string;
}) {
  const image = useRef<HTMLImageElement>(null);
  const [damaged, setDamaged] = useState<Uint8Array>();
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }));
    image.current?.setAttribute("src", url);
    return () => URL.revokeObjectURL(url);
  }, [bytes, mime]);
  if (damaged === bytes)
    return (
      <FileStop
        title="This image can't be shown"
        text="It is damaged, or in a format Sigo can't read."
      />
    );
  return (
    <figure className="m-0 grid min-h-0 flex-1 place-items-center overflow-hidden p-8">
      <img
        ref={image}
        alt={`Preview of ${name}`}
        draggable={false}
        className="ring-hairline max-h-full min-h-0 max-w-full rounded-row bg-fill-regular object-contain ring-line-hair"
        onError={() => setDamaged(bytes)}
      />
    </figure>
  );
}

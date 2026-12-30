import { useEffect, useRef, type RefObject } from "react";

/** Shows bytes in an `<img>`, where also an SVG can run nothing and load nothing. */
export function useBlobSource(bytes: Uint8Array, mime: string): RefObject<HTMLImageElement | null> {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }));
    image.current?.setAttribute("src", url);
    return () => URL.revokeObjectURL(url);
  }, [bytes, mime]);
  return image;
}

/** Shows a file that the person chose. */
export function useFileSource(file: File): RefObject<HTMLImageElement | null> {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    image.current?.setAttribute("src", url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return image;
}

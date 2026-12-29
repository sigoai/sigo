import { chatImageReadBytes, filesEnvironmentKey } from "@sigo/files/client";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQuery } from "@tanstack/react-query";

import { useBlobSource } from "../../ui/lib/use-blob-source.ts";
import type { EnvironmentFiles } from "./environment-files.ts";

const KEPT_MS = 60_000;

/** The thumbnail of an image that a Chat message was sent with. Nothing when the computer has it no more. */
export function ChatImage({
  files,
  reference,
  path,
}: {
  readonly files: EnvironmentFiles;
  readonly reference: TerminalReference;
  readonly path: string;
}) {
  const { environmentId, coreId, terminalId } = reference;
  const { data } = useQuery({
    queryKey: filesEnvironmentKey(
      files.key,
      "chat-image" as const,
      environmentId,
      coreId,
      terminalId,
      path,
    ),
    queryFn: ({ signal }) => chatImageReadBytes(files.client, reference)(path, signal),
    gcTime: KEPT_MS,
    staleTime: Number.POSITIVE_INFINITY,
    structuralSharing: false,
    retry: false,
  });
  return data ? <Thumbnail bytes={data.bytes} mime={data.mime} /> : null;
}

function Thumbnail({ bytes, mime }: { readonly bytes: Uint8Array; readonly mime: string }) {
  const image = useBlobSource(bytes, mime);
  return <img ref={image} alt="" draggable={false} className="size-full object-cover" />;
}

import { type Accessor, cleanup, computed, Image, View } from "nsh";
import { type FilePeekSliceVm, SigoFiles } from "sigo-native";

export interface FileImageProps {
  readonly testID: string;
  readonly file: Accessor<FilePeekSliceVm>;
  /** The bytes are not an image this Mac can draw. */
  readonly onUnreadable: () => void;
}

function readImage(imageId: number): Uint8Array | null {
  try {
    return SigoFiles.fileImage(imageId);
  } catch {
    // Standalone fixtures have no native side.
    return null;
  }
}

/** One version of the image: its bytes live as long as the view. */
function ImageVersion(props: {
  readonly imageId: number;
  readonly mime: string;
  readonly label: string;
  readonly onUnreadable: () => void;
}) {
  const bytes = readImage(props.imageId);
  if (!bytes) return null;
  const url = URL.createObjectURL(new Blob([bytes], { type: props.mime }));
  cleanup(() => URL.revokeObjectURL(url));
  return (
    <Image
      src={url}
      accessibilityLabel={props.label}
      class="max-w-full max-h-full rounded-(--radius-row)"
      onError={() => props.onUnreadable()}
    />
  );
}

/** An image from the bytes the computer sent, at most at its own size. */
export function FileImage(props: FileImageProps) {
  const label = computed(() => `Preview of ${props.file().name}`);
  const versions = computed(() => {
    const { imageId } = props.file();
    return typeof imageId === "number" ? [imageId] : [];
  });
  return (
    <View
      testID={props.testID}
      accessibilityLabel={label()}
      class="flex-1 items-center justify-center p-8 bg-surface-pane"
    >
      <Each of={versions()} key={(imageId) => imageId}>
        {(imageId) => (
          <ImageVersion
            imageId={imageId()}
            mime={props.file().mime}
            label={label()}
            onUnreadable={props.onUnreadable}
          />
        )}
      </Each>
    </View>
  );
}

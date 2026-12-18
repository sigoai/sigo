export type UpdateManifestGenerationErrorCode =
  | "invalid_version"
  | "invalid_options"
  | "missing_artifact"
  | "filename_mismatch"
  | "corrupt_artifact"
  | "checksum_mismatch"
  | "invalid_manifest";

export class UpdateManifestGenerationError extends Error {
  readonly code: UpdateManifestGenerationErrorCode;

  constructor(code: UpdateManifestGenerationErrorCode, message: string) {
    super(message);
    this.name = "UpdateManifestGenerationError";
    this.code = code;
  }
}

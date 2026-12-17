import { z } from "zod";

import { id, version } from "./shared.ts";

// Shared layout document: the Pane tree per Tab, Space metadata, and the versioned document the
// Host daemon reads and writes back to core while preserving unknown JSON fields.

const nodeBase = z.object({ id, type: z.string() });
const nodeAppearance: z.ZodObject<{
  id: z.ZodString;
  type: z.ZodString;
  title: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  size: z.ZodOptional<
    z.ZodNullable<
      z.ZodObject<{
        weight: z.ZodOptional<z.ZodNumber>;
      }>
    >
  >;
}> = nodeBase.extend({
  title: z.string().nullish(),
  size: z.object({ weight: z.number().positive().optional() }).nullish(),
});

export const layoutFileContentSchema: z.ZodObject<
  {
    path: z.ZodString;
  },
  z.core.$loose
> = z.looseObject({
  path: z.string().min(1).max(4096),
});
export type LayoutFileContent = z.infer<typeof layoutFileContentSchema>;

export const layoutBlockContentSchema: z.ZodObject<
  {
    terminal: z.ZodOptional<z.ZodString>;
    file: z.ZodOptional<typeof layoutFileContentSchema>;
  },
  z.core.$loose
> = z.looseObject({
  terminal: id.optional(),
  file: layoutFileContentSchema.optional(),
});
export type LayoutBlockContent = z.infer<typeof layoutBlockContentSchema>;

export type LayoutNode = z.infer<typeof nodeAppearance> & {
  children?: LayoutNode[] | undefined;
  content?: LayoutBlockContent | null | undefined;
};

const nodeSchema: z.ZodType<LayoutNode> = z.union([
  nodeAppearance.extend({
    type: z.literal("block"),
    content: layoutBlockContentSchema.nullish(),
  }),
  nodeAppearance.extend({
    type: z.enum(["row", "column"]),
    get children() {
      return z.array(nodeSchema);
    },
  }),
  nodeBase.refine(({ type }) => type !== "block" && type !== "row" && type !== "column"),
]);

const tab = z.looseObject({ id, name: z.string().nullish(), root: nodeSchema });
const space = z.looseObject({
  id,
  name: z.string().nullish(),
  /** Actual Terminal launch directory (SIGO-197): when the first Terminal's directory is unavailable, other clients use this for auto-naming and inferring the checkout. */
  folder: z.string().nullish(),
  tabs: z.array(tab),
});
const snapshotShape: z.ZodObject<
  {
    spaces: z.ZodArray<
      z.ZodObject<
        {
          id: z.ZodString;
          name: z.ZodOptional<z.ZodNullable<z.ZodString>>;
          folder: z.ZodOptional<z.ZodNullable<z.ZodString>>;
          tabs: z.ZodArray<
            z.ZodObject<
              {
                id: z.ZodString;
                name: z.ZodOptional<z.ZodNullable<z.ZodString>>;
                root: z.ZodType<LayoutNode, unknown, z.core.$ZodTypeInternals<LayoutNode>>;
              },
              z.core.$loose
            >
          >;
        },
        z.core.$loose
      >
    >;
  },
  z.core.$loose
> = z.looseObject({ spaces: z.array(space) });
export type LayoutSnapshot = z.infer<typeof snapshotShape>;
/** One herdr-core Space in a layout snapshot. */
export type LayoutSpace = LayoutSnapshot["spaces"][number];
/** A Space holding exactly the one Tab a client closed, with unknown JSON fields preserved. */
export const closedSpaceSchema: z.ZodCustom<LayoutSpace, LayoutSpace> = z.custom<LayoutSpace>(
  (value) => space.extend({ tabs: z.array(tab).length(1) }).safeParse(value).success,
);
const layoutSnapshotSchema = z.custom<LayoutSnapshot>(
  // Validate recognizable structure while preserving any extra JSON properties from core on write-back.
  (value) => snapshotShape.safeParse(value).success,
);

export const layoutVersionSchema: z.ZodObject<{
  version: z.ZodNumber;
}> = z.object({ version });
export const versionedLayoutSchema: z.ZodObject<{
  version: z.ZodNumber;
  value: z.ZodNullable<
    z.ZodCustom<
      {
        [x: string]: unknown;
        spaces: {
          [x: string]: unknown;
          id: string;
          tabs: {
            [x: string]: unknown;
            id: string;
            root: LayoutNode;
            name?: string | null | undefined;
          }[];
          name?: string | null | undefined;
        }[];
      },
      {
        [x: string]: unknown;
        spaces: {
          [x: string]: unknown;
          id: string;
          tabs: {
            [x: string]: unknown;
            id: string;
            root: LayoutNode;
            name?: string | null | undefined;
          }[];
          name?: string | null | undefined;
        }[];
      }
    >
  >;
}> = layoutVersionSchema.extend({
  value: layoutSnapshotSchema.nullable(),
});
export type VersionedLayout = z.infer<typeof versionedLayoutSchema>;

export const worktreeReceiptSchema: z.ZodObject<{
  spaceId: z.ZodString;
  checkout: z.ZodString;
  snapshot: typeof versionedLayoutSchema;
}> = z.object({
  spaceId: z.string().min(1).max(256),
  checkout: z.string().min(1).max(4096),
  snapshot: versionedLayoutSchema,
});
export type WorktreeReceipt = z.infer<typeof worktreeReceiptSchema>;

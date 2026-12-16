import { z } from "zod";

export const MAX_EXPLAINER_QUOTE_LENGTH = 2048;
const path = z.string().max(1024);
const offset = z
  .number()
  .int()
  .nonnegative()
  .max(128 * 1024);
const textPosition = { start: offset, end: offset };
const quote = z.string().min(1).max(MAX_EXPLAINER_QUOTE_LENGTH);
const context = z.string().max(128);
const svgLabel = {
  key: z.string().min(1).max(256).nullable(),
  quote,
  prefix: context,
  suffix: context,
};

export const selectionLocationSchema: z.ZodType<SelectionLocation, SelectionLocation> =
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("text"), path, ...textPosition }),
    z.object({ kind: z.literal("svg"), path }),
  ]);

export const selectionAnchorSchema: z.ZodType<SelectionAnchor, SelectionAnchor> = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("text"),
      path,
      ...textPosition,
      quote,
      prefix: context,
      suffix: context,
      uniqueAtCapture: z.boolean(),
    }),
    z.object({ kind: z.literal("svg"), path, ...svgLabel, uniqueAtCapture: z.boolean() }),
  ])
  .superRefine((anchor, ctx) => {
    if (anchor.kind === "text" && anchor.end - anchor.start !== anchor.quote.length)
      ctx.addIssue({ code: "custom", message: "Selection offsets do not match the quote" });
  });

export const selectionPageSchema: z.ZodType<SelectionPage, SelectionPage> = z
  .array(
    z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("text"), path, text: z.string().max(128 * 1024) }),
      z.object({ kind: z.literal("svg"), path, ...svgLabel }),
    ]),
  )
  .max(5000)
  .refine(
    (page) =>
      page.reduce(
        (total, part) =>
          total +
          part.path.length +
          (part.kind === "text"
            ? part.text.length
            : part.quote.length + part.prefix.length + part.suffix.length),
        0,
      ) <=
      1024 * 1024,
  );

export const selectionRectSchema: z.ZodType<SelectionRect, SelectionRect> = z.object({
  left: z.number().finite(),
  top: z.number().finite(),
  bottom: z.number().finite(),
});

export type SelectionLocation =
  | { kind: "text"; path: string; start: number; end: number }
  | { kind: "svg"; path: string };

type QuoteContext = { quote: string; prefix: string; suffix: string };
export type SelectionAnchor = (SelectionLocation & QuoteContext & { uniqueAtCapture: boolean }) &
  ({ kind: "text" } | { kind: "svg"; key: string | null });
export type SelectionPage = (
  | { kind: "text"; path: string; text: string }
  | (Extract<SelectionLocation, { kind: "svg" }> & QuoteContext & { key: string | null })
)[];
export type SelectionRect = { left: number; top: number; bottom: number };

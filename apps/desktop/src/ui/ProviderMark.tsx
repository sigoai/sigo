import { Image, type ImageAsset } from "nsh";

import anthropicSvg from "./assets/brands/anthropic.svg";
import deepseekSvg from "./assets/brands/deepseek.svg";
import geminiSvg from "./assets/brands/gemini.svg";
import kimiSvg from "./assets/brands/kimi.svg";
import openaiSvg from "./assets/brands/openai.svg";
import openrouterSvg from "./assets/brands/openrouter.svg";
import { getIconAsset } from "./icon-catalog.ts";

/** Model makers, by provider id. A coding plan shows who makes its agent. */
const MARKS: Readonly<Record<string, ImageAsset>> = {
  anthropic: anthropicSvg,
  "claude-code": anthropicSvg,
  openai: openaiSvg,
  codex: openaiSvg,
  gemini: geminiSvg,
  antigravity: geminiSvg,
  openrouter: openrouterSvg,
  deepseek: deepseekSvg,
  kimi: kimiSvg,
};

/** A maker's mark in one quiet color. The name beside it says who it is. */
export function ProviderMark(props: { readonly provider: string }) {
  return (
    <Image
      src={MARKS[props.provider] ?? getIconAsset("server")}
      class="w-[15px] h-[15px] shrink-0 tint-fg-muted"
      accessible={false}
    />
  );
}

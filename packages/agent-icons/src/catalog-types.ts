export type AgentIconId =
  | "claude"
  | "codex"
  | "antigravity"
  | "opencode"
  | "cursor"
  | "copilot"
  | "gemini"
  | "pi"
  | "pig"
  | "amp"
  | "grok"
  | "dsh-tui"
  | "goose"
  | "kimi"
  | "kiro"
  | "hermes"
  | "mastracode"
  | "qoder"
  | "muse"
  | "crush"
  | "command-code"
  | "prime-agent"
  | "ollama"
  | "omp"
  | "agent"
  | "shell";

export type AgentIconShape =
  | {
      readonly tag: "path";
      readonly d: string;
      readonly fill?: string;
      readonly fillRule?: "evenodd" | "nonzero";
      readonly clipRule?: "evenodd" | "nonzero";
    }
  | {
      readonly tag: "rect";
      readonly x?: string;
      readonly y?: string;
      readonly width?: string;
      readonly height?: string;
      readonly rx?: string;
      readonly fill?: string;
    }
  | {
      readonly tag: "polygon";
      readonly points: string;
      readonly fill?: string;
    };

export type AgentIconEntry =
  | {
      readonly id: AgentIconId;
      readonly name: string;
      readonly aliases: readonly string[];
      readonly tint: boolean;
      readonly kind: "shapes";
      readonly viewBox: string;
      readonly stroke?: true;
      readonly fillRule?: "evenodd" | "nonzero";
      readonly shapes: readonly AgentIconShape[];
    }
  | {
      readonly id: AgentIconId;
      readonly name: string;
      readonly aliases: readonly string[];
      readonly tint: false;
      readonly kind: "codex" | "antigravity" | "kiro";
    };

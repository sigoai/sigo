import type { CliContext } from "./context.ts";

export const completionShells = ["bash", "zsh", "fish"] as const;
export type CompletionShell = (typeof completionShells)[number];

const scripts: Record<CompletionShell, string> = {
  bash: `_sigo_complete() {
  local candidate
  COMPREPLY=()
  while IFS= read -r candidate; do
    COMPREPLY+=("$candidate")
  done < <(sigo __complete bash "\${COMP_WORDS[@]:1:COMP_CWORD}")
}
complete -o filenames -F _sigo_complete sigo
`,
  zsh: `#compdef sigo
_sigo_complete() {
  local row
  local -a previous values labels
  previous=("\${words[@]:1:$((CURRENT - 2))}")
  while IFS= read -r row; do
    values+=("\${row%%$'\\t'*}")
    labels+=("\${row##*$'\\t'}")
  done < <(sigo __complete zsh "$previous[@]" "$PREFIX")
  (( $#values )) && compadd -U -d labels -a values
}
compdef _sigo_complete sigo
`,
  fish: `function __sigo_complete
    set -l previous (commandline -opc)
    set -e previous[1]
    command sigo __complete fish $previous "$(commandline -ct)"
end
complete -c sigo -f -a '(__sigo_complete)'
`,
};

export async function installCompletion(
  { output }: CliContext,
  _flags: Record<string, never>,
  shell: CompletionShell,
): Promise<void> {
  const script = scripts[shell];
  await output.exact({ type: "completion", shell, script }, script);
}

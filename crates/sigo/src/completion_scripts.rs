use clap::ValueEnum;
use serde::Serialize;

use crate::output::OutputWriter;

#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum CompletionShell {
    Bash,
    Zsh,
    Fish,
}

impl CompletionShell {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Bash => "bash",
            Self::Zsh => "zsh",
            Self::Fish => "fish",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "bash" => Some(Self::Bash),
            "zsh" => Some(Self::Zsh),
            "fish" => Some(Self::Fish),
            _ => None,
        }
    }

    pub const fn script(self) -> &'static str {
        match self {
            Self::Bash => BASH_SCRIPT,
            Self::Zsh => ZSH_SCRIPT,
            Self::Fish => FISH_SCRIPT,
        }
    }
}

const BASH_SCRIPT: &str = r#"_sigo_complete() {
  local candidate
  COMPREPLY=()
  while IFS= read -r candidate; do
    COMPREPLY+=("$candidate")
  done < <(sigo __complete bash "${COMP_WORDS[@]:1:COMP_CWORD}")
}
complete -o filenames -F _sigo_complete sigo
"#;

const ZSH_SCRIPT: &str = r#"#compdef sigo
_sigo_complete() {
  local row
  local -a previous values labels
  previous=("${words[@]:1:$((CURRENT - 2))}")
  while IFS= read -r row; do
    values+=("${row%%$'\t'*}")
    labels+=("${row##*$'\t'}")
  done < <(sigo __complete zsh "$previous[@]" "$PREFIX")
  (( $#values )) && compadd -U -d labels -a values
}
compdef _sigo_complete sigo
"#;

const FISH_SCRIPT: &str = r#"function __sigo_complete
    set -l previous (commandline -opc)
    set -e previous[1]
    command sigo __complete fish $previous "$(commandline -ct)"
end
complete -c sigo -f -a '(__sigo_complete)'
"#;

#[derive(Serialize)]
struct CompletionRecord {
    #[serde(rename = "type")]
    record_type: &'static str,
    shell: &'static str,
    script: &'static str,
}

pub fn run(shell: CompletionShell, output: &mut OutputWriter<'_>) {
    let script = shell.script();
    output.exact(
        &CompletionRecord {
            record_type: "completion",
            shell: shell.as_str(),
            script,
        },
        script,
    );
}

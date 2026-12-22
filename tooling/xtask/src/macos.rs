//! The macOS-specific crates: members whose Rust source mentions `target_os = "macos"` (or
//! `target_vendor = "apple"`) in tokens, or that declare a macOS-targeted dependency
//! (ADR-0097 sections 4 and 7). The CI plan runs macOS clippy and tests when one is affected.

use std::fs;
use std::path::Path;
use std::str::FromStr;

use proc_macro2::{TokenStream, TokenTree};

use crate::Violation;
use crate::metadata::{Member, Workspace};

/// Names of the macOS-specific workspace members, sorted.
pub fn macos_crates(root: &Path) -> Result<Vec<String>, Violation> {
    let workspace = Workspace::load(root)?;
    let mut crates = Vec::new();
    for member in &workspace.members {
        if is_macos_specific(&workspace, member)? {
            crates.push(member.package.name.clone());
        }
    }
    crates.sort();
    Ok(crates)
}

fn is_macos_specific(workspace: &Workspace, member: &Member) -> Result<bool, Violation> {
    let targets_macos = member.package.dependencies.iter().any(|dependency| {
        dependency.target.as_deref().is_some_and(|target| {
            target.contains("apple-darwin")
                || TokenStream::from_str(target).is_ok_and(mentions_macos)
        })
    });
    if targets_macos {
        return Ok(true);
    }
    let mut files = Vec::new();
    rust_files(&workspace.root.join(&member.dir), &mut files);
    for file in files {
        let relative = file
            .strip_prefix(&workspace.root)
            .unwrap_or(&file)
            .display()
            .to_string();
        let text = fs::read_to_string(&file).map_err(|error| {
            Violation::new(
                relative.as_str(),
                1,
                format!("cannot read {relative}: {error}"),
            )
        })?;
        let tokens = TokenStream::from_str(&text).map_err(|error| {
            Violation::new(
                relative.as_str(),
                1,
                format!("cannot tokenize {relative}: {error}"),
            )
        })?;
        if mentions_macos(tokens) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Every `.rs` file under `dir`, skipping `target` and hidden directories.
fn rust_files(dir: &Path, files: &mut Vec<std::path::PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if path.is_dir() {
            if name != "target" && !name.starts_with('.') {
                rust_files(&path, files);
            }
        } else if path.extension().is_some_and(|extension| extension == "rs") {
            files.push(path);
        }
    }
}

/// True when the tokens hold `target_os = "macos"` or `target_vendor = "apple"` at any depth.
/// Comments are not tokens, and a string literal is one token, so prose never matches.
fn mentions_macos(tokens: TokenStream) -> bool {
    let tokens: Vec<TokenTree> = tokens.into_iter().collect();
    let matches = tokens.windows(3).any(|window| match window {
        [
            TokenTree::Ident(key),
            TokenTree::Punct(eq),
            TokenTree::Literal(value),
        ] => {
            eq.as_char() == '='
                && matches!(
                    (key.to_string().as_str(), value.to_string().as_str()),
                    ("target_os", "\"macos\"") | ("target_vendor", "\"apple\"")
                )
        }
        _ => false,
    });
    matches
        || tokens.into_iter().any(|token| match token {
            TokenTree::Group(group) => mentions_macos(group.stream()),
            _ => false,
        })
}

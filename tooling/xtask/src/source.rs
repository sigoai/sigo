//! Every workspace member's Rust source parsed with `syn`, and the production view the source
//! rules read (ADR-0097 section 4).
//!
//! A file is production code when it sits under `src/` and is not loaded only through
//! `#[cfg(test)] mod name;` declarations; inside it, items under a test-only `cfg` are removed.
//! A `src/` file no module declaration reaches still counts as production, so an unusual layout
//! fails closed.

use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

use proc_macro2::Span;
use syn::punctuated::Punctuated;
use syn::visit_mut::{self, VisitMut};
use syn::{Attribute, ImplItem, Item, Meta, Stmt, Token, TraitItem};

use crate::Violation;
use crate::metadata::Workspace;

/// One parsed Rust file of a workspace member.
pub(crate) struct SourceFile {
    /// Path relative to the workspace root, with `/` separators.
    pub(crate) path: String,
    /// Original source for physical line counts and generated-file headers.
    pub(crate) text: String,
    /// The whole file, test code included.
    pub(crate) ast: syn::File,
    /// The file without test-only items, when it is production code.
    pub(crate) production: Option<syn::File>,
}

/// The parsed sources of one workspace member.
pub(crate) struct CrateSources {
    pub(crate) name: String,
    /// Directory relative to the workspace root, with `/` separators.
    pub(crate) dir: String,
    pub(crate) files: Vec<SourceFile>,
}

impl CrateSources {
    /// Production files with their production view.
    pub(crate) fn production(&self) -> impl Iterator<Item = (&str, &syn::File)> {
        self.files
            .iter()
            .filter_map(|file| Some((file.path.as_str(), file.production.as_ref()?)))
    }
}

/// Every member's sources, and the files that could not be read or parsed.
pub(crate) struct Sources {
    pub(crate) root: PathBuf,
    pub(crate) crates: Vec<CrateSources>,
    pub(crate) errors: Vec<Violation>,
}

impl Sources {
    pub(crate) fn load(workspace: &Workspace) -> Self {
        let mut crates = Vec::new();
        let mut errors = Vec::new();
        for member in &workspace.members {
            let dir = workspace.root.join(&member.dir);
            let mut paths = Vec::new();
            rust_files(&dir, &mut paths);
            paths.sort();
            let mut parsed = HashMap::new();
            for path in paths {
                let relative = relative(&workspace.root, &path);
                match parse(&path, &relative) {
                    Ok((text, ast)) => {
                        parsed.insert(path, (relative, text, ast));
                    }
                    Err(violation) => errors.push(violation),
                }
            }
            let test_only = test_only_files(&dir.join("src"), &parsed);
            let mut files: Vec<SourceFile> = parsed
                .into_iter()
                .map(|(path, (relative, text, ast))| {
                    let production = (path.starts_with(dir.join("src"))
                        && !test_only.contains(&path)
                        && !is_test_cfg(&ast.attrs))
                    .then(|| {
                        let mut production = ast.clone();
                        StripTestItems.visit_file_mut(&mut production);
                        production
                    });
                    SourceFile {
                        path: relative,
                        text,
                        ast,
                        production,
                    }
                })
                .collect();
            files.sort_by(|a, b| a.path.cmp(&b.path));
            crates.push(CrateSources {
                name: member.package.name.clone(),
                dir: member.dir.clone(),
                files,
            });
        }
        Self {
            root: workspace.root.clone(),
            crates,
            errors,
        }
    }
}

fn parse(path: &Path, relative: &str) -> Result<(String, syn::File), Violation> {
    let text = fs::read_to_string(path)
        .map_err(|error| Violation::new(relative, 1, format!("cannot read {relative}: {error}")))?;
    let ast = syn::parse_file(&text).map_err(|error| {
        Violation::new(
            relative,
            line(error.span()),
            format!(
                "cannot parse {relative}: {error}; fix the syntax so the source rules can check it (ADR-0097 section 4)"
            ),
        )
    })?;
    Ok((text, ast))
}

/// 1-based line of a span in the file it was parsed from.
pub(crate) fn line(span: Span) -> usize {
    span.start().line.max(1)
}

/// Every `.rs` file under `dir`, skipping `target` and hidden directories.
fn rust_files(dir: &Path, files: &mut Vec<PathBuf>) {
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

fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .components()
        .map(|component| component.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

/// Files under `src` reached only through test-only module declarations, walking from the crate
/// roots (`lib.rs`, `main.rs`, `bin/*`).
fn test_only_files(
    src: &Path,
    parsed: &HashMap<PathBuf, (String, String, syn::File)>,
) -> BTreeSet<PathBuf> {
    let mut queue: Vec<(PathBuf, bool)> = parsed
        .keys()
        .filter(|path| is_crate_root(src, path))
        .map(|path| (path.clone(), false))
        .collect();
    let mut reached_by_production = BTreeSet::new();
    let mut reached_by_test = BTreeSet::new();
    while let Some((path, test)) = queue.pop() {
        let seen = if test {
            &mut reached_by_test
        } else {
            &mut reached_by_production
        };
        if !seen.insert(path.clone()) {
            continue;
        }
        let Some((_, _, ast)) = parsed.get(&path) else {
            continue;
        };
        let test = test || is_test_cfg(&ast.attrs);
        let Some(file_dir) = path.parent() else {
            continue;
        };
        let module_dir = if is_mod_rs(&path) {
            file_dir.to_path_buf()
        } else {
            file_dir.join(path.file_stem().unwrap_or_default())
        };
        declared_modules(&ast.items, file_dir, &module_dir, test, &mut queue);
    }
    reached_by_test
        .difference(&reached_by_production)
        .cloned()
        .collect()
}

fn is_crate_root(src: &Path, path: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(src) else {
        return false;
    };
    let parts: Vec<_> = relative.components().collect();
    match parts.as_slice() {
        [file] => file.as_os_str() == "lib.rs" || file.as_os_str() == "main.rs",
        [dir, _] => dir.as_os_str() == "bin",
        [dir, _, file] => dir.as_os_str() == "bin" && file.as_os_str() == "main.rs",
        _ => false,
    }
}

fn is_mod_rs(path: &Path) -> bool {
    path.file_name()
        .is_some_and(|name| name == "lib.rs" || name == "main.rs" || name == "mod.rs")
}

/// Queues the file of every `mod name;` in `items`; `test` marks a test-only path.
///
/// Paths resolve like rustc: `file_dir` holds the declaring file and `module_dir` the directory of
/// its child modules. An inline `mod name { .. }` nests both under `module_dir/name`, or under
/// `module_dir/<path>` when it carries `#[path = "<path>"]`, so a `#[path]` inside it is relative
/// to that inline module directory.
fn declared_modules(
    items: &[Item],
    file_dir: &Path,
    module_dir: &Path,
    test: bool,
    queue: &mut Vec<(PathBuf, bool)>,
) {
    for item in items {
        let Item::Mod(module) = item else {
            continue;
        };
        let test = test || is_test_cfg(&module.attrs);
        let name = module.ident.to_string();
        match &module.content {
            Some((_, items)) => {
                let nested = module_dir.join(path_attribute(&module.attrs).unwrap_or(name));
                declared_modules(items, &nested, &nested, test, queue);
            }
            None => {
                if let Some(path) = path_attribute(&module.attrs) {
                    queue.push((file_dir.join(path), test));
                } else {
                    queue.push((module_dir.join(format!("{name}.rs")), test));
                    queue.push((module_dir.join(&name).join("mod.rs"), test));
                }
            }
        }
    }
}

fn path_attribute(attrs: &[Attribute]) -> Option<String> {
    attrs.iter().find_map(|attr| {
        let Meta::NameValue(meta) = &attr.meta else {
            return None;
        };
        if !meta.path.is_ident("path") {
            return None;
        }
        match &meta.value {
            syn::Expr::Lit(syn::ExprLit {
                lit: syn::Lit::Str(path),
                ..
            }) => Some(path.value()),
            _ => None,
        }
    })
}

/// True when the attributes hold a `cfg` that is only satisfied under `cfg(test)`.
pub(crate) fn is_test_cfg(attrs: &[Attribute]) -> bool {
    attrs.iter().any(|attr| {
        let Meta::List(list) = &attr.meta else {
            return false;
        };
        list.path.is_ident("cfg")
            && list
                .parse_args::<Meta>()
                .is_ok_and(|predicate| is_test_predicate(&predicate))
    })
}

/// `test`, or an `all(...)` with a test-only operand.
pub(crate) fn is_test_predicate(predicate: &Meta) -> bool {
    match predicate {
        Meta::Path(path) => path.is_ident("test"),
        Meta::List(list) if list.path.is_ident("all") => {
            nested_metas(list).iter().any(is_test_predicate)
        }
        _ => false,
    }
}

/// The comma-separated metas inside `name(...)`; empty when they do not parse.
pub(crate) fn nested_metas(list: &syn::MetaList) -> Vec<Meta> {
    list.parse_args_with(Punctuated::<Meta, Token![,]>::parse_terminated)
        .map(|metas| metas.into_iter().collect())
        .unwrap_or_default()
}

/// Lint attributes (`allow`, `expect`, `warn`, ...) that apply outside tests, unwrapping
/// `cfg_attr` whose predicate is not test-only: `(level, lint paths)`.
pub(crate) fn lint_levels(attr: &Attribute) -> Vec<(String, Vec<String>)> {
    let mut levels = Vec::new();
    collect_lint_levels(&attr.meta, &mut levels);
    levels
}

fn collect_lint_levels(meta: &Meta, levels: &mut Vec<(String, Vec<String>)>) {
    let Meta::List(list) = meta else {
        return;
    };
    let Some(name) = list.path.get_ident().map(ToString::to_string) else {
        return;
    };
    let nested = nested_metas(list);
    if name == "cfg_attr" {
        let Some((predicate, attributes)) = nested.split_first() else {
            return;
        };
        if !is_test_predicate(predicate) {
            for attribute in attributes {
                collect_lint_levels(attribute, levels);
            }
        }
        return;
    }
    if matches!(
        name.as_str(),
        "allow" | "expect" | "warn" | "deny" | "forbid"
    ) {
        let lints = nested
            .iter()
            .filter_map(|lint| match lint {
                Meta::Path(path) => Some(path_text(path)),
                _ => None,
            })
            .collect();
        levels.push((name, lints));
    }
}

/// `a::b::c` for a path, without generic arguments.
pub(crate) fn path_text(path: &syn::Path) -> String {
    path.segments
        .iter()
        .map(|segment| segment.ident.to_string())
        .collect::<Vec<_>>()
        .join("::")
}

/// Test functions are also test-only when declared outside a `cfg(test)` module.
fn production_item(item: &Item) -> bool {
    let attrs = item_attrs(item);
    !is_test_cfg(attrs) && !attrs.iter().any(|attr| attr.path().is_ident("test"))
}

/// Removes test-only items, impl items, trait items and statements.
struct StripTestItems;

impl VisitMut for StripTestItems {
    fn visit_file_mut(&mut self, file: &mut syn::File) {
        file.items.retain(production_item);
        visit_mut::visit_file_mut(self, file);
    }

    fn visit_item_mod_mut(&mut self, module: &mut syn::ItemMod) {
        if let Some((_, items)) = &mut module.content {
            items.retain(production_item);
        }
        visit_mut::visit_item_mod_mut(self, module);
    }

    fn visit_item_impl_mut(&mut self, block: &mut syn::ItemImpl) {
        block.items.retain(|item| {
            let attrs: &[Attribute] = match item {
                ImplItem::Const(item) => &item.attrs,
                ImplItem::Fn(item) => &item.attrs,
                ImplItem::Type(item) => &item.attrs,
                ImplItem::Macro(item) => &item.attrs,
                _ => &[],
            };
            !is_test_cfg(attrs)
        });
        visit_mut::visit_item_impl_mut(self, block);
    }

    fn visit_item_trait_mut(&mut self, block: &mut syn::ItemTrait) {
        block.items.retain(|item| {
            let attrs: &[Attribute] = match item {
                TraitItem::Const(item) => &item.attrs,
                TraitItem::Fn(item) => &item.attrs,
                TraitItem::Type(item) => &item.attrs,
                TraitItem::Macro(item) => &item.attrs,
                _ => &[],
            };
            !is_test_cfg(attrs)
        });
        visit_mut::visit_item_trait_mut(self, block);
    }

    fn visit_block_mut(&mut self, block: &mut syn::Block) {
        block.stmts.retain(|stmt| match stmt {
            Stmt::Item(item) => production_item(item),
            Stmt::Local(local) => !is_test_cfg(&local.attrs),
            Stmt::Macro(mac) => !is_test_cfg(&mac.attrs),
            Stmt::Expr(..) => true,
        });
        visit_mut::visit_block_mut(self, block);
    }
}

/// The attributes of any item kind.
pub(crate) fn item_attrs(item: &Item) -> &[Attribute] {
    match item {
        Item::Const(item) => &item.attrs,
        Item::Enum(item) => &item.attrs,
        Item::ExternCrate(item) => &item.attrs,
        Item::Fn(item) => &item.attrs,
        Item::ForeignMod(item) => &item.attrs,
        Item::Impl(item) => &item.attrs,
        Item::Macro(item) => &item.attrs,
        Item::Mod(item) => &item.attrs,
        Item::Static(item) => &item.attrs,
        Item::Struct(item) => &item.attrs,
        Item::Trait(item) => &item.attrs,
        Item::TraitAlias(item) => &item.attrs,
        Item::Type(item) => &item.attrs,
        Item::Union(item) => &item.attrs,
        Item::Use(item) => &item.attrs,
        _ => &[],
    }
}

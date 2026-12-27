//! Generated `sigo_protocol` types stay behind private boundaries: no client crate exposes them
//! in its public API, and `sigo-native` never names them (ADR-0087 section 10). The
//! `sigo-native -> sigo-protocol` dependency itself is a forbidden edge in the layer rule.

use std::collections::BTreeSet;

use syn::visit::{self, Visit};
use syn::{Fields, ImplItem, Item, TraitItem, UseTree, Visibility};

use crate::Violation;
use crate::metadata::Workspace;
use crate::source::{CrateSources, Sources, line};

const PROTOCOL: &str = "sigo_protocol";

/// Only sigo-protocol generates service messages. The RPC engine owns rpc.proto (ADR-0081).
pub(crate) fn generators(workspace: &Workspace) -> Vec<Violation> {
    let mut violations = Vec::new();
    for member in &workspace.members {
        if matches!(member.package.name.as_str(), "sigo-protocol" | "sigo-rpc") {
            continue;
        }
        for dep in &member.package.dependencies {
            if dep.kind.as_deref() != Some("dev")
                && matches!(
                    dep.name.as_str(),
                    "prost-build"
                        | "protox"
                        | "tonic-build"
                        | "tonic-prost-build"
                        | "protobuf-codegen"
                )
            {
                violations.push(Violation::new(
                    &member.manifest.path,
                    member.manifest.dependency_line(&dep.name),
                    format!("{} adds a second protocol generator ({}); generate messages and services in sigo-protocol (ADR-0107 section 5)", member.package.name, dep.name),
                ));
            }
        }
    }
    violations
}

pub(crate) fn check(sources: &Sources) -> Vec<Violation> {
    let mut violations = Vec::new();
    for krate in &sources.crates {
        if krate.name == "sigo-native" {
            native_violations(krate, &mut violations);
        } else if is_client(&krate.name) {
            client_violations(krate, &mut violations);
        }
    }
    violations
}

/// `sigo-<name>-client`, except the `sigo-service-*` clients, which speak the service protocol.
fn is_client(name: &str) -> bool {
    name.strip_prefix("sigo-")
        .and_then(|rest| rest.strip_suffix("-client"))
        .is_some_and(|middle| !middle.is_empty() && !name.starts_with("sigo-service-"))
}

fn native_violations(krate: &CrateSources, violations: &mut Vec<Violation>) {
    let names = BTreeSet::from([PROTOCOL.to_owned()]);
    for (path, file) in krate.production() {
        let mut finder = Mentions::new(&names);
        finder.visit_file(file);
        if let Some(at) = finder.first {
            violations.push(Violation::new(
                path,
                at,
                "generated protocol types (sigo_protocol) must never appear in sigo-native bindings: take the domain types from the client crate that owns the RPC (ADR-0087 section 10)",
            ));
        }
    }
}

fn client_violations(krate: &CrateSources, violations: &mut Vec<Violation>) {
    for (path, file) in krate.production() {
        let mut names = BTreeSet::from([PROTOCOL.to_owned()]);
        let mut imports = Imports { names: &mut names };
        imports.visit_file(file);
        let mut public = PublicItems {
            path,
            krate: &krate.name,
            names: &names,
            violations,
        };
        public.visit_file(file);
    }
}

/// Names a file imports from `sigo_protocol`: leaf names, renames and the crate alias.
struct Imports<'a> {
    names: &'a mut BTreeSet<String>,
}

impl Imports<'_> {
    fn leaves(&mut self, tree: &UseTree, parent: &str) {
        match tree {
            UseTree::Path(path) => self.leaves(&path.tree, &path.ident.to_string()),
            UseTree::Name(name) if name.ident == "self" => {
                self.names.insert(parent.to_owned());
            }
            UseTree::Name(name) => {
                self.names.insert(name.ident.to_string());
            }
            UseTree::Rename(rename) => {
                self.names.insert(rename.rename.to_string());
            }
            UseTree::Group(group) => {
                for tree in &group.items {
                    self.leaves(tree, parent);
                }
            }
            UseTree::Glob(_) => {}
        }
    }
}

impl<'ast> Visit<'ast> for Imports<'_> {
    fn visit_item_use(&mut self, item: &'ast syn::ItemUse) {
        match &item.tree {
            UseTree::Path(path) if path.ident == PROTOCOL => self.leaves(&path.tree, PROTOCOL),
            UseTree::Rename(rename) if rename.ident == PROTOCOL => {
                self.names.insert(rename.rename.to_string());
            }
            _ => {}
        }
    }
}

/// Finds the first path or use segment that names one of `names`.
struct Mentions<'a> {
    names: &'a BTreeSet<String>,
    first: Option<usize>,
}

impl<'a> Mentions<'a> {
    fn new(names: &'a BTreeSet<String>) -> Self {
        Self { names, first: None }
    }

    fn ident(&mut self, ident: &syn::Ident) {
        if self.first.is_none() && self.names.contains(&ident.to_string()) {
            self.first = Some(line(ident.span()));
        }
    }
}

impl<'ast> Visit<'ast> for Mentions<'_> {
    fn visit_path_segment(&mut self, segment: &'ast syn::PathSegment) {
        self.ident(&segment.ident);
        visit::visit_path_segment(self, segment);
    }

    fn visit_use_path(&mut self, path: &'ast syn::UsePath) {
        self.ident(&path.ident);
        visit::visit_use_path(self, path);
    }

    fn visit_use_name(&mut self, name: &'ast syn::UseName) {
        self.ident(&name.ident);
    }

    fn visit_use_rename(&mut self, rename: &'ast syn::UseRename) {
        self.ident(&rename.ident);
    }

    fn visit_item_extern_crate(&mut self, item: &'ast syn::ItemExternCrate) {
        self.ident(&item.ident);
    }
}

/// Reports `pub` items whose public surface names a protocol type.
struct PublicItems<'a> {
    path: &'a str,
    krate: &'a str,
    names: &'a BTreeSet<String>,
    violations: &'a mut Vec<Violation>,
}

impl PublicItems<'_> {
    fn exposes(&self, visit: impl FnOnce(&mut Mentions<'_>)) -> bool {
        let mut mentions = Mentions::new(self.names);
        visit(&mut mentions);
        mentions.first.is_some()
    }

    fn report(&mut self, at: proc_macro2::Span, kind: &str) {
        let krate = self.krate;
        let message = if kind == "use" {
            format!(
                "client crate '{krate}' must not re-export generated sigo_protocol types in its public API: re-export a domain type and convert at a private boundary (ADR-0087 section 10)"
            )
        } else {
            format!(
                "client crate '{krate}' public {kind} must not expose generated sigo_protocol types: take and return domain types, and convert in a private or pub(crate) function (ADR-0087 section 10)"
            )
        };
        self.violations
            .push(Violation::new(self.path, line(at), message));
    }

    fn item(&mut self, item: &Item) {
        let (vis, kind, exposed) = match item {
            Item::Use(item) => (
                &item.vis,
                "use",
                self.exposes(|m| m.visit_use_tree(&item.tree)),
            ),
            Item::Fn(item) => (
                &item.vis,
                "fn",
                self.exposes(|m| m.visit_signature(&item.sig)),
            ),
            Item::Struct(item) => (
                &item.vis,
                "struct",
                self.exposes(|m| {
                    m.visit_generics(&item.generics);
                    public_fields(&item.fields, m);
                }),
            ),
            Item::Enum(item) => (&item.vis, "enum", self.exposes(|m| m.visit_item_enum(item))),
            Item::Trait(item) => (
                &item.vis,
                "trait",
                self.exposes(|m| {
                    m.visit_generics(&item.generics);
                    for bound in &item.supertraits {
                        m.visit_type_param_bound(bound);
                    }
                    for trait_item in &item.items {
                        match trait_item {
                            TraitItem::Fn(item) => m.visit_signature(&item.sig),
                            TraitItem::Const(item) => m.visit_type(&item.ty),
                            TraitItem::Type(item) => m.visit_trait_item_type(item),
                            _ => {}
                        }
                    }
                }),
            ),
            Item::Type(item) => (&item.vis, "type", self.exposes(|m| m.visit_item_type(item))),
            Item::Const(item) => (&item.vis, "const", self.exposes(|m| m.visit_type(&item.ty))),
            Item::Static(item) => (
                &item.vis,
                "static",
                self.exposes(|m| m.visit_type(&item.ty)),
            ),
            _ => return,
        };
        if let (Visibility::Public(token), true) = (vis, exposed) {
            self.report(token.span, kind);
        }
    }
}

fn public_fields(fields: &Fields, mentions: &mut Mentions<'_>) {
    for field in fields {
        if matches!(field.vis, Visibility::Public(_)) {
            mentions.visit_type(&field.ty);
        }
    }
}

impl<'ast> Visit<'ast> for PublicItems<'_> {
    fn visit_item(&mut self, item: &'ast Item) {
        self.item(item);
        visit::visit_item(self, item);
    }

    fn visit_item_impl(&mut self, block: &'ast syn::ItemImpl) {
        // Inherent methods are public API; trait impls are checked through the trait and types.
        if block.trait_.is_none() {
            for item in &block.items {
                if let ImplItem::Fn(method) = item
                    && let Visibility::Public(token) = &method.vis
                    && self.exposes(|m| m.visit_signature(&method.sig))
                {
                    self.report(token.span, "fn");
                }
            }
        }
        visit::visit_item_impl(self, block);
    }
}

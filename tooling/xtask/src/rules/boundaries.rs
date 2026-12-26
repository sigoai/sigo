//! Production boundary checks (ADR-0103 section 6).

mod baseline;

use crate::Violation;
use crate::source::{SourceFile, Sources, line, path_text};
use baseline::Baseline;
use std::collections::{BTreeMap, BTreeSet};
use syn::visit::{self, Visit};
use syn::{Expr, ExprCall, FnArg, Pat, Signature, Stmt, Type, UseTree, Visibility};

pub(crate) fn check(sources: &Sources) -> Vec<Violation> {
    let mut baseline = match Baseline::load(&sources.root) {
        Ok(baseline) => baseline,
        Err(error) => return vec![error],
    };
    for krate in &sources.crates {
        for file in &krate.files {
            if let Some(ast) = &file.production {
                let mut module = Module::default();
                for name in file
                    .path
                    .split('/')
                    .skip_while(|name| *name != "src")
                    .skip(1)
                {
                    module.enter(name.trim_end_matches(".rs"), &krate.name);
                }
                let mut checks = Checks {
                    krate: &krate.name,
                    module,
                    file,
                    violations: BTreeMap::new(),
                    statement: 0,
                    imports: Vec::new(),
                    reasons: BTreeSet::new(),
                };
                checks.visit_file(ast);
                let relative = file
                    .path
                    .strip_prefix(&krate.dir)
                    .unwrap_or(&file.path)
                    .trim_start_matches('/');
                for (rule, findings) in checks.violations {
                    baseline.check(rule, &krate.name, relative, findings);
                }
            }
        }
    }
    baseline.finish()
}

#[derive(Default, Clone, Copy)]
struct Module {
    rpc: bool,
    ids: bool,
    conversion: bool,
}

impl Module {
    fn enter(&mut self, name: &str, krate: &str) {
        self.rpc |= name == "rpc" || name.starts_with("rpc_") || name.ends_with("_rpc");
        self.conversion |= matches!(
            name,
            "proto" | "conversions" | "conversion" | "proto_edge" | "wire"
        );
        self.ids |= self.rpc
            || matches!(name, "rows" | "sql_rows" | "row_mapping")
            || (krate == "sigo-cli" && matches!(name, "cli" | "args"));
    }
}

// Expand grouped imports once per lexical scope. A nested module must not shadow its
// sibling's aliases, and an aliased call must still resolve to its original function.
pub(super) fn imports(prefix: &str, tree: &UseTree, add: &mut impl FnMut(String, String)) {
    match tree {
        UseTree::Path(path) => imports(&format!("{prefix}{}::", path.ident), &path.tree, add),
        UseTree::Group(group) => {
            for tree in &group.items {
                imports(prefix, tree, add);
            }
        }
        UseTree::Name(name) if name.ident == "self" => {
            let path = prefix.trim_end_matches("::");
            if let Some(name) = path.rsplit("::").next() {
                add(name.to_owned(), path.to_owned());
            }
        }
        UseTree::Name(name) => add(name.ident.to_string(), format!("{prefix}{}", name.ident)),
        UseTree::Rename(rename) if rename.ident == "self" => add(
            rename.rename.to_string(),
            prefix.trim_end_matches("::").to_owned(),
        ),
        UseTree::Rename(rename) => add(
            rename.rename.to_string(),
            format!("{prefix}{}", rename.ident),
        ),
        UseTree::Glob(_) => add("*".to_owned(), prefix.trim_end_matches("::").to_owned()),
    }
}

struct Checks<'a> {
    krate: &'a str,
    module: Module,
    imports: Vec<BTreeMap<String, String>>,
    file: &'a SourceFile,
    violations: BTreeMap<&'static str, Vec<Violation>>,
    statement: usize,
    reasons: BTreeSet<usize>,
}

impl Checks<'_> {
    fn scope<'a>(&mut self, items: impl Iterator<Item = &'a syn::Item>) {
        let mut names = BTreeMap::new();
        for item in items {
            match item {
                syn::Item::Use(item) => imports("", &item.tree, &mut |name, path| {
                    if name == "*" {
                        let symbol = match path.as_str() {
                            "std::sync::mpsc" => "channel",
                            "sigo_rpc" | "sigo_rpc::wire" => "Trailer",
                            _ => return,
                        };
                        names
                            .entry(symbol.to_owned())
                            .or_insert_with(|| format!("{path}::{symbol}"));
                    } else {
                        names.insert(name, path);
                    }
                }),
                syn::Item::ExternCrate(item) => {
                    let name = item.rename.as_ref().map_or(&item.ident, |(_, alias)| alias);
                    names.insert(name.to_string(), item.ident.to_string());
                }
                _ => {}
            }
        }
        self.imports.push(names);
    }

    fn resolve(&self, path: &syn::Path) -> String {
        let text = path_text(path);
        let Some(first) = path.segments.first() else {
            return text;
        };
        let name = first.ident.to_string();
        let alias = self.imports.iter().rev().find_map(|scope| scope.get(&name));
        if let Some(alias) = alias {
            text.replacen(&name, alias, 1)
        } else {
            text
        }
    }

    fn report(&mut self, rule: &'static str, at: usize, message: impl Into<String>) {
        self.violations
            .entry(rule)
            .or_default()
            .push(Violation::new(&self.file.path, at, message));
    }

    fn wire(&mut self, at: usize, path: &str) {
        if !self.module.rpc
            && !matches!(self.krate, "sigo-rpc" | "sigo-protocol")
            && ["sigo_rpc::Trailer", "sigo_rpc::wire::Trailer"]
                .iter()
                .any(|name| {
                    path == *name
                        || path
                            .strip_prefix(name)
                            .is_some_and(|rest| rest.starts_with("::"))
                })
        {
            self.report("trailer", at, "sigo_rpc::Trailer outside an RPC adapter; use a domain error and convert in rpc (ADR-0103 section 6)");
        }
        if !self.module.rpc
            && !self.module.conversion
            && (path == "sigo_protocol" || path.starts_with("sigo_protocol::"))
            && !matches!(
                self.krate,
                "sigo-protocol" | "sigo-cli" | "sigo-native" | "sigo-relay-initiator"
            )
            && !self.krate.ends_with("-client")
        {
            self.report("wire", at, "sigo_protocol outside an adapter; move wire types into rpc or a dedicated conversion module (ADR-0103 section 6)");
        }
    }

    fn blocking(&mut self, at: usize, resolved: &str) {
        if self.krate != "sigo-store" && resolved.starts_with("spawn_blocking") {
            self.report("blocking", at, format!("{resolved} outside sigo-store; use the async store or a thread joined by its owner (ADR-0103 section 6)"));
        }
    }

    fn id(&mut self, name: &syn::Ident, ty: &Type) {
        if self.module.ids || !name.to_string().ends_with("_id") {
            return;
        }
        let string = match ty {
            Type::Path(path) => path
                .path
                .segments
                .last()
                .is_some_and(|segment| segment.ident == "String"),
            Type::Reference(reference) => {
                matches!(&*reference.elem, Type::Path(path) if path.path.is_ident("str"))
            }
            _ => false,
        };
        if string {
            self.report("ids", line(name.span()), format!("{name} is a string ID; use a sigo-types newtype and parse at the boundary (ADR-0103 section 6)"));
        }
    }

    fn signature(&mut self, signature: &Signature) {
        for input in &signature.inputs {
            if let FnArg::Typed(arg) = input
                && let Pat::Ident(pattern) = &*arg.pat
            {
                self.id(&pattern.ident, &arg.ty);
            }
        }
    }

    fn reason(&mut self, at: usize) -> bool {
        let Some(previous) = at.checked_sub(2) else {
            return false;
        };
        self.file
            .text
            .lines()
            .nth(previous)
            .and_then(|text| text.trim_start().strip_prefix("// Unbounded: "))
            .is_some_and(|reason| !reason.trim().is_empty())
            && self.reasons.insert(at)
    }
}

fn visible(vis: &Visibility) -> bool {
    matches!(vis, Visibility::Public(_))
        || matches!(vis, Visibility::Restricted(vis) if vis.path.is_ident("crate"))
}

impl<'ast> Visit<'ast> for Checks<'_> {
    fn visit_file(&mut self, file: &'ast syn::File) {
        self.scope(file.items.iter());
        visit::visit_file(self, file);
        self.imports.pop();
    }

    fn visit_block(&mut self, block: &'ast syn::Block) {
        self.scope(block.stmts.iter().filter_map(|stmt| match stmt {
            Stmt::Item(item) => Some(item),
            _ => None,
        }));
        visit::visit_block(self, block);
        self.imports.pop();
    }

    fn visit_item_mod(&mut self, item: &'ast syn::ItemMod) {
        let previous = self.module;
        self.module.enter(&item.ident.to_string(), self.krate);
        if let Some((_, items)) = &item.content {
            self.scope(items.iter());
            visit::visit_item_mod(self, item);
            self.imports.pop();
        }
        self.module = previous;
    }

    fn visit_item_fn(&mut self, item: &'ast syn::ItemFn) {
        self.blocking(line(item.sig.ident.span()), &item.sig.ident.to_string());
        if visible(&item.vis) {
            self.signature(&item.sig);
        }
        visit::visit_item_fn(self, item);
    }

    fn visit_impl_item_fn(&mut self, item: &'ast syn::ImplItemFn) {
        self.blocking(line(item.sig.ident.span()), &item.sig.ident.to_string());
        if visible(&item.vis) {
            self.signature(&item.sig);
        }
        visit::visit_impl_item_fn(self, item);
    }

    fn visit_item_trait(&mut self, item: &'ast syn::ItemTrait) {
        for member in &item.items {
            if let syn::TraitItem::Fn(method) = member {
                self.blocking(line(method.sig.ident.span()), &method.sig.ident.to_string());
                if visible(&item.vis) {
                    self.signature(&method.sig);
                }
            }
        }
        visit::visit_item_trait(self, item);
    }

    fn visit_path(&mut self, path: &'ast syn::Path) {
        let resolved = self.resolve(path);
        self.wire(line(syn::spanned::Spanned::span(path)), &resolved);
        if let Some(name) = path.segments.last()
            && let Some(last) = resolved.rsplit("::").next()
        {
            self.blocking(line(name.ident.span()), last);
        }
        visit::visit_path(self, path);
    }

    fn visit_item_use(&mut self, item: &'ast syn::ItemUse) {
        let mut protocol = false;
        imports("", &item.tree, &mut |_, path| {
            if let Some(name) = path.rsplit("::").next() {
                self.blocking(line(item.use_token.span), name);
            }
            if path == "sigo_protocol" || path.starts_with("sigo_protocol::") {
                protocol = true;
            } else {
                self.wire(line(item.use_token.span), &path);
            }
        });
        if protocol {
            self.wire(line(item.use_token.span), "sigo_protocol");
        }
    }

    fn visit_item_extern_crate(&mut self, item: &'ast syn::ItemExternCrate) {
        self.wire(line(item.ident.span()), &item.ident.to_string());
    }

    fn visit_expr_method_call(&mut self, call: &'ast syn::ExprMethodCall) {
        self.blocking(line(call.method.span()), &call.method.to_string());
        visit::visit_expr_method_call(self, call);
    }

    fn visit_item_struct(&mut self, item: &'ast syn::ItemStruct) {
        for field in &item.fields {
            if visible(&field.vis)
                && let Some(name) = &field.ident
            {
                self.id(name, &field.ty);
            }
        }
        visit::visit_item_struct(self, item);
    }

    fn visit_stmt(&mut self, stmt: &'ast Stmt) {
        let previous = self.statement;
        self.statement = line(syn::spanned::Spanned::span(stmt));
        visit::visit_stmt(self, stmt);
        self.statement = previous;
    }

    fn visit_expr_call(&mut self, call: &'ast ExprCall) {
        if let Expr::Path(path) = &*call.func
            && let Some(name) = path.path.segments.last()
            && {
                let path = self.resolve(&path.path);
                path.ends_with("::unbounded_channel")
                    || path == "unbounded_channel"
                    || path == "std::sync::mpsc::channel"
                    || path.ends_with("::unbounded")
            }
        {
            let at = line(name.ident.span());
            if !self.reason(at) && !self.reason(self.statement) {
                self.report("unbounded", at, format!("{} has no reason; bound the queue or add // Unbounded: <reason> immediately above it (ADR-0103 section 6)", name.ident));
            }
        }
        visit::visit_expr_call(self, call);
    }
}

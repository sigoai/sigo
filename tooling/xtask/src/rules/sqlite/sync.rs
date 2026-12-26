//! Detect sync SQLite calls without treating every stream or lock as a store.

use std::collections::BTreeSet;

use syn::visit::{self, Visit};
use syn::{Expr, FnArg, Pat, Type};

use super::Opens;
use crate::Violation;

pub(super) fn is_store(name: &str) -> bool {
    matches!(
        name,
        "SqliteStore" | "sigo_store::SqliteStore" | "sigo_store::store::SqliteStore"
    )
}

// A handle often crosses files through a struct field (e.g. database.sqlite).
#[derive(Default)]
pub(super) struct Fields {
    pub names: BTreeSet<String>,
}

impl<'ast> Visit<'ast> for Fields {
    fn visit_field(&mut self, field: &'ast syn::Field) {
        if let Some(name) = &field.ident
            && let Type::Path(path) = &field.ty
            && is_store(&crate::source::path_text(&path.path))
        {
            self.names.insert(name.to_string());
        }
    }
}

impl Opens<'_> {
    pub(super) fn sync_access(&mut self, at: usize, method: &str) {
        if self.krate == "sigo-store"
            || self.offline
            || !matches!(method, "open" | "read" | "write" | "close")
        {
            return;
        }
        self.errors.push(Violation::new(
            self.file,
            at,
            format!("synchronous SQLite SqliteStore::{method} blocks the caller; use {method}_async (ADR-0103 section 6)"),
        ));
    }

    pub(super) fn store_type(&self, ty: &Type) -> bool {
        let path = match ty {
            Type::Reference(reference) => return self.store_type(&reference.elem),
            Type::Path(path) => &path.path,
            _ => return false,
        };
        if is_store(&self.resolve(path)) {
            return true;
        }
        let Some(segment) = path.segments.last() else {
            return false;
        };
        if !matches!(
            segment.ident.to_string().as_str(),
            "Option" | "Result" | "Arc"
        ) {
            return false;
        }
        let syn::PathArguments::AngleBracketed(args) = &segment.arguments else {
            return false;
        };
        matches!(args.args.first(), Some(syn::GenericArgument::Type(inner)) if self.store_type(inner))
    }

    pub(super) fn store_expr(&self, expr: &Expr) -> bool {
        match expr {
            Expr::Path(path) => self.stores.contains(&self.resolve(&path.path)),
            Expr::Field(field) => {
                matches!(&field.member, syn::Member::Named(name) if self.fields.contains(&name.to_string()) || self.stores.contains(&name.to_string()))
            }
            Expr::Call(call) => matches!(&*call.func, Expr::Path(path) if {
                let name = self.resolve(&path.path);
                name.rsplit_once("::").is_some_and(|(ty, method)| is_store(ty) && matches!(method, "open" | "open_async"))
                    || self.returns_store.contains(&name)
            }),
            Expr::MethodCall(call) => {
                self.returns_store.contains(&call.method.to_string())
                    || (matches!(
                        call.method.to_string().as_str(),
                        "clone" | "take" | "as_ref" | "unwrap" | "expect" | "map_err"
                    ) && self.store_expr(&call.receiver))
            }
            Expr::Try(inner) => self.store_expr(&inner.expr),
            Expr::Await(inner) => self.store_expr(&inner.base),
            Expr::Reference(inner) => self.store_expr(&inner.expr),
            Expr::Paren(inner) => self.store_expr(&inner.expr),
            Expr::Match(inner) => inner.arms.iter().any(|arm| self.store_expr(&arm.body)),
            _ => false,
        }
    }

    pub(super) fn local_store(&mut self, local: &syn::Local) {
        let (pat, typed) = match &local.pat {
            Pat::Type(typed) => (&*typed.pat, self.store_type(&typed.ty)),
            pat => (pat, false),
        };
        if let Pat::Ident(name) = pat {
            let name = name.ident.to_string();
            if typed
                || local
                    .init
                    .as_ref()
                    .is_some_and(|init| self.store_expr(&init.expr))
            {
                self.stores.insert(name);
            } else {
                self.stores.remove(&name);
            }
        }
    }

    pub(super) fn function_scope(
        &mut self,
        sig: &syn::Signature,
        block: &syn::Block,
        visit: impl FnOnce(&mut Self),
    ) {
        let previous = std::mem::replace(&mut self.function, sig.ident.to_string());
        let stores = self.stores.clone();
        let offline = self.offline;
        self.offline = self.krate == "sigo-cli" && sig.asyncness.is_none() && {
            let mut runtime = Runtime {
                checks: self,
                present: false,
            };
            runtime.visit_block(block);
            !runtime.present
        };
        if let syn::ReturnType::Type(_, ty) = &sig.output
            && self.store_type(ty)
        {
            self.returns_store.insert(self.function.clone());
        }
        for input in &sig.inputs {
            if let FnArg::Typed(arg) = input
                && let Pat::Ident(name) = &*arg.pat
                && self.store_type(&arg.ty)
            {
                self.stores.insert(name.ident.to_string());
            }
        }
        visit(self);
        self.function = previous;
        self.stores = stores;
        self.offline = offline;
    }
}

struct Runtime<'a, 'b> {
    checks: &'a Opens<'b>,
    present: bool,
}

impl<'ast> Visit<'ast> for Runtime<'_, '_> {
    fn visit_path(&mut self, path: &'ast syn::Path) {
        self.present |= self.checks.resolve(path).starts_with("tokio::");
        visit::visit_path(self, path);
    }

    fn visit_expr_async(&mut self, _: &'ast syn::ExprAsync) {
        self.present = true;
    }

    fn visit_expr_method_call(&mut self, call: &'ast syn::ExprMethodCall) {
        self.present |= call.method == "block_on";
        visit::visit_expr_method_call(self, call);
    }
}

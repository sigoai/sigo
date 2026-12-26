//! Pair Clippy's local expectations with stable function names and measured body lines.

use std::collections::BTreeSet;

use quote::ToTokens;
use syn::visit::{self, Visit};
use syn::{Attribute, Block, Signature};

use super::Baseline;
use crate::Violation;
use crate::source::{line, lint_levels};

pub(super) struct Functions<'a> {
    pub path: &'a str,
    pub lines: &'a BTreeSet<usize>,
    pub limit: usize,
    pub baseline: &'a mut Baseline,
    pub scope: Vec<String>,
    pub paired: BTreeSet<(usize, usize)>,
}

fn exemption(attr: &Attribute) -> Option<String> {
    lint_levels(attr).into_iter().find_map(|(level, lints)| {
        (matches!(level.as_str(), "allow" | "expect")
            && lints.iter().any(|lint| lint == "clippy::too_many_lines"))
        .then_some(level)
    })
}

impl Functions<'_> {
    fn check(&mut self, attrs: &[Attribute], sig: &Signature, body: &Block) {
        let name = sig.ident.to_string();
        let qualified = self
            .scope
            .iter()
            .map(String::as_str)
            .chain([name.as_str()])
            .collect::<Vec<_>>()
            .join("::");
        let key = format!("{}#{qualified}", self.path);
        let start = body.brace_token.span.open().start().line;
        let end = body.brace_token.span.close().start().line;
        // Clippy measures the async block itself, including its delimiters. For a
        // synchronous function it measures the lines between the two braces.
        let count = if sig.asyncness.is_some() {
            self.lines.range(start..=end).count()
        } else {
            self.lines.range(start + 1..end.max(start + 1)).count()
        };
        let at = line(sig.fn_token.span);
        let matched = self.baseline.check(
            "functions",
            &key,
            (self.path, at),
            &format!("function {qualified}"),
            count,
            self.limit,
        );
        if matched {
            if let Some(attr) = attrs
                .iter()
                .find(|attr| exemption(attr).as_deref() == Some("expect"))
            {
                let position = attr.pound_token.span.start();
                self.paired.insert((position.line, position.column));
            } else {
                self.baseline.violations.push(Violation::new(self.path, at, format!("function {qualified} has {count} production lines, limit {}; pair its baseline with a local expect(clippy::too_many_lines) or split by responsibility (ADR-0103 section 8)", self.limit)));
            }
        }
        for attr in attrs {
            self.visit_attribute(attr);
        }
        self.scope.push(name);
        self.visit_block(body);
        self.scope.pop();
    }
}

impl<'ast> Visit<'ast> for Functions<'_> {
    fn visit_item_fn(&mut self, item: &'ast syn::ItemFn) {
        self.check(&item.attrs, &item.sig, &item.block);
    }

    fn visit_impl_item_fn(&mut self, item: &'ast syn::ImplItemFn) {
        self.check(&item.attrs, &item.sig, &item.block);
    }

    fn visit_trait_item_fn(&mut self, item: &'ast syn::TraitItemFn) {
        if let Some(body) = &item.default {
            self.check(&item.attrs, &item.sig, body);
        }
    }

    fn visit_item_mod(&mut self, item: &'ast syn::ItemMod) {
        self.scope.push(item.ident.to_string());
        visit::visit_item_mod(self, item);
        self.scope.pop();
    }

    fn visit_item_trait(&mut self, item: &'ast syn::ItemTrait) {
        self.scope.push(item.ident.to_string());
        visit::visit_item_trait(self, item);
        self.scope.pop();
    }

    fn visit_item_impl(&mut self, item: &'ast syn::ItemImpl) {
        let ty = item.self_ty.to_token_stream().to_string();
        let scope = item.trait_.as_ref().map_or_else(
            || ty.clone(),
            |(path, _)| format!("<{ty} as {}>", path.to_token_stream()),
        );
        self.scope.push(scope);
        visit::visit_item_impl(self, item);
        self.scope.pop();
    }

    fn visit_attribute(&mut self, attr: &'ast Attribute) {
        let position = attr.pound_token.span.start();
        if let Some(level) = exemption(attr)
            && !self.paired.contains(&(position.line, position.column))
        {
            self.baseline.violations.push(Violation::new(self.path, position.line, format!("unpaired {level}(clippy::too_many_lines), limit {} production lines; remove the exemption and split by responsibility (ADR-0103 section 8)", self.limit)));
        }
    }
}

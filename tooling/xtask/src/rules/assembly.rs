//! Process shells assemble services and adapters (ADR-0107 sections 3 and 4).

use syn::visit::{self, Visit};
use syn::{Item, Meta, Token, punctuated::Punctuated};

use super::boundaries::imports;
use crate::Violation;
use crate::source::{Sources, line};

const DAEMON_MODULES: &[&str] = &[
    "access_ports",
    "conversations_port",
    "daemon",
    "drain",
    "files_wiring",
    "foreground",
    "handoff",
    "inbox_wiring",
    "notifications_wiring",
    "peer",
    "peer_environment_wiring",
    "relay",
    "rpc_auth",
    "rpc_router",
    "rpc_server",
    "session_prompts",
    "streams",
    "supervision",
    "workbench_wiring",
    "workspace_replica_wiring",
];

pub(crate) fn check(sources: &Sources) -> Vec<Violation> {
    let mut violations = Vec::new();
    for krate in &sources.crates {
        for (path, file) in krate.production() {
            let relative = path
                .strip_prefix(&krate.dir)
                .unwrap_or(path)
                .trim_start_matches('/');
            match krate.name.as_str() {
                "sigo-daemon" => {
                    for item in &file.items {
                        if let Item::Mod(module) = item
                            && relative == "src/lib.rs"
                            && !DAEMON_MODULES.contains(&module.ident.to_string().as_str())
                        {
                            violations.push(Violation::new(path, line(module.ident.span()),
                                format!("unexpected daemon root module '{}'; put subsystem implementations in their owning crate (ADR-0107 section 3)", module.ident)));
                        }
                    }
                    for item in &file.items {
                        if let Item::Struct(item) = item
                            && item.ident == "DaemonWiring"
                        {
                            violations.push(Violation::new(path, line(item.ident.span()),
                                "DaemonWiring couples subsystems; keep wiring with each service (ADR-0107 section 3)"));
                        }
                    }
                }
                "sigo-native" if relative == "src/lib.rs" => {
                    for item in &file.items {
                        if let Item::Mod(module) = item
                            && module.ident.to_string().starts_with("automation")
                            && !module.attrs.iter().any(|attr| {
                                attr.path().is_ident("cfg")
                                    && attr.parse_args::<Meta>().is_ok_and(requires_automation)
                            })
                        {
                            violations.push(Violation::new(path, line(module.ident.span()),
                                "gate the automation module with #[cfg(feature = \"automation\")] (ADR-0107 section 4)"));
                        }
                    }
                }
                "sigo-native" if relative.starts_with("src/appkit/") => {
                    References {
                        path,
                        appkit: true,
                        violations: &mut violations,
                    }
                    .visit_file(file);
                }
                name if name.ends_with("-client")
                    || matches!(name, "sigo-desktop-supervisor" | "sigo-desktop-updater") =>
                {
                    References {
                        path,
                        appkit: false,
                        violations: &mut violations,
                    }
                    .visit_file(file);
                }
                _ => {}
            }
        }
    }
    violations
}

fn requires_automation(meta: Meta) -> bool {
    match meta {
        Meta::NameValue(value) if value.path.is_ident("feature") => {
            matches!(value.value, syn::Expr::Lit(lit) if matches!(lit.lit, syn::Lit::Str(ref feature) if feature.value() == "automation"))
        }
        Meta::List(list) if list.path.is_ident("all") || list.path.is_ident("any") => {
            let Ok(args) = list.parse_args_with(Punctuated::<Meta, Token![,]>::parse_terminated)
            else {
                return false;
            };
            if list.path.is_ident("all") {
                args.into_iter().any(requires_automation)
            } else {
                !args.is_empty() && args.into_iter().all(requires_automation)
            }
        }
        _ => false,
    }
}

struct References<'a> {
    path: &'a str,
    appkit: bool,
    violations: &'a mut Vec<Violation>,
}

impl References<'_> {
    fn check(&mut self, path: &str, at: usize) {
        let message = if self.appkit
            && path
                .split("::")
                .any(|part| part == "controller" || part.ends_with("Controller"))
        {
            "AppKit must not call controllers; implement a port and send events through it (ADR-0107 section 4)"
        } else if !self.appkit
            && (path == "nsh" || path.starts_with("nsh_") || path.starts_with("nsh::"))
        {
            "controllers must not depend on NSH; move platform access to sigo-native (ADR-0107 section 4)"
        } else {
            return;
        };
        self.violations.push(Violation::new(self.path, at, message));
    }
}

impl<'ast> Visit<'ast> for References<'_> {
    fn visit_item_use(&mut self, item: &'ast syn::ItemUse) {
        imports("", &item.tree, &mut |_, path| {
            self.check(&path, line(item.use_token.span));
        });
    }

    fn visit_path(&mut self, path: &'ast syn::Path) {
        self.check(
            &crate::source::path_text(path),
            line(syn::spanned::Spanned::span(path)),
        );
        visit::visit_path(self, path);
    }
}

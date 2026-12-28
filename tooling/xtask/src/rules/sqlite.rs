//! SQLite ownership (ADR-0107 sections 2 and 8).

mod sync;

use std::collections::{BTreeMap, BTreeSet};

use syn::spanned::Spanned;
use syn::visit::{self, Visit};

use super::boundaries::imports;
use crate::Violation;
use crate::metadata::Workspace;
use crate::source::{Sources, line, path_text};

fn environment_host(name: &str) -> bool {
    matches!(
        name,
        "sigo-daemon"
            | "sigo-cli"
            | "sigo-environment"
            | "sigo-environment-store"
            | "sigo-runtime-supervisor"
    )
}

pub(crate) fn dependencies(workspace: &Workspace) -> Vec<Violation> {
    let mut errors = Vec::new();
    for member in &workspace.members {
        let krate = member.package.name.as_str();
        for dep in &member.package.dependencies {
            if dep.kind.as_deref() == Some("dev") {
                continue;
            }
            let allowed = match dep.name.as_str() {
                "sigo-environment-store" => {
                    environment_host(krate)
                        || matches!(
                            krate,
                            "sigo"
                                | "sigo-terminal-streams"
                                | "sigo-explainers"
                                | "sigo-relay-host"
                        )
                }
                "rusqlite" => matches!(
                    krate,
                    "sigo-store"
                        | "sigo-access"
                        | "sigo-environment-store"
                        | "sigo-workspace-replica"
                        | "sigo-inbox"
                        | "sigo-notifications"
                        | "sigo-attempts"
                        | "sigo-bots"
                        | "sigo-runtime"
                        | "sigo-chat-apps"
                        | "sigo-connectors"
                        | "sigo-model-access"
                        | "sigo-skills"
                        | "sigo-routines"
                        | "sigo-tasks"
                        | "sigo-explainers"
                        | "sigo-cli"
                        | "sigo-updater"
                        // Reads the database of OpenCode, which is no store of Sigo (ADR-0119).
                        | "sigo-conversations"
                ),
                "libsqlite3-sys" => false,
                _ => continue,
            };
            if !allowed {
                errors.push(Violation::new(&member.manifest.path, member.manifest.dependency_line(&dep.name),
                    format!("{krate} cannot depend on {} in production; use the owning SQLite store's API (ADR-0107 section 2)", dep.name)));
            }
        }
    }
    errors
}

pub(crate) fn check(sources: &Sources) -> Vec<Violation> {
    let mut errors = Vec::new();
    for krate in &sources.crates {
        let mut fields = sync::Fields::default();
        for (_, ast) in krate.production() {
            fields.visit_file(ast);
        }
        for (file, ast) in krate.production() {
            let mut checks = Opens {
                krate: &krate.name,
                file,
                relative: file
                    .strip_prefix(&krate.dir)
                    .unwrap_or(file)
                    .trim_start_matches('/'),
                function: String::new(),
                constants: BTreeMap::new(),
                names: BTreeMap::new(),
                fields: &fields.names,
                stores: BTreeSet::new(),
                returns_store: BTreeSet::new(),
                offline: false,
                errors: &mut errors,
            };
            checks.visit_file(ast);
        }
    }
    errors
}

struct Opens<'a> {
    krate: &'a str,
    file: &'a str,
    relative: &'a str,
    function: String,
    constants: BTreeMap<String, String>,
    names: BTreeMap<String, String>,
    fields: &'a BTreeSet<String>,
    stores: BTreeSet<String>,
    returns_store: BTreeSet<String>,
    offline: bool,
    errors: &'a mut Vec<Violation>,
}

impl Opens<'_> {
    fn record_path(&mut self, name: &syn::Ident, value: &syn::Expr) {
        let mut paths = Paths {
            constants: &self.constants,
            files: Vec::new(),
        };
        paths.visit_expr(value);
        if let Some(file) = paths.files.into_iter().next() {
            self.constants.insert(name.to_string(), file);
        }
    }

    fn resolve(&self, path: &syn::Path) -> String {
        let text = path_text(path);
        let Some(first) = path.segments.first() else {
            return text;
        };
        let name = first.ident.to_string();
        self.names
            .get(&name)
            .map_or_else(|| text.clone(), |alias| text.replacen(&name, alias, 1))
    }
}

// The low-level entry points accept arbitrary paths. Grant each one only to the
// function that selects the physical file. Namespace owners receive a connection.
fn owner(krate: &str, file: &str, function: &str) -> Option<&'static str> {
    Some(match (krate, file, function) {
        (
            "sigo-store",
            "src/store.rs",
            "open_writer"
            | "write_once_async"
            | "open_query_only_existing"
            | "checkout"
            | "read_existing_async"
            | "verify_existing_wal_database",
        )
        | (
            "sigo-store",
            "src/migrations.rs",
            "snapshot_connection_to_path" | "snapshot_sqlite_database" | "rehearse_and_apply",
        )
        | (
            "sigo-store",
            "src/maintenance.rs",
            "inspect_ledger" | "rehearse" | "verify" | "snapshot",
        ) => "sigo-store infrastructure",
        ("sigo-store", "src/instance_lock.rs", "open_lock_conn" | "read_live_holder") => {
            "instance.lock"
        }
        ("sigo-store", "src/registration.rs", "acquire_registration_lock") => {
            "daemon-registration.lock"
        }
        ("sigo-store", "src/checkouts.rs", "register" | "marker" | "recent") => {
            "explainer-source-checkouts.sqlite3"
        }
        (
            "sigo-access",
            "src/store/mod.rs",
            "open_rw" | "open_ro_verified" | "revocation_epoch" | "revocation_epoch_async",
        ) => "access.sqlite",
        ("sigo-environment-store", "src/environment_store.rs", "read" | "write" | "offline")
        | ("sigo-environment-store", "src/environment_store/snapshot.rs", "read_sqlite_snapshot") => {
            "environment.sqlite"
        }
        ("sigo-environment-store", "src/environment_store.rs", "acquire_account_link_lock") => {
            "account-link.lock"
        }
        (
            "sigo-notifications",
            "src/store/mod.rs",
            "rehearse_store" | "with_existing" | "open_rw",
        ) => "notifications.sqlite",
        ("sigo-inbox", "src/marks.rs", "ensure_open") => "inbox.sqlite",
        (
            "sigo-workspace-replica",
            "src/store/mod.rs",
            "pending_services_if_exists" | "open_with_clock",
        )
        | ("sigo-workspace-replica", "src/completion.rs", "read_sqlite_snapshot") => {
            "workspace-replica.sqlite"
        }
        ("sigo-workspace-replica", "src/store/backend.rs", "open_in_memory") => "in-memory replica",
        ("sigo-bots", "src/store.rs", "open_path" | "repair_pre_rust_bots")
        | (
            "sigo-runtime",
            "src/namespace.rs",
            "open" | "drifted_capabilities" | "inspect_connectors" | "inspect_connectors_async",
        ) => "bots.sqlite",
        ("sigo-explainers", "src/explainer_follow_ups/ledger.rs", "open") => "ledger.sqlite",
        ("sigo-explainers", "src/explainer_outbox/store.rs", "open") => "explainer-outbox.sqlite",
        ("sigo-cli", "src/credential_store.rs", "with_lock") => "cli-credentials.lock",
        ("sigo-updater", "src/updater.rs", "acquire") => "update.lock",
        ("sigo-conversations", "src/opencode/store.rs", "open") => "opencode.db",
        _ => return None,
    })
}

fn maintenance_owner(krate: &str, file: &str, path: &str) -> bool {
    match (krate, file) {
        ("sigo-store", "src/maintenance.rs")
        | ("sigo-daemon", "src/daemon.rs" | "src/supervision.rs")
        | ("sigo-updater", "src/updater.rs")
        | ("sigo", "src/main.rs") => true,
        ("sigo-access", "src/lib.rs") => path.ends_with("::Access"),
        ("sigo-inbox", "src/lib.rs") => path.ends_with("::Inbox"),
        ("sigo-environment-store", "src/lib.rs") => path.ends_with("::Environment"),
        ("sigo-workspace-replica", "src/lib.rs") => path.ends_with("::WorkspaceReplica"),
        _ => false,
    }
}

fn raw_open(path: &str) -> bool {
    let (prefix, name) = path.rsplit_once("::").unwrap_or(("", path));
    if matches!(
        prefix,
        "rusqlite::Connection"
            | "sigo_store::SqliteStore"
            | "sigo_store::store::SqliteStore"
            | "Connection"
            | "SqliteStore"
    ) {
        return name.starts_with("open");
    }
    matches!(
        name,
        "open_query_only_existing"
            | "read_existing_async"
            | "write_once_async"
            | "verify_existing_wal_database"
            | "snapshot_sqlite_database"
    )
}

impl<'ast> Visit<'ast> for Opens<'_> {
    fn visit_item_const(&mut self, item: &'ast syn::ItemConst) {
        self.record_path(&item.ident, &item.expr);
        visit::visit_item_const(self, item);
    }

    fn visit_local(&mut self, local: &'ast syn::Local) {
        self.local_store(local);
        if let syn::Pat::Ident(name) = &local.pat
            && let Some(init) = &local.init
        {
            self.record_path(&name.ident, &init.expr);
        }
        visit::visit_local(self, local);
    }

    fn visit_item_type(&mut self, item: &'ast syn::ItemType) {
        if let syn::Type::Path(alias) = &*item.ty {
            self.names
                .insert(item.ident.to_string(), self.resolve(&alias.path));
        }
        visit::visit_item_type(self, item);
    }

    fn visit_field(&mut self, field: &'ast syn::Field) {
        if let Some(name) = &field.ident
            && self.store_type(&field.ty)
        {
            self.stores.insert(name.to_string());
        }
    }

    fn visit_item_mod(&mut self, item: &'ast syn::ItemMod) {
        let names = self.names.clone();
        let constants = self.constants.clone();
        let stores = self.stores.clone();
        visit::visit_item_mod(self, item);
        self.names = names;
        self.constants = constants;
        self.stores = stores;
    }

    fn visit_block(&mut self, block: &'ast syn::Block) {
        let names = self.names.clone();
        let constants = self.constants.clone();
        let stores = self.stores.clone();
        visit::visit_block(self, block);
        self.names = names;
        self.constants = constants;
        self.stores = stores;
    }

    fn visit_item_fn(&mut self, item: &'ast syn::ItemFn) {
        self.function_scope(&item.sig, &item.block, |checks| {
            visit::visit_item_fn(checks, item);
        });
    }

    fn visit_impl_item_fn(&mut self, item: &'ast syn::ImplItemFn) {
        self.function_scope(&item.sig, &item.block, |checks| {
            visit::visit_impl_item_fn(checks, item);
        });
    }

    fn visit_item_extern_crate(&mut self, item: &'ast syn::ItemExternCrate) {
        if let Some((_, name)) = &item.rename {
            self.names.insert(name.to_string(), item.ident.to_string());
        }
    }

    fn visit_item_use(&mut self, item: &'ast syn::ItemUse) {
        imports("", &item.tree, &mut |name, path| {
            if name == "*" {
                let symbol = match path.as_str() {
                    "sigo_store::maintenance" => "Database",
                    "sigo_store" | "sigo_store::store" => "SqliteStore",
                    "rusqlite" => "Connection",
                    _ => return,
                };
                self.names
                    .insert(symbol.to_owned(), format!("{path}::{symbol}"));
            } else {
                let path = if let Some((prefix, rest)) = path.split_once("::")
                    && let Some(alias) = self.names.get(prefix)
                {
                    format!("{alias}::{rest}")
                } else {
                    path
                };
                self.names.insert(name, path);
            }
        });
    }

    fn visit_expr_call(&mut self, call: &'ast syn::ExprCall) {
        if let syn::Expr::Path(expr) = &*call.func
            && raw_open(&self.resolve(&expr.path))
            && let Some(file) = owner(self.krate, self.relative, &self.function)
            && let Some(arg) = call.args.first()
        {
            let mut paths = Paths {
                constants: &self.constants,
                files: Vec::new(),
            };
            paths.visit_expr(arg);
            for path in paths.files {
                if path != file {
                    self.errors.push(Violation::new(
                        self.file,
                        line(call.span()),
                        format!("SQLite owner of {file} cannot open {path} (ADR-0107 section 8)"),
                    ));
                }
            }
        }
        visit::visit_expr_call(self, call);
    }

    fn visit_expr_method_call(&mut self, call: &'ast syn::ExprMethodCall) {
        let method = call.method.to_string();
        if matches!(method.as_str(), "read" | "write" | "close") && self.store_expr(&call.receiver)
        {
            self.sync_access(line(call.method.span()), &method);
        }
        visit::visit_expr_method_call(self, call);
    }

    fn visit_expr_path(&mut self, expr: &'ast syn::ExprPath) {
        let path = self.resolve(&expr.path);
        if let Some((ty, method)) = path.rsplit_once("::")
            && sync::is_store(ty)
        {
            self.sync_access(line(expr.span()), method);
        }
        if path.starts_with("sigo_store::maintenance::Database::")
            && !maintenance_owner(self.krate, self.relative, &path)
        {
            self.errors.push(Violation::new(
                self.file,
                line(expr.span()),
                format!(
                    "SQLite maintenance {path} must go through the store owner (ADR-0107 section 8)"
                ),
            ));
        }
        let synchronous_store_open = path.strip_suffix("::open").is_some_and(sync::is_store);
        if raw_open(&path)
            && !synchronous_store_open
            && owner(self.krate, self.relative, &self.function).is_none()
        {
            self.errors.push(Violation::new(self.file, line(expr.span()), format!("unclassified SQLite open {path}; use the owning store's API (ADR-0107 section 8)")));
        }
        if (path.ends_with("AccessStore::new")
            || path.ends_with("AccessManager::new")
            || path.ends_with("OfflineAccess::new"))
            && !matches!(
                self.krate,
                "sigo-access" | "sigo-daemon" | "sigo-cli" | "sigo-runtime"
            )
        {
            self.errors.push(Violation::new(
                self.file,
                line(expr.span()),
                "access.sqlite belongs to sigo-access; use its owner port (ADR-0107 section 8)",
            ));
        }
        if path.ends_with("InboxMarksStore::new")
            && !matches!(self.krate, "sigo-inbox" | "sigo-daemon")
        {
            self.errors.push(Violation::new(
                self.file,
                line(expr.span()),
                "inbox.sqlite belongs to sigo-inbox; use its owner port (ADR-0107 section 8)",
            ));
        }
        if path.ends_with("NotificationsStore::new") && self.krate != "sigo-notifications" {
            self.errors.push(Violation::new(self.file, line(expr.span()), "notifications.sqlite belongs to sigo-notifications; use its owner port (ADR-0107 section 8)"));
        }
        if path.contains("WorkspaceReplicaStore::open") && self.krate != "sigo-workspace-replica" {
            self.errors.push(Violation::new(self.file, line(expr.span()), "workspace-replica.sqlite belongs to sigo-workspace-replica; use its owner port (ADR-0107 section 8)"));
        }
        if (path.ends_with("BotsStore::open_in_state_dir")
            || path.ends_with("BotsStore::open_path")
            || path.ends_with("BotStore::open_in_state_dir")
            || path.ends_with("BotStore::open_path"))
            && !matches!(self.krate, "sigo-bots" | "sigo-runtime")
        {
            self.errors.push(Violation::new(
                self.file,
                line(expr.span()),
                "bots.sqlite belongs to the Runtime; use the Runtime's API (ADR-0107 section 8)",
            ));
        }
        if path.ends_with("EnvironmentStore::new") && !environment_host(self.krate) {
            self.errors.push(Violation::new(self.file, line(expr.span()), "environment.sqlite belongs to the Host and CLI; ask the Host for the value (ADR-0107 section 2)"));
        }
        visit::visit_expr_path(self, expr);
    }
}

struct Paths<'a> {
    constants: &'a BTreeMap<String, String>,
    files: Vec<String>,
}

impl<'ast> Visit<'ast> for Paths<'_> {
    fn visit_lit_str(&mut self, value: &'ast syn::LitStr) {
        let value = value.value();
        if matches!(
            value.rsplit_once('.'),
            Some((_, "sqlite" | "sqlite3" | "lock"))
        ) {
            self.files.push(value);
        }
    }

    fn visit_expr_path(&mut self, expr: &'ast syn::ExprPath) {
        if let Some(name) = expr.path.segments.last()
            && let Some(value) = self.constants.get(&name.ident.to_string())
        {
            self.files.push(value.clone());
        }
    }
}

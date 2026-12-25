//! Every module that `sigo` reports as degraded has a name in Desktop and in the Web settings.
//! Without one the raw id reaches the user.

use std::collections::BTreeMap;

const DESKTOP: &str = include_str!("../../../../apps/desktop/src/computer/ComputerServiceCard.tsx");
const WEB: &str = include_str!("../../../../apps/web/src/features/settings/computer-service.ts");

/// The `["id", "Name"],` lines of `MODULE_NAMES`.
fn module_names(source: &str) -> BTreeMap<&str, &str> {
    let (_, table) = source.split_once("const MODULE_NAMES").unwrap();
    let (table, _) = table.split_once("]);").unwrap();
    table
        .lines()
        .filter_map(|line| line.trim().strip_prefix("[\"")?.strip_suffix("\"],"))
        .map(|entry| entry.split_once("\", \"").unwrap())
        .collect()
}

#[test]
fn every_degraded_module_has_the_same_name_in_every_client() {
    let mut modules: Vec<String> = sigo_daemon::supervised_modules()
        .into_iter()
        .map(str::to_owned)
        .chain(
            sigo_runtime::schema_plans()
                .iter()
                .map(|plan| format!("{}_store", plan.namespace)),
        )
        .collect();
    modules.sort();
    modules.dedup();
    let desktop = module_names(DESKTOP);
    assert_eq!(desktop.keys().copied().collect::<Vec<_>>(), modules);
    assert_eq!(desktop, module_names(WEB));
}

//! The addresses of the pages that native places open (ADR-0136).

use crate::slices::LocalTaskTarget;
use sigo_types::id::{BotId, EnvironmentId, ExplainerId};
use sigo_types::page_address::{Page, UnknownPage, build_page_address};

/// The address of a page for the Web surface. Empty when an ID cannot stand in an address, which
/// opens nothing.
fn route(page: Result<Page, UnknownPage>) -> String {
    page.map_or_else(
        |_| String::new(),
        |page| build_page_address(&page.into(), None),
    )
}

/// The page of one Bot, at its Main conversation.
#[must_use]
pub fn bot_route(bot_id: &BotId, environment_id: &EnvironmentId) -> String {
    let page = || {
        Ok(Page::Bot {
            environment_id: environment_id.as_str().parse()?,
            bot_id: bot_id.as_str().parse()?,
            conversation: None,
            outside: None,
            decision: None,
            task: None,
            message: None,
            connectors: None,
        })
    };
    route(page())
}

/// The card of a Local Task, which the page draws over the window.
#[must_use]
pub fn local_task_route(target: &LocalTaskTarget) -> String {
    let page = || {
        Ok(Page::LocalTask {
            environment_id: target.environment_id.as_str().parse()?,
            bot_id: target.bot_id.as_str().parse()?,
            task_id: target.task_id.as_str().parse()?,
        })
    };
    route(page())
}

/// The New Bot dialog on a computer.
pub(crate) fn new_bot_route(environment_id: &EnvironmentId) -> String {
    route(
        environment_id
            .as_str()
            .parse()
            .map(|environment_id| Page::NewBot { environment_id }),
    )
}

/// The Tasks of a Workspace, or the page of all Workspaces when its address is not known.
pub(crate) fn workspace_route(address: Option<&str>) -> String {
    let page =
        address
            .and_then(|address| address.parse().ok())
            .map_or(Page::Workspaces, |address| Page::Tasks {
                address,
                view: None,
                label: None,
                status: None,
                find: None,
            });
    build_page_address(&page.into(), None)
}

pub(crate) fn explainer_route(explainer_id: &ExplainerId) -> String {
    route(
        explainer_id
            .as_str()
            .parse()
            .map(|explainer_id| Page::Explainer { explainer_id }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_workspace_opens_at_its_tasks_and_without_an_address_at_the_list() {
        assert_eq!(workspace_route(Some("edgex")), "/edgex/tasks");
        assert_eq!(workspace_route(None), "/workspaces");
    }

    #[test]
    fn an_id_is_escaped_and_one_that_no_address_can_hold_opens_nothing() {
        let environment = EnvironmentId::from_static("a/b");
        assert_eq!(
            bot_route(&BotId::from_static("iris"), &environment),
            "/computers/a%2Fb/bots/iris"
        );
        assert_eq!(bot_route(&BotId::from_static("new"), &environment), "");
    }
}

use sigo_types::page_address::{Page, PageAddress, UnknownPage, build_page_address};

use super::{
    CliError, ErrorCode, LIVE_HTTP_TIMEOUT, OutputWriter, Serialize, ServiceClient, ServiceOrigin,
    Workspace, launch_browser, read_service_origin,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WebOpenRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    url: &'a str,
}

// ---- `--web` URL resolution & browser launching ----

fn official_web_origin_for_service(service_origin: &str) -> Option<&'static str> {
    match service_origin {
        "https://api.sigo.sh" => Some("https://sigo.sh"),
        "https://api.staging.sigo.sh" => Some("https://staging.sigo.sh"),
        _ => None,
    }
}

pub(crate) async fn resolve_service_web_origin(service: &ServiceOrigin) -> Option<String> {
    if let Some(official) = official_web_origin_for_service(service.as_str()) {
        return Some(official.to_owned());
    }
    let client = ServiceClient::with_timeout(service.clone(), LIVE_HTTP_TIMEOUT).ok()?;
    let meta = client.discover().await.ok()?;
    let web = meta.web?;
    let parsed = ServiceOrigin::parse(&web).ok()?;
    (parsed.as_str() == web).then_some(web)
}

/// The link to a page of the Web app at `web`. It names `service` unless that is the one of the site.
pub(crate) fn web_page_url(web: &str, service: &str, page: Page) -> String {
    let default = (official_web_origin_for_service(service) == Some(web)).then_some(service);
    let address = PageAddress {
        service: Some(service.to_owned()),
        ..page.into()
    };
    format!("{web}{}", build_page_address(&address, default))
}

/// Opens a page of `workspace`, which `page` makes from the address of the Workspace.
pub(crate) async fn open_workspace_web(
    workspace: &Workspace,
    page: impl FnOnce(String) -> Result<Page, UnknownPage>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let Some(address) = workspace.address.clone() else {
        return Err(CliError::new(
            ErrorCode::Failed,
            "This Computer does not have the Workspace URL yet.",
            "Start the Computer service with `sigo daemon run` while you are online, then run the command again.",
        ));
    };
    let page = page(address).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "This resource has an invalid ID for a link.",
            "Open it from the Workspace in Sigo.",
        )
    })?;
    let service = read_service_origin()?;
    let Some(origin) = resolve_service_web_origin(&service).await else {
        return Err(CliError::new(
            ErrorCode::Failed,
            "No trusted Web origin is available for the resource.",
            "Check the Service configuration.",
        ));
    };
    let href = web_page_url(&origin, service.as_str(), page);
    if !launch_browser(&href).await {
        return Err(CliError::new(
            ErrorCode::Failed,
            "Could not start a browser.",
            format!("Open this address in your browser: {href}"),
        ));
    }
    output.result(
        &WebOpenRecord {
            record_type: "web_open",
            url: &href,
        },
        &href,
    );
    Ok(())
}

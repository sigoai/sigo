use super::{
    CliError, ErrorCode, LIVE_HTTP_TIMEOUT, OutputWriter, Path, Serialize, ServiceClient,
    ServiceOrigin, Url, WorkspaceId, launch_browser, read_service_origin,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WebOpenRecord<'a> {
    #[serde(rename = "type")]
    record_type: &'static str,
    url: &'a str,
}

// ---- `--web` URL resolution & browser launching ----

pub(crate) fn official_web_origin_for_service(service_origin: &str) -> Option<&'static str> {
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

pub async fn open_workspace_web(
    _state_dir: &Path,
    workspace_id: &WorkspaceId,
    resource: Option<(&str, &str)>,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let service = read_service_origin()?;
    let origin = resolve_service_web_origin(&service).await;
    let Some(origin) = origin else {
        return Err(CliError::new(
            ErrorCode::Failed,
            "No trusted Web origin is available for the resource.",
            "Check the Service configuration.",
        ));
    };

    let mut url = Url::parse(&origin).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "No trusted Web origin is available for the resource.",
            "Check the Service configuration or start the local Computer service.",
        )
    })?;
    url.set_path("/");
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("workspaces", workspace_id.as_str());
        if let Some((key, value)) = resource {
            pairs.append_pair(key, value);
        }
        pairs.append_pair("service", service.as_str());
    }

    let href = url.as_str().to_owned();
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

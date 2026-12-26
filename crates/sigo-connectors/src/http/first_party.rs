use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue, USER_AGENT};
use serde_json::{Value, json};
use sigo_types::id::ConnectorId;
use url::Url;

use super::{
    ConnectorHttpClient, ConnectorHttpError, ProviderToolResult, assert_allowed_connector_url,
    parse_json_response,
};

impl ConnectorHttpClient {
    pub(crate) async fn execute_first_party_tool(
        &self,
        connector_id: &ConnectorId,
        tool_name: &str,
        api_base_url: &str,
        access_token: &str,
        args: &Value,
    ) -> Result<ProviderToolResult, ConnectorHttpError> {
        assert_allowed_connector_url(api_base_url)?;
        let base = api_base_url.trim_end_matches('/');

        match connector_id.as_str() {
            "github" => {
                self.execute_github(connector_id, tool_name, base, access_token, args)
                    .await
            }
            "linear" => {
                self.execute_linear(connector_id, tool_name, base, access_token, args)
                    .await
            }
            "sentry" => {
                self.execute_sentry(connector_id, tool_name, base, access_token, args)
                    .await
            }
            "slack" => {
                self.execute_slack(connector_id, tool_name, base, access_token, args)
                    .await
            }
            _ => Err(ConnectorHttpError::InvalidArgument(format!(
                "Unsupported connector tool \"{tool_name}\" for \"{connector_id}\"."
            ))),
        }
    }

    async fn execute_github(
        &self,
        connector_id: &ConnectorId,
        tool_name: &str,
        base: &str,
        access_token: &str,
        args: &Value,
    ) -> Result<ProviderToolResult, ConnectorHttpError> {
        let mut headers = HeaderMap::new();
        headers.insert(
            ACCEPT,
            HeaderValue::from_static("application/vnd.github+json"),
        );
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        headers.insert(USER_AGENT, HeaderValue::from_static("sigo-connectors"));
        headers.insert(
            AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {access_token}"))
                .map_err(ConnectorHttpError::InvalidToken)?,
        );
        let owner = encode_path_segment(&read_string_arg(args, "owner")?);
        let repo = encode_path_segment(&read_string_arg(args, "repo")?);

        let resp = match tool_name {
            "github_list_issues" => {
                let mut url = Url::parse(&format!("{base}/repos/{owner}/{repo}/issues"))
                    .map_err(ConnectorHttpError::InvalidToolUrl)?;
                {
                    let mut qp = url.query_pairs_mut();
                    if let Some(state) = read_optional_string_arg(args, "state") {
                        qp.append_pair("state", &state);
                    }
                    if let Some(labels) = read_optional_string_arg(args, "labels") {
                        qp.append_pair("labels", &labels);
                    }
                }
                self.http.get(url).headers(headers).send().await
            }
            "github_get_pr" => {
                let pr = read_number_arg(args, "pullNumber")?;
                self.http
                    .get(format!("{base}/repos/{owner}/{repo}/pulls/{pr}"))
                    .headers(headers)
                    .send()
                    .await
            }
            "github_list_pr_checks" => {
                let git_ref = encode_path_segment(&read_string_arg(args, "ref")?);
                self.http
                    .get(format!(
                        "{base}/repos/{owner}/{repo}/commits/{git_ref}/check-runs"
                    ))
                    .headers(headers)
                    .send()
                    .await
            }
            "github_update_own_draft" => {
                let issue = read_number_arg(args, "issueNumber")?;
                let mut body = serde_json::Map::new();
                if let Some(v) = args.get("title").and_then(Value::as_str) {
                    body.insert("title".to_owned(), Value::String(v.to_owned()));
                }
                if let Some(v) = args.get("body").and_then(Value::as_str) {
                    body.insert("body".to_owned(), Value::String(v.to_owned()));
                }
                if let Some(v) = args.get("labels").and_then(Value::as_array) {
                    body.insert("labels".to_owned(), Value::Array(v.clone()));
                }
                self.http
                    .patch(format!("{base}/repos/{owner}/{repo}/issues/{issue}"))
                    .headers(headers)
                    .json(&Value::Object(body))
                    .send()
                    .await
            }
            "github_create_pr" => {
                let mut body = json!({
                    "title": read_string_arg(args, "title")?,
                    "head": read_string_arg(args, "head")?,
                    "base": read_string_arg(args, "base")?,
                    "body": read_optional_string_arg(args, "body").unwrap_or_default(),
                });
                if let Some(draft) = args.get("draft").and_then(Value::as_bool)
                    && let Some(fields) = body.as_object_mut()
                {
                    fields.insert("draft".to_owned(), Value::Bool(draft));
                }
                self.http
                    .post(format!("{base}/repos/{owner}/{repo}/pulls"))
                    .headers(headers)
                    .json(&body)
                    .send()
                    .await
            }
            "github_comment_issue" => {
                let issue = read_number_arg(args, "issueNumber")?;
                self.http
                    .post(format!(
                        "{base}/repos/{owner}/{repo}/issues/{issue}/comments"
                    ))
                    .headers(headers)
                    .json(&json!({ "body": read_string_arg(args, "body")? }))
                    .send()
                    .await
            }
            "github_merge_pr" => {
                let pr = read_number_arg(args, "pullNumber")?;
                let method = read_optional_string_arg(args, "mergeMethod")
                    .unwrap_or_else(|| "squash".to_owned());
                self.http
                    .put(format!("{base}/repos/{owner}/{repo}/pulls/{pr}/merge"))
                    .headers(headers)
                    .json(&json!({ "merge_method": method }))
                    .send()
                    .await
            }
            _ => {
                return Err(ConnectorHttpError::InvalidArgument(format!(
                    "Unsupported connector tool \"{tool_name}\" for \"{connector_id}\"."
                )));
            }
        }
        .map_err(|source| ConnectorHttpError::Transport { prefix: "", source })?;
        let data = parse_json_response(resp).await?;
        let text = serde_json::to_string(&data).unwrap_or_default();
        Ok(ProviderToolResult { text, data })
    }

    async fn execute_linear(
        &self,
        connector_id: &ConnectorId,
        tool_name: &str,
        base: &str,
        access_token: &str,
        args: &Value,
    ) -> Result<ProviderToolResult, ConnectorHttpError> {
        let (query, variables) = match tool_name {
            "linear_list_issues" => (
                "query ListIssues($first: Int, $teamKey: String, $label: String) { issues(first: $first) { nodes { id identifier title state { name } } } }",
                json!({
                    "first": args.get("first").and_then(Value::as_i64).unwrap_or(20),
                    "teamKey": read_optional_string_arg(args, "teamKey"),
                    "label": read_optional_string_arg(args, "label"),
                }),
            ),
            "linear_get_issue" => (
                "query GetIssue($id: String!) { issue(id: $id) { id identifier title description state { name } } }",
                json!({ "id": read_string_arg(args, "issueId")? }),
            ),
            "linear_update_issue_state" => (
                "mutation UpdateIssue($id: String!, $stateId: String!) { issueUpdate(id: $id, input: { stateId: $stateId }) { success issue { id state { id name } } } }",
                json!({
                    "id": read_string_arg(args, "issueId")?,
                    "stateId": read_string_arg(args, "stateId")?,
                }),
            ),
            "linear_comment_issue" => (
                "mutation CreateComment($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success comment { id body } } }",
                json!({
                    "issueId": read_string_arg(args, "issueId")?,
                    "body": read_string_arg(args, "body")?,
                }),
            ),
            _ => {
                return Err(ConnectorHttpError::InvalidArgument(format!(
                    "Unsupported connector tool \"{tool_name}\" for \"{connector_id}\"."
                )));
            }
        };
        let resp = self
            .http
            .post(format!("{base}/graphql"))
            .header(CONTENT_TYPE, "application/json")
            .header(AUTHORIZATION, format!("Bearer {access_token}"))
            .json(&json!({ "query": query, "variables": variables }))
            .send()
            .await
            .map_err(|source| ConnectorHttpError::Transport { prefix: "", source })?;
        let data = parse_json_response(resp).await?;
        let text = serde_json::to_string(&data).unwrap_or_default();
        Ok(ProviderToolResult { text, data })
    }

    async fn execute_sentry(
        &self,
        connector_id: &ConnectorId,
        tool_name: &str,
        base: &str,
        access_token: &str,
        args: &Value,
    ) -> Result<ProviderToolResult, ConnectorHttpError> {
        let mut headers = HeaderMap::new();
        headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        headers.insert(
            AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {access_token}"))
                .map_err(ConnectorHttpError::InvalidToken)?,
        );
        let resp = match tool_name {
            "sentry_list_issues" => {
                let org = encode_path_segment(&read_string_arg(args, "organizationSlug")?);
                let project = encode_path_segment(&read_string_arg(args, "projectSlug")?);
                let mut url = Url::parse(&format!("{base}/api/0/projects/{org}/{project}/issues/"))
                    .map_err(ConnectorHttpError::InvalidToolUrl)?;
                if let Some(q) = read_optional_string_arg(args, "query") {
                    url.query_pairs_mut().append_pair("query", &q);
                }
                self.http.get(url).headers(headers).send().await
            }
            "sentry_get_issue" => {
                let issue = encode_path_segment(&read_string_arg(args, "issueId")?);
                self.http
                    .get(format!("{base}/api/0/issues/{issue}/"))
                    .headers(headers)
                    .send()
                    .await
            }
            "sentry_update_issue_status" => {
                let issue = encode_path_segment(&read_string_arg(args, "issueId")?);
                let status = read_string_arg(args, "status")?;
                self.http
                    .put(format!("{base}/api/0/issues/{issue}/"))
                    .headers(headers)
                    .json(&json!({ "status": status }))
                    .send()
                    .await
            }
            "sentry_comment_issue" => {
                let issue = encode_path_segment(&read_string_arg(args, "issueId")?);
                let text = read_string_arg(args, "text")?;
                self.http
                    .post(format!("{base}/api/0/issues/{issue}/comments/"))
                    .headers(headers)
                    .json(&json!({ "text": text }))
                    .send()
                    .await
            }
            _ => {
                return Err(ConnectorHttpError::InvalidArgument(format!(
                    "Unsupported connector tool \"{tool_name}\" for \"{connector_id}\"."
                )));
            }
        }
        .map_err(|source| ConnectorHttpError::Transport { prefix: "", source })?;
        let data = parse_json_response(resp).await?;
        let text = serde_json::to_string(&data).unwrap_or_default();
        Ok(ProviderToolResult { text, data })
    }

    async fn execute_slack(
        &self,
        connector_id: &ConnectorId,
        tool_name: &str,
        base: &str,
        access_token: &str,
        args: &Value,
    ) -> Result<ProviderToolResult, ConnectorHttpError> {
        let mut headers = HeaderMap::new();
        headers.insert(
            CONTENT_TYPE,
            HeaderValue::from_static("application/json; charset=utf-8"),
        );
        headers.insert(
            AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {access_token}"))
                .map_err(ConnectorHttpError::InvalidToken)?,
        );
        let resp = match tool_name {
            "slack_list_channels" => {
                let limit = args.get("limit").and_then(Value::as_i64).unwrap_or(50);
                self.http
                    .get(format!("{base}/conversations.list?limit={limit}"))
                    .headers(headers)
                    .send()
                    .await
            }
            "slack_read_channel_history" => {
                let channel = encode_path_segment(&read_string_arg(args, "channel")?);
                let limit = args.get("limit").and_then(Value::as_i64).unwrap_or(20);
                self.http
                    .get(format!(
                        "{base}/conversations.history?channel={channel}&limit={limit}"
                    ))
                    .headers(headers)
                    .send()
                    .await
            }
            "slack_post_message" => {
                let mut body = json!({
                    "channel": read_string_arg(args, "channel")?,
                    "text": read_string_arg(args, "text")?,
                });
                if let Some(ts) = read_optional_string_arg(args, "threadTs")
                    && let Some(fields) = body.as_object_mut()
                {
                    fields.insert("thread_ts".to_owned(), Value::String(ts));
                }
                self.http
                    .post(format!("{base}/chat.postMessage"))
                    .headers(headers)
                    .json(&body)
                    .send()
                    .await
            }
            _ => {
                return Err(ConnectorHttpError::InvalidArgument(format!(
                    "Unsupported connector tool \"{tool_name}\" for \"{connector_id}\"."
                )));
            }
        }
        .map_err(|source| ConnectorHttpError::Transport { prefix: "", source })?;
        let data = parse_json_response(resp).await?;
        let text = serde_json::to_string(&data).unwrap_or_default();
        Ok(ProviderToolResult { text, data })
    }
}

fn read_string_arg(args: &Value, key: &str) -> Result<String, ConnectorHttpError> {
    let val = args
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            ConnectorHttpError::InvalidArgument(format!(
                "Missing required string argument \"{key}\"."
            ))
        })?;
    Ok(val.to_owned())
}

fn read_optional_string_arg(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn read_number_arg(args: &Value, key: &str) -> Result<i64, ConnectorHttpError> {
    let val = args.get(key).ok_or_else(|| {
        ConnectorHttpError::InvalidArgument(format!("Missing required numeric argument \"{key}\"."))
    })?;
    if let Some(i) = val.as_i64() {
        return Ok(i);
    }
    if let Some(f) = val.as_f64().filter(|f| f.is_finite()) {
        #[expect(
            clippy::cast_possible_truncation,
            reason = "float-to-int `as` truncates toward zero and saturates, the documented coercion for numeric arguments"
        )]
        let whole = f as i64;
        return Ok(whole);
    }
    Err(ConnectorHttpError::InvalidArgument(format!(
        "Missing required numeric argument \"{key}\"."
    )))
}

fn encode_path_segment(raw: &str) -> String {
    url::form_urlencoded::byte_serialize(raw.as_bytes()).collect()
}

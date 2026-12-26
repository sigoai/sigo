//! The device flow of a [`FakeService`](super::FakeService), as GitHub answers it: an error comes with
//! HTTP 200 (read in its documentation on 2026-12-26).

use std::collections::{BTreeMap, BTreeSet};

use serde_json::json;

use super::{HttpReply, HttpRequest};

/// What a [`FakeService`](super::FakeService) says about a code.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum FakeCodeAnswer {
    /// Nobody entered it yet.
    #[default]
    Pending,
    /// Asked too often: 10 seconds from now on. Said once, then [`Self::Pending`].
    SlowDown,
    /// The owner entered it and allowed Sigo.
    Allowed,
    Denied,
    Expired,
    /// The service has a problem of its own.
    Down,
}

#[derive(Default)]
pub(super) struct DeviceSignInServer {
    /// The owner has not installed the app anywhere.
    pub(super) not_installed: bool,
    pub(super) looks: usize,
    pub(super) answer: FakeCodeAnswer,
    pub(super) requests: Vec<BTreeMap<String, String>>,
    codes: usize,
    /// Access token by the refresh token that came with it.
    sign_ins: BTreeMap<String, String>,
    issued: usize,
}

impl DeviceSignInServer {
    pub(super) fn answer(
        &mut self,
        request: &HttpRequest,
        tokens: &mut BTreeSet<String>,
    ) -> HttpReply {
        if (request.method.as_str(), request.path.as_str()) == ("GET", "/user/installations") {
            self.looks += 1;
            let token = request.header("authorization");
            let known = token
                .and_then(|value| value.strip_prefix("Bearer "))
                .is_some_and(|token| tokens.contains(token));
            return if !known {
                HttpReply::error("401 Unauthorized", "unauthorized")
            } else if request.header("user-agent").is_none() {
                HttpReply::error("403 Forbidden", "no_user_agent")
            } else {
                HttpReply::ok(&json!({ "total_count": u8::from(!self.not_installed) }))
            };
        }
        let form: BTreeMap<String, String> = url::form_urlencoded::parse(&request.body)
            .into_owned()
            .collect();
        self.requests.push(form.clone());
        match (request.method.as_str(), request.path.as_str()) {
            ("POST", "/login/device/code") => {
                self.codes += 1;
                self.answer = FakeCodeAnswer::Pending;
                HttpReply::ok(&json!({
                    "device_code": format!("device-code-{}", self.codes),
                    "user_code": format!("WDJB-000{}", self.codes),
                    "verification_uri": "https://github.com/login/device",
                    "expires_in": 899,
                    "interval": 5,
                }))
            }
            ("POST", "/login/oauth/access_token") => self.token(&form, tokens),
            _ => HttpReply::error("404 Not Found", "not_found"),
        }
    }

    fn token(
        &mut self,
        form: &BTreeMap<String, String>,
        tokens: &mut BTreeSet<String>,
    ) -> HttpReply {
        let refused = |code: &str| HttpReply::error("200 OK", code);
        // It knows its clients by id alone, and wants no secret for a sign-in with a code.
        if !form.contains_key("client_id") || form.contains_key("client_secret") {
            return refused("incorrect_client_credentials");
        }
        if form.get("grant_type").map(String::as_str) == Some("refresh_token") {
            let old = form
                .get("refresh_token")
                .and_then(|token| self.sign_ins.remove(token));
            let Some(old) = old else {
                return refused("bad_refresh_token");
            };
            tokens.remove(&old);
            return self.issue(tokens);
        }
        if form.get("grant_type").map(String::as_str)
            != Some("urn:ietf:params:oauth:grant-type:device_code")
        {
            return refused("unsupported_grant_type");
        }
        if form.get("device_code") != Some(&format!("device-code-{}", self.codes)) {
            return refused("incorrect_device_code");
        }
        match self.answer {
            FakeCodeAnswer::Pending => refused("authorization_pending"),
            FakeCodeAnswer::SlowDown => {
                self.answer = FakeCodeAnswer::Pending;
                HttpReply::ok(&json!({ "error": "slow_down", "interval": 10 }))
            }
            FakeCodeAnswer::Denied => refused("access_denied"),
            FakeCodeAnswer::Expired => refused("expired_token"),
            FakeCodeAnswer::Down => HttpReply::error("503 Service Unavailable", "unavailable"),
            FakeCodeAnswer::Allowed => self.issue(tokens),
        }
    }

    fn issue(&mut self, tokens: &mut BTreeSet<String>) -> HttpReply {
        self.issued += 1;
        let access = format!("device-access-{}", self.issued);
        let refresh = format!("device-refresh-{}", self.issued);
        tokens.insert(access.clone());
        self.sign_ins.insert(refresh.clone(), access.clone());
        HttpReply::ok(&json!({
            "access_token": access,
            "refresh_token": refresh,
            "refresh_token_expires_in": 15_897_600,
            "token_type": "bearer",
            "expires_in": 28_800,
            "scope": "",
        }))
    }

    /// The owner removed Sigo in the settings of the service.
    pub(super) fn end_sign_ins(&mut self) {
        self.sign_ins.clear();
    }
}

//! Chat errors and refusals as a device receives them.

mod common;

use common::{Service, the_terminal};
use prost::Message as _;
use sigo_protocol::chat::v1::{
    ChatServiceReadDetailRequest, ChatServiceSendRequest, ChatServiceWatchRequest,
};
use sigo_rpc::{RpcCallOptions, RpcError, StatusCode};

#[tokio::test]
async fn a_missing_terminal_and_a_missing_row_keep_their_distinct_statuses() {
    let service = Service::new(None);
    let mut request = ChatServiceReadDetailRequest::default();
    for (terminal, status, code, message) in [
        (
            None,
            StatusCode::InvalidArgument,
            "invalid_argument",
            "A terminal is required.",
        ),
        (
            Some(the_terminal()),
            StatusCode::NotFound,
            "not_found",
            "This row is gone.",
        ),
    ] {
        request.terminal = terminal;
        let error = service
            .client
            .read_detail(&request, RpcCallOptions::default())
            .await
            .unwrap_err();
        assert_eq!(
            error,
            RpcError::Status {
                status: status as i32,
                domain_code: code.to_owned(),
                message: message.to_owned(),
                details: std::collections::HashMap::new(),
            }
        );
    }
}

#[tokio::test]
async fn observing_a_terminal_takes_precedence_over_an_invalid_send_id() {
    let service = Service::new(None);
    let request = ChatServiceSendRequest {
        terminal: Some(the_terminal()),
        ..Default::default()
    };
    let response = service
        .client
        .send(&request, RpcCallOptions::default())
        .await
        .unwrap();
    let text = b"This device can view this terminal but not type into it.";
    let mut expected = vec![0x0a, 60, 0x08, 3, 0x12, 56];
    expected.extend_from_slice(text);
    assert_eq!(response.encode_to_vec(), expected);
}

#[tokio::test]
async fn without_an_environment_no_caller_identity_is_exposed() {
    let service = Service::new(None);
    let (context, created) = service.caller_context().await;
    assert!(context.environment_id.is_none());
    assert!(context.terminal.is_none());
    assert!(context.account_id.is_none());
    assert!(context.service_origin.is_none());
    assert!(context.conversation.is_none());
    assert!(created.is_none());
}

#[tokio::test]
async fn an_ended_terminal_reports_the_unavailable_phase_in_the_first_full_update() {
    let service = Service::new(None);
    let request = ChatServiceWatchRequest {
        terminal: Some(the_terminal()),
        rows: 1,
    };
    let mut updates = service
        .client
        .watch(&request, RpcCallOptions::default())
        .await
        .unwrap();
    let response = updates.recv().await.unwrap().unwrap();
    assert!(response.now > 0);
    let mut expected = vec![0x32, 29, 0x32, 27, 0x08, 3, 0x12, 23];
    expected.extend_from_slice(b"This terminal has ended");
    let Some(sigo_protocol::chat::v1::chat_service_watch_response::Update::Full(full)) =
        response.update
    else {
        panic!("the first update must be full");
    };
    assert_eq!(full.encode_to_vec(), expected);
}

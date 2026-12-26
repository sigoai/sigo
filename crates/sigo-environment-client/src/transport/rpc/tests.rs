use super::*;

struct NoFeatureCalls;

impl EnvironmentConnectionPort for NoFeatureCalls {
    fn close(&self) {}
}

#[tokio::test]
async fn relay_does_not_send_owner_rpcs_or_probe_on_wake() {
    let connection = EnvironmentConnection {
        transport: Box::new(NoFeatureCalls),
        local: false,
    };
    let timeout = Duration::from_secs(1);
    connection.ping(timeout).await.unwrap();
    assert!(
        connection
            .get_inbox_snapshot(timeout)
            .await
            .unwrap()
            .entries
            .is_empty()
    );
    let err = connection
        .link_account("service", None, None, timeout)
        .await
        .unwrap_err();
    assert_eq!(err.as_call().unwrap().code(), codes::OWNER_ONLY);
}

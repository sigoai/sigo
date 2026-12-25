use prost::Message;
use serde_json::Value;
use sigo_protocol::environment::v1::{
    EnvironmentHeartbeat, StreamEnvironmentResponse, stream_environment_response::Event,
};

/// `StreamEnvironmentResponse` as a client built before `explainer_ready` knows it.
#[derive(Clone, PartialEq, Message)]
struct EarlierStreamEnvironmentResponse {
    #[prost(oneof = "EarlierEvent", tags = "4")]
    event: Option<EarlierEvent>,
}

#[derive(Clone, PartialEq, prost::Oneof)]
enum EarlierEvent {
    #[prost(message, tag = "4")]
    Heartbeat(EnvironmentHeartbeat),
}

fn vectors() -> Vec<(Vec<u8>, Value)> {
    let raw =
        include_str!("../../../packages/golden-vectors/vectors/environment/explainer-ready.json");
    let cases: Vec<Value> = serde_json::from_str(raw).unwrap();
    assert_eq!(cases.len(), 3);
    cases
        .into_iter()
        .map(|case| {
            let hex = case["wireHex"].as_str().unwrap();
            let wire = (0..hex.len())
                .step_by(2)
                .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap())
                .collect();
            (wire, case["expected"].clone())
        })
        .collect()
}

#[test]
fn ready_explainer_vectors_decode_and_encode_byte_for_byte() {
    for (wire, expected) in vectors() {
        let response = StreamEnvironmentResponse::decode(wire.as_slice()).unwrap();
        assert_eq!(response.encode_to_vec(), wire);
        let Some(Event::ExplainerReady(ready)) = response.event else {
            panic!("expected a ready Explainer");
        };
        assert_eq!(ready.explainer_id, expected["explainerId"]);
        assert_eq!(ready.version, expected["version"]);
        assert_eq!(ready.title, expected["title"]);
        assert_eq!(ready.core_id, expected["coreId"]);
        assert_eq!(ready.terminal_id, expected["terminalId"]);
        assert_eq!(ready.published_at_ms, expected["publishedAtMs"]);
        assert_eq!(
            ready.has_thumbnail,
            expected.get("hasThumbnail").and_then(Value::as_bool)
        );
    }
}

#[test]
fn a_client_without_the_event_ignores_it_and_reads_the_next_one() {
    for (wire, _) in vectors() {
        let earlier = EarlierStreamEnvironmentResponse::decode(wire.as_slice()).unwrap();
        assert_eq!(earlier.event, None);
    }
    let heartbeat = EnvironmentHeartbeat {
        revision: 4,
        generation: 1,
        at_ms: 9,
        superseded: true,
    };
    let next = StreamEnvironmentResponse {
        event: Some(Event::Heartbeat(heartbeat)),
    }
    .encode_to_vec();
    let earlier = EarlierStreamEnvironmentResponse::decode(next.as_slice()).unwrap();
    assert_eq!(earlier.event, Some(EarlierEvent::Heartbeat(heartbeat)));
}

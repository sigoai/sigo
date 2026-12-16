use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED, UnparsedPublicKey};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::json;
use sha2::{Digest, Sha256};
use sigo_service_client::explainer_delivery::{AnchorLocation, FollowUpIntent, FollowUpJob};
use sigo_service_client::explainers::MAX_EXPLAINER_HTML_BYTES;
use sigo_service_client::signing::normalize_p256_low_s;

use crate::relay_responder::identify_channel_device;

pub(super) fn digest(value: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(value.as_bytes()))
}

fn signing_bytes(account: &str, intent: &FollowUpIntent) -> Vec<u8> {
    let anchor = &intent.anchor;
    let (kind, selection) = match &anchor.location {
        AnchorLocation::Text { start, end } => ("text", json!([start, end])),
        AnchorLocation::Svg { key } => ("svg", json!(key)),
    };
    let question = json!([
        intent.id,
        intent.follow_up_id,
        intent.version,
        intent.html_digest,
        intent.source_note_digest,
        [
            kind,
            anchor.path,
            anchor.quote,
            anchor.prefix,
            anchor.suffix,
            anchor.unique_at_capture,
            selection,
        ],
        intent.question,
    ]);
    json!([
        "Sigo Explainer follow-up v1",
        account,
        intent.environment_id,
        intent.revision,
        question.to_string(),
    ])
    .to_string()
    .into_bytes()
}

pub(super) fn verify_job(job: &FollowUpJob, account: &str, environment: &str) -> Option<String> {
    let intent = &job.intent;
    let valid_id = |value: &str| uuid::Uuid::parse_str(value).is_ok();
    let valid_number = |value| (1..=(1u64 << 53) - 1).contains(&value);
    let utf16_len = |value: &str| value.encode_utf16().count();
    if intent.environment_id != environment
        || !valid_id(&intent.id)
        || !valid_id(&intent.follow_up_id)
        || !valid_number(intent.revision)
        || !valid_number(intent.version)
        || intent.question.is_empty()
        || utf16_len(&intent.question) > 4000
        || intent.question.trim() != intent.question
        || job.html.len() > MAX_EXPLAINER_HTML_BYTES
        || utf16_len(&job.source_note) > 4000
        || intent.html_digest != digest(&job.html)
        || intent.source_note_digest != digest(&job.source_note)
    {
        return None;
    }
    let key = &intent.public_key;
    if key.kty != "EC" || key.crv != "P-256" || key.x.len() != 43 || key.y.len() != 43 {
        return None;
    }
    let mut point = [0u8; 65];
    point[0] = 4;
    let x: [u8; 32] = URL_SAFE_NO_PAD.decode(&key.x).ok()?.try_into().ok()?;
    let y: [u8; 32] = URL_SAFE_NO_PAD.decode(&key.y).ok()?.try_into().ok()?;
    point[1..33].copy_from_slice(&x);
    point[33..].copy_from_slice(&y);
    let signature: [u8; 64] = URL_SAFE_NO_PAD
        .decode(&intent.signature)
        .ok()?
        .try_into()
        .ok()?;
    let mut canonical = signature;
    normalize_p256_low_s(&mut canonical);
    if canonical != signature {
        return None;
    }
    UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, &point)
        .verify(&signing_bytes(account, intent), &signature)
        .ok()?;
    Some(identify_channel_device(&point))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_cross_language_device_proof_and_immutable_content() {
        let mut job: FollowUpJob =
            serde_json::from_str(include_str!("proof-fixture.json")).unwrap();
        let device = verify_job(&job, "test-account", "test-environment").unwrap();
        assert_eq!(
            device,
            "4aeaf9fe42474cdb5156b5348603d7952e924906b7d49536d5c87405ae740b80"
        );
        assert!(verify_job(&job, "another-account", "test-environment").is_none());
        assert!(verify_job(&job, "test-account", "another-environment").is_none());
        job.source_note.push('!');
        assert!(verify_job(&job, "test-account", "test-environment").is_none());
    }
}

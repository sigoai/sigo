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

fn authorization_bytes(account: &str, intent: &FollowUpIntent) -> Vec<u8> {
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

pub(super) fn authorization_digest(account: &str, intent: &FollowUpIntent) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(authorization_bytes(account, intent)))
}

fn signing_bytes(account: &str, intent: &FollowUpIntent) -> Vec<u8> {
    let base = authorization_bytes(account, intent);
    let Some(launch) = &intent.launch else {
        return base;
    };
    json!([
        "Sigo Explainer follow-up v2 selection",
        String::from_utf8(base).expect("JSON is UTF-8"),
        [
            &launch.capability,
            &launch.repository_identity,
            &launch.commit,
            &launch.agent
        ],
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
        || intent.launch.as_ref().is_some_and(|launch| {
            !valid_id(&launch.capability)
                || launch.repository_identity.len() != 64
                || !launch
                    .repository_identity
                    .bytes()
                    .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
                || !matches!(launch.commit.len(), 40 | 64)
                || !launch
                    .commit
                    .bytes()
                    .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
                || !matches!(launch.agent.as_str(), "claude-code" | "codex")
        })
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

    #[test]
    fn verifies_v2_launch_selection_and_rejects_tampering_or_downgrade() {
        use aws_lc_rs::rand::SystemRandom;
        use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair as _};
        use sigo_service_client::explainer_delivery::FollowUpLaunch;

        let rng = SystemRandom::new();
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
        let key_pair =
            EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref()).unwrap();
        let pub_bytes = key_pair.public_key().as_ref();
        assert_eq!(pub_bytes.len(), 65);
        assert_eq!(pub_bytes[0], 4);

        let mut job: FollowUpJob =
            serde_json::from_str(include_str!("proof-fixture.json")).unwrap();
        job.intent.public_key.x = URL_SAFE_NO_PAD.encode(&pub_bytes[1..33]);
        job.intent.public_key.y = URL_SAFE_NO_PAD.encode(&pub_bytes[33..65]);
        job.intent.launch = Some(FollowUpLaunch {
            capability: "11111111-1111-4111-8111-111111111111".into(),
            repository_identity: "a".repeat(64),
            commit: "b".repeat(40),
            agent: "codex".into(),
        });

        let bytes = signing_bytes("test-account", &job.intent);
        let raw_sig = key_pair.sign(&rng, &bytes).unwrap();
        let mut sig: [u8; 64] = raw_sig.as_ref().try_into().unwrap();
        normalize_p256_low_s(&mut sig);
        job.intent.signature = URL_SAFE_NO_PAD.encode(sig);

        let expected_device = identify_channel_device(pub_bytes.try_into().unwrap());
        assert_eq!(
            verify_job(&job, "test-account", "test-environment").as_deref(),
            Some(expected_device.as_str())
        );

        let mut tampered_agent =
            serde_json::from_str::<FollowUpJob>(include_str!("proof-fixture.json")).unwrap();
        tampered_agent.intent.public_key = job.intent.public_key.clone();
        tampered_agent.intent.signature = job.intent.signature.clone();
        tampered_agent.intent.launch = Some(FollowUpLaunch {
            agent: "claude-code".into(),
            ..job.intent.launch.clone().unwrap()
        });
        assert!(verify_job(&tampered_agent, "test-account", "test-environment").is_none());

        let mut stripped =
            serde_json::from_str::<FollowUpJob>(include_str!("proof-fixture.json")).unwrap();
        stripped.intent.public_key = job.intent.public_key;
        stripped.intent.signature = job.intent.signature;
        stripped.intent.launch = None;
        assert!(verify_job(&stripped, "test-account", "test-environment").is_none());
    }
}

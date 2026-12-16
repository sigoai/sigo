use serde::Deserialize;
use sigo_channel::crypto::{AwsLcCryptoProvider, AwsLcDeviceSigner, CryptoProvider, DeviceSigner};
use sigo_channel::device_signature::{
    der_to_device_signature, device_signature_to_der, is_low_s_device_signature,
    normalize_device_signature,
};
use sigo_channel::error::HandshakeError;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeviceSignatureVectors {
    public_key: String,
    conversions: Vec<ConversionVector>,
    invalid_der: Vec<InvalidDerVector>,
    normalizations: Vec<NormalizationVector>,
    verification: Vec<VerificationVector>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConversionVector {
    name: String,
    message: String,
    der: String,
    input_high_s: bool,
    p1363: String,
}

#[derive(Deserialize)]
struct InvalidDerVector {
    name: String,
    der: String,
    error: String,
}

#[derive(Deserialize)]
struct NormalizationVector {
    name: String,
    input: String,
    output: Option<String>,
    error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VerificationVector {
    name: String,
    signature: String,
    low_s: bool,
    message: String,
}

fn load_vectors() -> DeviceSignatureVectors {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../packages/golden-vectors/vectors/secure-channel/device-signature.json"
    );
    let raw = std::fs::read_to_string(path).expect("read device-signature.json");
    serde_json::from_str(&raw).expect("parse device-signature.json")
}

#[test]
fn replays_all_device_signature_golden_vectors() {
    let vectors = load_vectors();
    let provider = AwsLcCryptoProvider;
    let pub_key_vec = hex::decode(&vectors.public_key).expect("decode publicKey");
    let public_key: [u8; 65] = pub_key_vec.try_into().expect("65-byte publicKey");

    assert_eq!(vectors.conversions.len(), 8);
    for case in &vectors.conversions {
        let der = hex::decode(&case.der).expect("decode der hex");
        let message = hex::decode(&case.message).expect("decode message hex");
        let expected = hex::decode(&case.p1363).expect("decode p1363 hex");
        let actual = der_to_device_signature(&der)
            .unwrap_or_else(|e| panic!("conversion `{}` failed: {e}", case.name));
        assert_eq!(actual.as_slice(), expected.as_slice(), "case {}", case.name);
        assert!(
            is_low_s_device_signature(&actual),
            "case {} must be low-S",
            case.name
        );

        // Cryptographically verify converted low-S signature with aws-lc-rs.
        provider
            .verify_ecdsa_p256_low_s(&public_key, &message, &actual)
            .unwrap_or_else(|e| panic!("verify conversion `{}` failed: {e}", case.name));

        if !case.input_high_s {
            let reencoded = device_signature_to_der(&actual).expect("re-encode low-S DER");
            assert_eq!(reencoded, der, "round-trip DER for {}", case.name);
        }
    }

    assert_eq!(vectors.invalid_der.len(), 9);
    for case in &vectors.invalid_der {
        let der = hex::decode(&case.der).expect("decode invalid der hex");
        let err = der_to_device_signature(&der)
            .expect_err(&format!("invalidDer `{}` must fail", case.name));
        assert_eq!(err.code(), case.error, "case {}", case.name);
    }

    assert_eq!(vectors.normalizations.len(), 7);
    for case in &vectors.normalizations {
        let input = hex::decode(&case.input).expect("decode input hex");
        match (&case.output, &case.error) {
            (Some(expected_hex), None) => {
                let expected = hex::decode(expected_hex).expect("decode output hex");
                let actual = normalize_device_signature(&input)
                    .unwrap_or_else(|e| panic!("normalization `{}` failed: {e}", case.name));
                assert_eq!(actual.as_slice(), expected.as_slice(), "case {}", case.name);
                assert!(is_low_s_device_signature(&actual));
            }
            (None, Some(expected_error)) => {
                let err = normalize_device_signature(&input)
                    .expect_err(&format!("normalization `{}` must fail", case.name));
                assert_eq!(err.code(), expected_error, "case {}", case.name);
            }
            _ => panic!("malformed normalization vector `{}`", case.name),
        }
    }

    assert_eq!(vectors.verification.len(), 2);
    for case in &vectors.verification {
        let sig = hex::decode(&case.signature).expect("decode sig hex");
        let message = hex::decode(&case.message).expect("decode message hex");
        assert_eq!(
            is_low_s_device_signature(&sig),
            case.low_s,
            "is_low_s mismatch for {}",
            case.name
        );
        let result = provider.verify_ecdsa_p256_low_s(&public_key, &message, &sig);
        if case.low_s {
            result.unwrap_or_else(|e| panic!("low-S verification `{}` failed: {e}", case.name));
        } else {
            assert_eq!(
                result,
                Err(HandshakeError::InvalidDeviceProof),
                "high-S verification `{}` MUST be rejected",
                case.name
            );
        }
    }

    // Verify AwsLcDeviceSigner from fixed scalar 4 derives the golden public key and produces valid low-S sigs.
    let mut scalar4 = [0u8; 32];
    scalar4[31] = 4;
    let signer = AwsLcDeviceSigner::from_scalar(&scalar4).expect("load scalar 4");
    assert_eq!(signer.public_key(), public_key);
    for round in 0..8u8 {
        let msg = [b'm', b's', b'g', round];
        let sig = signer.sign(&msg).expect("sign with aws-lc-rs");
        assert!(is_low_s_device_signature(&sig));
        provider
            .verify_ecdsa_p256_low_s(&public_key, &msg, &sig)
            .expect("verify aws-lc-rs signature");
    }
}

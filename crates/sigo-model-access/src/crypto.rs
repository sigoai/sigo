//! Model Access credentials use a separate master key and AAD.
pub(crate) use sigo_store::envelope::{EnvelopeCryptoError, open_envelope, seal_envelope};
use sigo_types::id::{CredentialId, EnvironmentId};
use sigo_types::secret::SecretKey32;
use std::path::Path;
const MASTER_KEY_FILENAME: &str = "model-master.key";

pub(crate) fn load_or_create_master_key(
    state_dir: &Path,
) -> Result<SecretKey32, EnvelopeCryptoError> {
    sigo_store::envelope::load_or_create_master_key(state_dir, MASTER_KEY_FILENAME)
}

/// Builds the canonical AAD bound to a credential row (matches TS `credentialAad`).
pub(crate) fn credential_aad(
    environment_id: &EnvironmentId,
    credential_id: &CredentialId,
) -> String {
    format!("sigo:model-credential:v1:{environment_id}:{credential_id}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;
    use uuid::Uuid;

    #[test]
    fn master_key_and_envelope_roundtrip_fail_closed_on_wrong_aad_or_tamper() {
        let dir = std::env::temp_dir().join(format!("sigo-model-crypto-{}", Uuid::new_v4()));
        let key1 = load_or_create_master_key(&dir).unwrap();
        let key2 = load_or_create_master_key(&dir).unwrap();
        assert_eq!(key1.expose_secret(), key2.expose_secret());

        #[cfg(unix)]
        {
            let mode = fs::metadata(dir.join(MASTER_KEY_FILENAME))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        let aad = credential_aad(&"env-1".parse().unwrap(), &"cred_abc".parse().unwrap());
        assert_eq!(aad, "sigo:model-credential:v1:env-1:cred_abc");
        let secret = "sk-ant-test-secret-value-9988";
        let sealed = seal_envelope(secret, &key1, &aad).unwrap();
        assert!(!sealed.contains(secret));

        let opened = open_envelope(&sealed, &key1, &aad).unwrap();
        assert_eq!(opened.expose_secret(), secret);

        // Wrong AAD must fail closed.
        assert!(open_envelope(&sealed, &key1, "wrong-aad").is_err());

        // Empty string (keyless custom endpoint) roundtrips cleanly.
        let empty_sealed = seal_envelope("", &key1, &aad).unwrap();
        assert_eq!(
            open_envelope(&empty_sealed, &key1, &aad)
                .unwrap()
                .expose_secret(),
            ""
        );

        // Tampered ciphertext must fail closed.
        let mut tampered: serde_json::Value = serde_json::from_str(&sealed).unwrap();
        *tampered.get_mut("ciphertext").unwrap() = serde_json::Value::String("AAAA".to_owned());
        assert!(open_envelope(&tampered.to_string(), &key1, &aad).is_err());

        let _ = fs::remove_dir_all(&dir);
    }
}

use base64::prelude::*;
use sha2::{Digest as _, Sha256, Sha384, Sha512};

use crate::{CaptureError, resource_error};

pub(crate) fn verify(url: &str, bytes: &[u8], integrity: &str) -> Result<(), CaptureError> {
    let strongest = integrity
        .split_ascii_whitespace()
        .filter_map(|token| token.split_once('-'))
        .filter_map(|(name, _)| strength(name))
        .max();
    let Some(strongest) = strongest else {
        return Err(resource_error(url, "unsupported subresource integrity"));
    };
    let expected: Vec<u8> = match strongest {
        512 => Sha512::digest(bytes).to_vec(),
        384 => Sha384::digest(bytes).to_vec(),
        _ => Sha256::digest(bytes).to_vec(),
    };
    let matches = integrity.split_ascii_whitespace().any(|token| {
        let Some((name, encoded)) = token.split_once('-') else {
            return false;
        };
        let encoded = encoded.split('?').next().unwrap_or_default();
        strength(name) == Some(strongest)
            && BASE64_STANDARD
                .decode(encoded)
                .is_ok_and(|hash| hash == expected)
    });
    if !matches {
        return Err(resource_error(url, "subresource integrity mismatch"));
    }
    Ok(())
}

fn strength(algorithm: &str) -> Option<u16> {
    match algorithm {
        "sha256" => Some(256),
        "sha384" => Some(384),
        "sha512" => Some(512),
        _ => None,
    }
}

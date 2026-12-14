use crate::error::DeviceSignatureError;
use crate::limits::DEVICE_SIGNATURE_SIZE;

/// NIST P-256 curve group order `n` in big-endian bytes.
const P256_ORDER: [u8; 32] = [
    0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xbc, 0xe6, 0xfa, 0xad, 0xa7, 0x17, 0x9e, 0x84, 0xf3, 0xb9, 0xca, 0xc2, 0xfc, 0x63, 0x25, 0x51,
];

/// `floor(n / 2)` in big-endian bytes.
const P256_HALF_ORDER: [u8; 32] = [
    0x7f, 0xff, 0xff, 0xff, 0x80, 0x00, 0x00, 0x00, 0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xde, 0x73, 0x7d, 0x56, 0xd3, 0x8b, 0xcf, 0x42, 0x79, 0xdc, 0xe5, 0x61, 0x7e, 0x31, 0x92, 0xa8,
];

const ZERO_SCALAR: [u8; 32] = [0u8; 32];

fn is_in_range(scalar: &[u8; 32]) -> bool {
    *scalar > ZERO_SCALAR && *scalar < P256_ORDER
}

fn sub_from_order(s: &[u8; 32]) -> [u8; 32] {
    let mut out = [0u8; 32];
    let mut borrow: u16 = 0;
    for index in (0..32).rev() {
        let lhs = u16::from(P256_ORDER[index]);
        let rhs = u16::from(s[index]) + borrow;
        if lhs >= rhs {
            out[index] = (lhs - rhs) as u8;
            borrow = 0;
        } else {
            out[index] = (lhs + 256 - rhs) as u8;
            borrow = 1;
        }
    }
    out
}

fn normalize_scalars(
    r: [u8; 32],
    s: [u8; 32],
) -> Result<[u8; DEVICE_SIGNATURE_SIZE], DeviceSignatureError> {
    if !is_in_range(&r) || !is_in_range(&s) {
        return Err(DeviceSignatureError::OutOfRange);
    }
    let low_s = if s > P256_HALF_ORDER {
        sub_from_order(&s)
    } else {
        s
    };
    let mut signature = [0u8; DEVICE_SIGNATURE_SIZE];
    signature[..32].copy_from_slice(&r);
    signature[32..].copy_from_slice(&low_s);
    Ok(signature)
}

/// Returns true iff `signature` is a 64-byte IEEE P1363 ECDSA P-256 signature with
/// `1 <= r < n` and `1 <= s <= floor(n / 2)`.
pub fn is_low_s_device_signature(signature: &[u8]) -> bool {
    if signature.len() != DEVICE_SIGNATURE_SIZE {
        return false;
    }
    let mut r = [0u8; 32];
    let mut s = [0u8; 32];
    r.copy_from_slice(&signature[..32]);
    s.copy_from_slice(&signature[32..]);
    is_in_range(&r) && s > ZERO_SCALAR && s <= P256_HALF_ORDER
}

/// Normalizes a 64-byte IEEE P1363 ECDSA P-256 signature to its canonical low-S form.
pub fn normalize_device_signature(
    signature: &[u8],
) -> Result<[u8; DEVICE_SIGNATURE_SIZE], DeviceSignatureError> {
    if signature.len() != DEVICE_SIGNATURE_SIZE {
        return Err(DeviceSignatureError::InvalidLength);
    }
    let mut r = [0u8; 32];
    let mut s = [0u8; 32];
    r.copy_from_slice(&signature[..32]);
    s.copy_from_slice(&signature[32..]);
    normalize_scalars(r, s)
}

/// Reads one minimally encoded, positive ASN.1 DER INTEGER of at most 33 bytes into a 32-byte BE scalar.
fn read_der_integer(der: &[u8], offset: usize) -> Result<([u8; 32], usize), DeviceSignatureError> {
    if offset + 2 > der.len() || der[offset] != 0x02 {
        return Err(DeviceSignatureError::InvalidEncoding);
    }
    let len = usize::from(der[offset + 1]);
    if !(1..=33).contains(&len) || offset + 2 + len > der.len() {
        return Err(DeviceSignatureError::InvalidEncoding);
    }
    let value = &der[offset + 2..offset + 2 + len];
    let first = value[0];
    if (first & 0x80) != 0 {
        return Err(DeviceSignatureError::InvalidEncoding);
    }
    if first == 0 && len > 1 && (value[1] & 0x80) == 0 {
        return Err(DeviceSignatureError::InvalidEncoding);
    }
    if len == 33 && first != 0 {
        return Err(DeviceSignatureError::InvalidEncoding);
    }
    let trimmed = if len == 33 { &value[1..] } else { value };
    let mut scalar = [0u8; 32];
    scalar[32 - trimmed.len()..].copy_from_slice(trimmed);
    Ok((scalar, offset + 2 + len))
}

/// Converts a minimal ASN.1 X9.62 DER ECDSA signature (`SEQUENCE { INTEGER r, INTEGER s }`)
/// to its 64-byte IEEE P1363 low-S representation.
pub fn der_to_device_signature(
    der: &[u8],
) -> Result<[u8; DEVICE_SIGNATURE_SIZE], DeviceSignatureError> {
    if der.len() < 8 || der[0] != 0x30 || usize::from(der[1]) != der.len() - 2 {
        return Err(DeviceSignatureError::InvalidEncoding);
    }
    let (r, next) = read_der_integer(der, 2)?;
    let (s, end) = read_der_integer(der, next)?;
    if end != der.len() {
        return Err(DeviceSignatureError::InvalidEncoding);
    }
    normalize_scalars(r, s)
}

fn encode_der_integer(scalar: &[u8; 32], out: &mut Vec<u8>) {
    let first_nonzero = scalar.iter().position(|&b| b != 0).unwrap_or(31);
    let bytes = &scalar[first_nonzero..];
    let needs_pad = (bytes[0] & 0x80) != 0;
    out.push(0x02);
    out.push((bytes.len() + usize::from(needs_pad)) as u8);
    if needs_pad {
        out.push(0x00);
    }
    out.extend_from_slice(bytes);
}

/// Encodes a valid 64-byte IEEE P1363 signature into minimal ASN.1 X9.62 DER.
pub fn device_signature_to_der(signature: &[u8]) -> Result<Vec<u8>, DeviceSignatureError> {
    if signature.len() != DEVICE_SIGNATURE_SIZE {
        return Err(DeviceSignatureError::InvalidLength);
    }
    let mut r = [0u8; 32];
    let mut s = [0u8; 32];
    r.copy_from_slice(&signature[..32]);
    s.copy_from_slice(&signature[32..]);
    if !is_in_range(&r) || !is_in_range(&s) {
        return Err(DeviceSignatureError::OutOfRange);
    }
    let mut body = Vec::with_capacity(70);
    encode_der_integer(&r, &mut body);
    encode_der_integer(&s, &mut body);
    let mut der = Vec::with_capacity(2 + body.len());
    der.push(0x30);
    der.push(body.len() as u8);
    der.extend_from_slice(&body);
    Ok(der)
}

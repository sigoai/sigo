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
    let mut borrow = 0u8;
    for ((dst, &lhs), &rhs) in out.iter_mut().zip(&P256_ORDER).zip(s).rev() {
        let (diff, under_rhs) = lhs.overflowing_sub(rhs);
        let (diff, under_borrow) = diff.overflowing_sub(borrow);
        *dst = diff;
        borrow = u8::from(under_rhs || under_borrow);
    }
    out
}

const _: () = assert!(DEVICE_SIGNATURE_SIZE == 64);

/// Splits a 64-byte IEEE P1363 signature into its `r` and `s` scalars; `None` for any other length.
fn split_scalars(signature: &[u8]) -> Option<([u8; 32], [u8; 32])> {
    let (r, s) = signature.split_first_chunk::<32>()?;
    Some((*r, <[u8; 32]>::try_from(s).ok()?))
}

fn join_scalars(r: &[u8; 32], s: &[u8; 32]) -> [u8; DEVICE_SIGNATURE_SIZE] {
    let mut signature = [0u8; DEVICE_SIGNATURE_SIZE];
    for (dst, src) in signature.iter_mut().zip(r.iter().chain(s)) {
        *dst = *src;
    }
    signature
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
    Ok(join_scalars(&r, &low_s))
}

/// Returns true iff `signature` is a 64-byte IEEE P1363 ECDSA P-256 signature with
/// `1 <= r < n` and `1 <= s <= floor(n / 2)`.
pub fn is_low_s_device_signature(signature: &[u8]) -> bool {
    split_scalars(signature)
        .is_some_and(|(r, s)| is_in_range(&r) && s > ZERO_SCALAR && s <= P256_HALF_ORDER)
}

/// Normalizes a 64-byte IEEE P1363 ECDSA P-256 signature to its canonical low-S form.
pub fn normalize_device_signature(
    signature: &[u8],
) -> Result<[u8; DEVICE_SIGNATURE_SIZE], DeviceSignatureError> {
    let (r, s) = split_scalars(signature).ok_or(DeviceSignatureError::InvalidLength)?;
    normalize_scalars(r, s)
}

/// Reads one minimally encoded, positive ASN.1 DER INTEGER of at most 33 bytes into a 32-byte BE
/// scalar, returning the scalar and the bytes after it.
fn read_der_integer(der: &[u8]) -> Result<([u8; 32], &[u8]), DeviceSignatureError> {
    const INVALID: DeviceSignatureError = DeviceSignatureError::InvalidEncoding;
    let [0x02, len, rest @ ..] = der else {
        return Err(INVALID);
    };
    let len = usize::from(*len);
    if !(1..=33).contains(&len) {
        return Err(INVALID);
    }
    let (value, rest) = rest.split_at_checked(len).ok_or(INVALID)?;
    let trimmed = match value {
        [first, ..] if (*first & 0x80) != 0 => return Err(INVALID),
        [0, second, ..] if (*second & 0x80) == 0 => return Err(INVALID),
        [0, tail @ ..] if tail.len() == 32 => tail,
        _ if value.len() == 33 => return Err(INVALID),
        _ => value,
    };
    let pad = 32_usize.checked_sub(trimmed.len()).ok_or(INVALID)?;
    let mut scalar = [0u8; 32];
    for (dst, src) in scalar.iter_mut().skip(pad).zip(trimmed) {
        *dst = *src;
    }
    Ok((scalar, rest))
}

/// Converts a minimal ASN.1 X9.62 DER ECDSA signature (`SEQUENCE { INTEGER r, INTEGER s }`)
/// to its 64-byte IEEE P1363 low-S representation.
pub fn der_to_device_signature(
    der: &[u8],
) -> Result<[u8; DEVICE_SIGNATURE_SIZE], DeviceSignatureError> {
    const INVALID: DeviceSignatureError = DeviceSignatureError::InvalidEncoding;
    let [0x30, body_len, body @ ..] = der else {
        return Err(INVALID);
    };
    if der.len() < 8 || usize::from(*body_len) != body.len() {
        return Err(INVALID);
    }
    let (r, rest) = read_der_integer(body)?;
    let (s, rest) = read_der_integer(rest)?;
    if !rest.is_empty() {
        return Err(INVALID);
    }
    normalize_scalars(r, s)
}

fn encode_der_integer(scalar: &[u8; 32], out: &mut Vec<u8>) {
    let mut bytes = scalar.as_slice();
    while let [0, rest @ ..] = bytes
        && !rest.is_empty()
    {
        bytes = rest;
    }
    let needs_pad = bytes.first().is_some_and(|byte| (byte & 0x80) != 0);
    out.push(0x02);
    #[expect(
        clippy::cast_possible_truncation,
        reason = "a P-256 scalar is at most 32 bytes plus one pad byte"
    )]
    #[expect(
        clippy::arithmetic_side_effects,
        reason = "a P-256 scalar is at most 32 bytes, so adding one pad byte cannot overflow"
    )]
    let len = (bytes.len() + usize::from(needs_pad)) as u8;
    out.push(len);
    if needs_pad {
        out.push(0x00);
    }
    out.extend_from_slice(bytes);
}

/// Encodes a valid 64-byte IEEE P1363 signature into minimal ASN.1 X9.62 DER.
pub fn device_signature_to_der(signature: &[u8]) -> Result<Vec<u8>, DeviceSignatureError> {
    let (r, s) = split_scalars(signature).ok_or(DeviceSignatureError::InvalidLength)?;
    if !is_in_range(&r) || !is_in_range(&s) {
        return Err(DeviceSignatureError::OutOfRange);
    }
    let mut body = Vec::with_capacity(70);
    encode_der_integer(&r, &mut body);
    encode_der_integer(&s, &mut body);
    let mut der = Vec::with_capacity(crate::numeric::capacity(&[2, body.len()]));
    der.push(0x30);
    #[expect(
        clippy::cast_possible_truncation,
        reason = "the body holds two DER integers of at most 35 bytes each"
    )]
    let body_len = body.len() as u8;
    der.push(body_len);
    der.extend_from_slice(&body);
    Ok(der)
}

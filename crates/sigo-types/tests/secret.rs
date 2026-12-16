use sigo_types::secret::{SecretBytes, SecretKey32, SecretString};
use zeroize::ZeroizeOnDrop;

/// Fails to compile when `$ty` implements `$trait`, because the marker parameter is then ambiguous.
macro_rules! assert_not_impl {
    ($ty:ty, $($bound:tt)+) => {{
        trait AmbiguousIfImpl<A> {
            fn check() {}
        }
        impl<T: ?Sized> AmbiguousIfImpl<()> for T {}
        struct Implemented;
        impl<T: ?Sized + $($bound)+> AmbiguousIfImpl<Implemented> for T {}
        <$ty as AmbiguousIfImpl<_>>::check();
    }};
}

#[test]
fn debug_and_display_are_always_redacted() {
    let string = SecretString::new("hunter2".to_owned());
    let bytes = SecretBytes::new(b"hunter2".to_vec());
    let key = SecretKey32::new([7; 32]);
    for rendered in [
        format!("{string}"),
        format!("{string:?}"),
        format!("{string:#?}"),
        format!("{bytes}"),
        format!("{bytes:?}"),
        format!("{key}"),
        format!("{key:?}"),
    ] {
        assert_eq!(rendered, "[REDACTED]");
    }
}

#[test]
fn exposing_a_secret_is_explicit() {
    assert_eq!(
        SecretString::from("p\u{5bc6}".to_owned()).expose_secret(),
        "p\u{5bc6}"
    );
    assert_eq!(SecretBytes::from(vec![1, 2]).expose_secret(), [1, 2]);
    assert_eq!(SecretKey32::from([9; 32]).expose_secret(), &[9; 32]);
}

#[test]
fn key_from_slice_requires_exactly_32_bytes() {
    assert!(SecretKey32::try_from([1u8; 31].as_slice()).is_err());
    assert!(SecretKey32::try_from([1u8; 33].as_slice()).is_err());
    let key = SecretKey32::try_from([1u8; 32].as_slice()).unwrap();
    assert_eq!(key.expose_secret(), &[1; 32]);
}

#[test]
fn key_can_be_filled_in_place_and_propagates_fill_errors() {
    let key = SecretKey32::try_init(|buf| {
        buf.fill(3);
        Ok::<_, ()>(())
    })
    .unwrap();
    assert_eq!(key.expose_secret(), &[3; 32]);
    assert_eq!(SecretKey32::try_init(|_| Err("rng")).unwrap_err(), "rng");
}

#[test]
fn secrets_zeroize_on_drop_and_cannot_be_serialized_or_compared() {
    fn zeroizes<T: ZeroizeOnDrop>() {}
    zeroizes::<SecretString>();
    zeroizes::<SecretBytes>();
    zeroizes::<SecretKey32>();

    assert_not_impl!(SecretString, PartialEq);
    assert_not_impl!(SecretBytes, PartialEq);
    assert_not_impl!(SecretKey32, PartialEq);
    assert_not_impl!(SecretString, serde::Serialize);
    assert_not_impl!(SecretBytes, serde::Serialize);
    assert_not_impl!(SecretKey32, serde::Serialize);
}

#[test]
fn secret_strings_can_be_read_from_stored_json() {
    let secret: SecretString = serde_json::from_str("\"token\"").unwrap();
    assert_eq!(secret.expose_secret(), "token");
}

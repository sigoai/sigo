//! `sigo.rpc.v1` messages are re-exported from `sigo-rpc`, never generated twice (ADR-0081).

use sigo_protocol::descriptor::DescriptorRegistry;
use sigo_protocol::rpc::v1;

#[test]
fn rpc_wire_types_are_the_sigo_rpc_types() {
    // Each binding compiles only while both paths name one Rust type.
    let trailer: sigo_rpc::Trailer = v1::Trailer::default();
    let header: sigo_rpc::OpenHeader = v1::OpenHeader::default();
    let status: sigo_rpc::StatusCode = v1::StatusCode::NotFound;

    assert_eq!(trailer, sigo_rpc::Trailer::default());
    assert_eq!(header, sigo_rpc::OpenHeader::default());
    assert_eq!(status as i32, 5);
}

#[test]
fn descriptor_registry_still_describes_rpc_messages() {
    let json = DescriptorRegistry::load()
        .decode_proto_to_json(
            "sigo.rpc.v1.OpenHeader",
            &sigo_rpc::encode_open_header(&v1::OpenHeader {
                method: "/sigo.test.v1.Test/Echo".into(),
                ..Default::default()
            }),
        )
        .unwrap();
    assert_eq!(json["method"], "/sigo.test.v1.Test/Echo");
}

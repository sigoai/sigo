use std::path::PathBuf;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let proto_root = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR")?).join("../../proto");
    let rpc_proto = proto_root.join("sigo/rpc/v1/rpc.proto");
    println!("cargo:rerun-if-changed={}", rpc_proto.display());

    let fds = protox::compile([&rpc_proto], [&proto_root])?;
    prost_build::Config::new()
        // prost already derives `Eq` for `OpenHeader`, but not for messages with a map field.
        .type_attribute(".sigo.rpc.v1.Trailer", "#[derive(Eq)]")
        .compile_fds(fds)?;
    Ok(())
}

use std::path::PathBuf;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR")?);
    let proto_root = manifest_dir.join("../../proto");
    let proto_files = [
        proto_root.join("sigo/bots/v1/bots.proto"),
        proto_root.join("sigo/environment/v1/computer.proto"),
        proto_root.join("sigo/environment/v1/hello.proto"),
        proto_root.join("sigo/environment/v1/stream.proto"),
        proto_root.join("sigo/rpc/v1/rpc.proto"),
        proto_root.join("sigo/terminal/v1/terminal.proto"),
        proto_root.join("sigo/terminals/v1/agent.proto"),
        proto_root.join("sigo/workspaces/v1/replica.proto"),
    ];

    println!("cargo:rerun-if-changed={}", proto_root.display());
    for file in &proto_files {
        println!("cargo:rerun-if-changed={}", file.display());
    }

    let fds = protox::compile(&proto_files, [&proto_root])?;
    let mut config = prost_build::Config::new();
    config.compile_fds(fds)?;
    Ok(())
}

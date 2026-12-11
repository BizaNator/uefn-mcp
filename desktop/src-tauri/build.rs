fn main() {
    // The updater's public key is baked in at build time; a build without it has no updater.
    println!("cargo:rerun-if-env-changed=UEFNMCP_UPDATER_PUBKEY");
    tauri_build::build()
}

use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use serde_json::Value;
use std::{env, fs, path::PathBuf};

// Verify the actual feed's detached signature using the same formats and verifier as Tauri.
#[test]
#[ignore = "requires the freshly signed installer and the configured release public key"]
fn installer_matches_release_key() {
    let dir = PathBuf::from(env::var_os("UEFNMCP_DESKTOP_DIST").expect("release directory missing"));
    let feed: Value = serde_json::from_slice(&fs::read(dir.join("latest.json")).unwrap()).unwrap();
    let target = &feed["platforms"]["windows-x86_64"];
    let name = target["url"].as_str().unwrap().strip_prefix("https://uefnmcp.com/download/desktop/").unwrap();
    assert!(!name.contains(['/', '\\', '%']) && name.ends_with("-setup.exe"));
    let key = String::from_utf8(STANDARD.decode(env::var("UEFNMCP_UPDATER_PUBKEY").unwrap().trim()).unwrap()).unwrap();
    let signature = String::from_utf8(STANDARD.decode(target["signature"].as_str().unwrap()).unwrap()).unwrap();
    let installer = fs::read(dir.join(name)).unwrap();
    assert!(installer == fs::read(dir.join("UEFNMCP-setup.exe")).unwrap(), "stable installer differs from signed bytes");
    let signature = Signature::decode(&signature).unwrap();
    PublicKey::decode(&key).unwrap().verify(&installer, &signature, true).unwrap();
    let signed_versions: Vec<_> = signature.trusted_comment().split('\t')
        .filter_map(|field| field.strip_prefix("version:")).collect();
    assert_eq!(signed_versions, [feed["version"].as_str().unwrap()]);

}

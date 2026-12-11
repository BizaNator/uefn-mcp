# Desktop PR preview signing

The workflow runs automatically from the default branch after a successful first-party Desktop app pull-request build. The Windows build runs without signing secrets and uploads just its unsigned NSIS installer. The signer uses the default-branch code and locked Tauri CLI. It checks the live PR head, run attempt, approved build recipe, exact immutable artifact ID and GitHub archive hash. It treats the installer as data, signs its bytes with its app version, and verifies the signature with Minisign and the configured updater key.

A plain development build yields a uefnmcp-desktop-pr-verified-<run>-<attempt> test artifact with an installer, a detached signature and a receipt. It has no updater feed. An exact alpha or beta version may also produce a channel-only candidate-feed.json when the corresponding repository variable UEFNMCP_DESKTOP_ALPHA_SIGNING or UEFNMCP_DESKTOP_BETA_SIGNING is true. A candidate artifact is input to any separately authorized publication process. This workflow has no GitHub Release write permission.

The existing TAURI_SIGNING_PRIVATE_KEY, TAURI_SIGNING_PRIVATE_KEY_PASSWORD and UEFNMCP_UPDATER_PUBKEY repository configuration supplies the shared signing identity. First-party repository workflow writers remain trusted under GitHub's repository-secret model. The signer passes no signing key to the Windows build or to the independent verifier.

For the first rollout, land this signer on the default branch before the approved unsigned #310 run completes. GitHub loads workflow_run receivers from that branch. While the default branch has no Desktop build workflow, only #310 with the exact reviewed unsigned recipe pinned in the signer is eligible. After Desktop lands, future PR recipes must match the default-branch file. A stale run, moved head or ambiguous artifact is refused. Use a fresh unsigned run if a prior run already retained an artifact.

Run the metadata and archive tests locally with PYTHONDONTWRITEBYTECODE=1 python3 .github/desktop-preview-signer/test-preview-sign.py.
